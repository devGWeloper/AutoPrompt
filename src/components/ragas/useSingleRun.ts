'use client';

import { useEffect, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { clearActiveRun, readActiveRun, saveActiveRun, type ActiveSingleRun } from '@/lib/activeRun';
import { SINGLE_ATTACH_EVENT } from '@/lib/rerun';
import { connectRagasRunStream as connectRagasRunWs } from '@/lib/sse-client';
import {
  ALL_METRICS,
  EXACT_MATCH,
  type RagasMetric,
  type PromptVersionSummary,
  type RagasResultRow,
  type RagasRunDetail,
  type RunWsMessage,
} from '@/lib/types';
import {
  PROMPT_TARGET_ENABLED,
  SAMPLE_MESSAGE,
  errText,
  upsertResult,
  useDatasetCategories,
  useEndpoints,
  useFlowDatasets,
  usePickedCases,
  usePromptNodes,
} from './shared';
import { modelDraftError, toSelection, useModelRoles, type ModelDrafts } from './ModelPicker';
import { dataSummary } from './RunSetupToolbar';

// Single Run 의 실행 상태와 동작. 화면(SingleRunPanel · 워크벤치)은 이 훅이 돌려주는
// 값을 그리기만 한다 — 실행을 띄우고 스트림에 붙고 취소하는 길은 한 벌이어야 두
// 화면이 같은 실행을 같은 규칙으로 다룬다.

// ---- direct call (raw external-API smoke test, no scoring) ------------------

export type DirectResult = {
  response: string;
  docs: string[];
  raw: Record<string, unknown>;
  scores: Partial<Record<RagasMetric, number | null>> | null;
  /** The call succeeded but the scorer did not — a separate failure. */
  score_error: string | null;
  /** How long the endpoint took, in ms. Scoring time is not in it. */
  elapsed_ms: number;
  /** Request → first token, in ms. null unless the endpoint streamed. */
  ttft_ms: number | null;
  /** Variable the node captured mid-flow, when it captured one. It is what
   * 정답 일치 was decided on, so it is shown next to the answer. */
  trace_var_nm: string | null;
  trace_value: string | null;
};

/** Adapt a manual call's inline scores to the RagasResultRow shape ScoreBars renders. */
export function directScoresRow(res: DirectResult): RagasResultRow | null {
  if (!res.scores) return null;
  const metricVals = Object.fromEntries(ALL_METRICS.map((m) => [m, res.scores?.[m] ?? null]));
  // Nothing scored (e.g. 정답 일치 with no expected answer) → no score block.
  if (Object.values(metricVals).every((v) => v == null)) return null;
  return {
    ragas_result_id: 0, ragas_run_id: 0, case_id: null, question: '',
    answer: res.response, contexts: null, ground_truth: null, error_msg: null,
    elapsed_ms: res.elapsed_ms,
    ttft_ms: res.ttft_ms,
    // Carried through so the score block previews what was judged, not the
    // answer it was not judged on.
    trace_var_nm: res.trace_var_nm, trace_value: res.trace_value,
    ...metricVals,
  } as RagasResultRow;
}

export function useSingleRun() {
  const { datasets } = useFlowDatasets();
  const nodes = usePromptNodes();
  // What is under test. 'endpoint' swaps no prompt version: the endpoint answers
  // exactly as it currently stands (As-is).
  // 프롬프트 버전 대상이 막혀 있는 동안에는 엔드포인트로 시작한다 — 고를 수 없는
  // 대상이 기본값이면 패널이 열리자마자 아무것도 못 하는 상태가 된다.
  const [target, setTarget] = useState<'prompt' | 'endpoint' | 'model'>(
    PROMPT_TARGET_ENABLED ? 'prompt' : 'endpoint',
  );
  const [source, setSource] = useState<'dataset' | 'manual'>('dataset');
  // 어느 API 를 부를지. 설정에 등록된 것 중에서만 고른다 — 목록이 하나뿐이면
  // 고를 것도 없으므로 그것으로 열린다.
  const endpoints = useEndpoints();
  const [endpointId, setEndpointId] = useState<number | null>(null);
  useEffect(() => {
    setEndpointId((cur) => (cur != null && endpoints.some((e) => e.endpoint_id === cur) ? cur : endpoints[0]?.endpoint_id ?? null));
  }, [endpoints]);
  const [nodeNm, setNodeNm] = useState<string>('');
  const [versions, setVersions] = useState<PromptVersionSummary[]>([]);
  const [ver, setVer] = useState<number | null>(null);
  const [datasetId, setDatasetId] = useState<number | null>(null);
  // Which slice of that dataset runs. null = all of it. Reset with the
  // dataset — a category name means nothing in the next one.
  const [caseType, setCaseType] = useState<string | null>(null);
  const { cats: folders } = useDatasetCategories(datasetId);
  useEffect(() => { setCaseType(null); }, [datasetId]);
  // Hand-picked cases within the dataset/folder above. null = all of them. A pick
  // belongs to one dataset and folder, so changing either drops it.
  const [pickedCases, setPickedCases] = useState<Set<number> | null>(null);
  const [picking, setPicking] = useState(false);
  useEffect(() => { setPickedCases(null); }, [datasetId, caseType]);
  // Models for this run, empty to start — a role nobody picked is As-is (the
  // agent's own config). The boxes are the pin, so what the form shows is what
  // the run stores and the agent reads.
  const { roles } = useModelRoles();
  const [models, setModels] = useState<ModelDrafts>({});
  // Only blocks the run when the models are what's being tested — in the other
  // targets the drafts are not sent at all, so a stale typo in them is harmless.
  const modelErr = target === 'model' ? modelDraftError(models) : null;
  // 정답 일치 is the default evaluation option (no judge LLM required).
  const [metrics, setMetrics] = useState<string[]>([EXACT_MATCH]);
  const [scoreOn, setScoreOn] = useState(true);
  const [status, setStatus] = useState('idle');
  const [detail, setDetail] = useState<RagasRunDetail | null>(null);
  // 이번 패스가 도는 케이스들. 전체 실행이면 전부라 표식이 의미가 없고, 제자리
  // 재실행이면 부분 집합이라 그 줄만 '다시 도는 중' 으로 선다.
  const [rerunning, setRerunning] = useState<Set<number> | null>(null);
  // 끝난 실행의 케이스 목록에서 고른 것 — 새 실행이 뜨면 비운다.
  const rerunPick = usePickedCases(detail?.ragas_run_id);
  const [error, setError] = useState<string | null>(null);
  // Live streaming state: results trickle in (answers first, then scores).
  const [live, setLive] = useState<RagasResultRow[]>([]);
  const [total, setTotal] = useState(0);
  // What the *server* said this run scores. Survives a refresh (the RUNNING event
  // is replayed on reattach), unlike the `metrics` form state above.
  const [runMetrics, setRunMetrics] = useState<RagasMetric[] | null>(null);
  const [cancelling, setCancelling] = useState(false);
  // Node/version the running run was started with. Kept separately from the form
  // so the live header stays right after a refresh, when the form is back to
  // its defaults but the run is still going.
  const [runMeta, setRunMeta] = useState<{ nodeNm: string; verLabel: string } | null>(null);
  const runIdRef = useRef<number | null>(null);
  const resumedRef = useRef(false);
  const wsRef = useRef<EventSource | null>(null);
  // Manual (raw single message) state.
  const [message, setMessage] = useState(SAMPLE_MESSAGE);
  const [expected, setExpected] = useState("");

  const [callStatus, setCallStatus] = useState<'idle' | 'running' | 'done' | 'failed'>('idle');
  const [callResult, setCallResult] = useState<DirectResult | null>(null);
  const [callError, setCallError] = useState<string | null>(null);
  // 기대 정답이 쓰이는 곳은 정답 일치만이 아니다 — RAGAS 의 answer_correctness ·
  // context_recall 도 이 값으로 채점하므로, 채점을 켠 실행이면 늘 받는다.
  const wantsExpected = scoreOn;

  // 실행 버튼에 적는 건수.
  const data = dataSummary(source, datasets, datasetId, folders, caseType, pickedCases ? pickedCases.size : null);

  useEffect(() => {
    if (!nodeNm) { setVersions([]); return; }
    api.get<PromptVersionSummary[]>(`/nodes/${encodeURIComponent(nodeNm)}/prompts`).then(setVersions).catch(() => setVersions([]));
  }, [nodeNm]);
  // Default to the latest version of the selected node (list is newest-first).
  useEffect(() => { setVer(versions[0]?.prompt_id ?? null); }, [versions]);

  // Every run names the API it calls; a prompt-version target additionally needs
  // both halves of the identity. The button's disabled state is the whole
  // message — each unmet condition is a control still sitting empty above it.
  const targetReady = target !== 'prompt' || (!!nodeNm && ver != null);
  const apiReady = endpointId != null;
  const scoreReady = !scoreOn || metrics.length > 0;
  const canRun = apiReady && targetReady && scoreReady && !modelErr && !!datasetId;
  const canCall =
    apiReady && targetReady && scoreReady && !modelErr && callStatus !== 'running' && !!message.trim();

  /** Open the run's event stream. Used both when starting a run and when
   * reattaching to one a previous page load left in flight — the server replays
   * everything already emitted, so either entry point ends up with the same view. */
  function attach(runId: number, epId: number | null) {
    runIdRef.current = runId;
    const ws = connectRagasRunWs(runId, {
      onMessage: async (m: RunWsMessage) => {
        if (m.event === 'RUNNING') {
          setTotal(m.total ?? 0);
          if (m.metrics) setRunMetrics(m.metrics);
          // 남겨 둔 줄이 있을 때만 표식이 뜻을 가진다 — 빈 목록에서 시작하는
          // 보통의 실행은 어차피 도는 것만 나오므로 '다시 도는 중' 이 군더더기다.
          setRerunning((cur) => (cur === null ? null : new Set((m.case_ids ?? []).filter((x): x is number => x != null))));
        } else if (m.event === 'ANSWER' || m.event === 'SCORE') {
          setTotal(m.total);
          setLive((cur) => upsertResult(cur, m.result));
        } else if (m.event === 'DONE' || m.event === 'FAILED' || m.event === 'CANCELLED') {
          // 상태 전환이 먼저다. 아래 상세 조회는 기록이 지워진 실행이면 실패하는데,
          // 그 실패가 여기서 던져지면 패널은 영영 '실행 중'으로 남는다 — 실행
          // 버튼은 취소 버튼인 채, 취소할 실행은 없는 상태.
          clearActiveRun('single');
          ws.close();
          setRerunning(null);
          setStatus(m.event === 'DONE' ? 'done' : m.event === 'CANCELLED' ? 'cancelled' : 'failed');
          try {
            setDetail(await api.get<RagasRunDetail>(`/ragas-runs/${runId}`));
          } catch (e) {
            setError(m.event === 'FAILED' && m.error ? m.error : errText(e));
          }
        }
      },
    }, { side: 'a', endpointId: epId });
    wsRef.current = ws;
  }

  // Resume a run this tab was streaming before a refresh. The run kept executing
  // on the server; only the connection was lost.
  useEffect(() => {
    if (resumedRef.current) return; // React StrictMode runs mount effects twice in dev
    resumedRef.current = true;
    const saved = readActiveRun<ActiveSingleRun>('single');
    if (!saved) return;
    setSource('dataset');
    // A run recorded without a node was aimed at an endpoint, not a version.
    // A resumed version run predates the block, so it must not drop the form
    // back into the blocked target — the run itself still streams either way.
    setTarget(saved.nodeNm && PROMPT_TARGET_ENABLED ? 'prompt' : 'endpoint');
    setScoreOn(saved.scoreOn);
    setRunMeta({ nodeNm: saved.nodeNm, verLabel: saved.verLabel });
    setStatus('running');
    attach(saved.runId, saved.endpointId);
    // Mount only: a resume must not re-fire when the form state settles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Switch the panel onto a run that was armed elsewhere — a re-run started from
   * this panel or from the records drawer.
   *
   * 재실행은 그 실행을 그 자리에서 다시 돌리는 것이라, 목록을 비우고 시작하면
   * 방금까지 보던 스물네 줄이 사라졌다가 세 줄로 돌아온다. 그래서 스트림을 열기
   * **전에** 지금 기록을 읽어 깔아 둔다 — 서버는 스트림이 열릴 때 비로소 그
   * 케이스들의 옛 줄을 지우므로, 이 순서에서만 옛 줄을 온전히 받을 수 있다.
   */
  async function follow(s: ActiveSingleRun) {
    wsRef.current?.close();
    setError(null); setDetail(null); setStatus('running');
    setTotal(0); setRunMetrics(null); setCancelling(false);
    setSource('dataset');
    setScoreOn(s.scoreOn);
    setRunMeta({ nodeNm: s.nodeNm, verLabel: s.verLabel });
    let seeded = false;
    try {
      const prev = await api.get<RagasRunDetail>(`/ragas-runs/${s.runId}`);
      if (prev.results.length) {
        setLive(prev.results);
        // 빈 집합으로 시작해 RUNNING 이 실제 목록을 채운다. null 이면 '남겨 둔 줄이
        // 없는 실행' 이라 표식을 아예 달지 않는다.
        setRerunning(new Set());
        seeded = true;
      }
    } catch {
      // 기록을 못 읽어도 실행은 돈다 — 예전처럼 빈 목록에서 채워 나간다.
    }
    if (!seeded) { setLive([]); setRerunning(null); }
    attach(s.runId, s.endpointId);
  }

  useEffect(() => {
    const onAttach = (e: Event) => follow((e as CustomEvent<ActiveSingleRun>).detail);
    window.addEventListener(SINGLE_ATTACH_EVENT, onAttach);
    return () => window.removeEventListener(SINGLE_ATTACH_EVENT, onAttach);
    // follow only touches setters and refs, so the first render's copy is enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function run() {
    if (!canRun || datasetId == null) return;
    void startRun({ datasetId, caseType, caseIds: pickedCases ? Array.from(pickedCases) : null });
  }

  /**
   * 실행을 띄운다. 폼이 고른 값으로 부를 때는 `run()` 이 감싸고, 바구니는 자기가
   * 모은 것을 그대로 넘긴다 — 바구니를 폼 상태에 먼저 써 넣고 부르면, 데이터셋이
   * 바뀔 때 고른 케이스를 비우는 effect 가 그 사이에 돌아 값이 날아간다.
   */
  async function startRun(
    { datasetId: dsId, caseType: type, caseIds }: { datasetId: number; caseType: string | null; caseIds: number[] | null },
  ) {
    if (!(apiReady && targetReady && scoreReady && !modelErr)) return;
    setError(null); setDetail(null); setStatus('running');
    setLive([]); setTotal(0); setRunMetrics(null); setCancelling(false); setRerunning(null); runIdRef.current = null;
    const byPrompt = target === 'prompt';
    // Only the target under test is pinned; everything else runs as the agent's
    // own config has it. A URL belongs to an endpoint test, models to a model test.

    const meta = { nodeNm: byPrompt ? nodeNm : '', verLabel: verLabel(byPrompt ? ver : null) };
    setRunMeta(meta);
    try {
      const r = await api.post<{ ragas_run_id: number }>('/flow/test/ragas', {
        dataset_id: dsId, case_type: type, metrics: scoreOn ? metrics : [], score: scoreOn,
        case_ids: caseIds,
        node_nm: byPrompt ? nodeNm : null, prompt_id: byPrompt ? ver : null,
        models: target === 'model' ? toSelection(models) : {},
      });
      saveActiveRun('single', { runId: r.ragas_run_id, endpointId, baseUrl: null, scoreOn, ...meta });
      attach(r.ragas_run_id, endpointId);
    } catch (e) { setError(errText(e)); setStatus('failed'); }
  }

  /** 기록의 실행 하나를 이 패널의 결과 자리에 띄운다 — 끝난 실행이 남기는 모양과
   * 같아서, 결과를 보려고 다른 화면으로 갈 일이 없다. */
  async function openRecord(id: number) {
    setError(null); setLive([]); setTotal(0); setRunMetrics(null); setRunMeta(null); setRerunning(null);
    try {
      const d = await api.get<RagasRunDetail>(`/ragas-runs/${id}`);
      setDetail(d);
      setStatus(d.status === 'FAILED' ? 'failed' : d.status === 'CANCELLED' ? 'cancelled' : 'done');
    } catch (e) {
      setError(errText(e));
    }
  }

  async function cancel() {
    const id = runIdRef.current;
    if (id == null) return;
    setCancelling(true);
    try {
      await api.post(`/ragas-runs/${id}/cancel`, {});
    } catch (e) {
      setCancelling(false);
      // 취소할 실행이 없다는 답(404 기록이 지워짐 / 409 이미 끝남)이면, 멈춰 있는
      // 건 실행이 아니라 이 화면이다 — 스트림을 닫고 실행 버튼을 되돌린다.
      if (e instanceof ApiError && (e.status === 404 || e.status === 409)) {
        wsRef.current?.close();
        clearActiveRun('single');
        await settle(id);
        return;
      }
      setError(errText(e));
    }
  }

  /** End the panel on whatever the record says, or — when there is no record
   * left to read — on the fact that there isn't one. */
  async function settle(id: number) {
    try {
      const d = await api.get<RagasRunDetail>(`/ragas-runs/${id}`);
      setDetail(d);
      setStatus(d.status === 'DONE' ? 'done' : d.status === 'CANCELLED' ? 'cancelled' : 'failed');
    } catch {
      setStatus('failed');
      setError('실행 기록이 없습니다 — 실행 중에 기록이 삭제된 것 같습니다. 다시 실행해 주세요.');
    }
  }

  async function call() {
    if (!canCall) return;
    setCallError(null); setCallResult(null); setCallStatus('running');
    const byPrompt = target === 'prompt';
    try {
      setCallResult(await api.post<DirectResult>('/flow/test/direct', {
        message,
        // The three targets are exclusive — only the one under test is pinned.
        // A version is swapped active, or a URL is called as it stands, or the
        // models are overridden; never more than one at a time.
        prompt_id: byPrompt ? ver : null,
        endpoint_id: endpointId,
        score: scoreOn,
        metrics: scoreOn ? metrics : undefined,
        expected_output: wantsExpected ? expected.trim() || null : null,
        models: target === 'model' ? toSelection(models) : {},
      }));
      setCallStatus('done');
    } catch (e) { setCallError(errText(e)); setCallStatus('failed'); }
  }

  const verLabel = (id: number | null) => {
    // 모델 대상은 버전을 바꾸지 않는다는 점에서 Default 와 같은 호출이지만,
    // 헤더가 "모델을 시험한 실행"으로 읽히도록 따로 이름을 단다.
    if (target === 'model') return 'Model';
    // 버전이 없으면 바꾼 것이 없다 — 대상 토글과 같은 이름으로 적는다.
    if (!id) return 'Default';
    const found = versions.find((v) => v.prompt_id === id);
    return found ? `v${found.version_no}` : `ID ${id}`;
  };

  return {
    datasets,
    nodes,
    target,
    setTarget,
    source,
    setSource,
    endpoints,
    endpointId,
    setEndpointId,
    nodeNm,
    setNodeNm,
    versions,
    ver,
    setVer,
    datasetId,
    setDatasetId,
    caseType,
    setCaseType,
    folders,
    pickedCases,
    setPickedCases,
    picking,
    setPicking,
    roles,
    models,
    setModels,
    modelErr,
    metrics,
    setMetrics,
    scoreOn,
    setScoreOn,
    status,
    detail,
    rerunning,
    rerunPick,
    error,
    live,
    total,
    runMetrics,
    cancelling,
    runMeta,
    message,
    setMessage,
    expected,
    setExpected,
    callStatus,
    callResult,
    callError,
    wantsExpected,
    data,
    canRun,
    canCall,
    run,
    cancel,
    settle,
    call,
    openRecord,
    verLabel,
  };
}

export type SingleRun = ReturnType<typeof useSingleRun>;
