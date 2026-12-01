'use client';

import { useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Select, Textarea } from '@/components/ui/Field';
import type { RagasRunDetail } from '@/lib/types';
import RerunButton from './RerunButton';
import { SingleRunSummaryDashboard } from './RunSummaryDashboard';
import { KeyBreakdown } from './KeyBreakdown';
import LastRunPreview from './LastRunPreview';
import AddExpectedButton from './AddExpectedButton';
import CasePickerModal from './CasePickerModal';
import { ValuePanel, valueFields } from './MatchDiff';
import {
  CategorySelect,
  DatasetPurposeLine,
  DatasetSelect,
  EndpointSelect,
  EvalOptions,
  InlineDivider,
  InlineField,
  ScoreToggle,
  SegToggle,
  ErrBox,
  PROMPT_TARGET_ENABLED,
  StatusPill,
  TraceTag,
  VersionSelect,
  CancelRunButton,
  CaseTable,
  ScoreBars,
  ElapsedTag,
  RerunSummary,
  RUN_TERMINAL,
  RunDurationTag,
  AnswerBox,
  PendingHint,
  RunProgress,
  scoredMetrics,
} from './shared';
import { ModelPicker } from './ModelPicker';
import { PlayIcon } from './RunSetupToolbar';
import { directScoresRow, useSingleRun, type DirectResult } from './useSingleRun';


/** 직접 입력 한 번의 결과 — 답변(JSON 이면 키 · 값 표), 중간 변수, 채점, Contexts, 원문.
 * Single Run 화면과 워크벤치가 같은 카드를 쓴다. */
export function DirectCallResult({ result: callResult, message, expected }: { result: DirectResult; message: string; expected: string }) {
  const [showRaw, setShowRaw] = useState(false);
  const manualScores = directScoresRow(callResult);
  return (
    <Card>
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h3 className="text-sm font-semibold text-ink">Response</h3>
        <ElapsedTag ms={callResult.elapsed_ms} />
      </div>
      <div className="p-4">
        {(() => {
          // 기대 정답 없이 부른 JSON 결과는 키 · 값 표로, 그 자리에서 정답으로 굳힐 수 있게.
          const scoredText = callResult.trace_value ?? callResult.response;
          const keyed = !expected.trim() && !!valueFields(scoredText, !callResult.trace_value);
          const add = !expected.trim() && (
            <AddExpectedButton
              question={message}
              contexts={callResult.docs}
              answer={callResult.response}
              traceValue={callResult.trace_value}
            />
          );
          if (!keyed) {
            return (
              <>
                {add && <div className="mb-2 flex justify-end">{add}</div>}
                <AnswerBox text={callResult.response} />
              </>
            );
          }
          return (
            <>
              <ValuePanel
                text={scoredText!}
                unwrapBody={!callResult.trace_value}
                label={callResult.trace_value ? '중간 변수' : '답변'}
                tag={callResult.trace_value ? callResult.trace_var_nm || 'trace' : null}
                trailing={add}
              />
              {callResult.trace_value && (
                <div className="mt-4">
                  <p className="mb-1.5 eyebrow">답변</p>
                  <AnswerBox text={callResult.response} />
                </div>
              )}
            </>
          );
        })()}
        {/* 응답에 실리지 않는 중간 변수를 노드가 남겼을 때만 나온다.
            정답 일치는 답변이 아니라 이 값으로 매겨진다. 위에서 표로 이미
            보였으면 되풀이하지 않는다. */}
        {callResult.trace_value && !(!expected.trim() && valueFields(callResult.trace_value, false)) && (
          <div className="mt-4 border-t border-line pt-3">
            <p className="mb-1.5 flex items-center gap-1.5 eyebrow">
              중간 변수 <TraceTag name={callResult.trace_var_nm} />
            </p>
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-line bg-surface-2 p-3 text-xs text-ink">
              {callResult.trace_value}
            </pre>
          </div>
        )}
        {callResult.score_error && (
          <p className="mt-4 rounded-sm border border-bad-line bg-bad-soft px-3 py-2 text-xs text-bad">
            채점 실패 — {callResult.score_error}
          </p>
        )}
        {manualScores && <div className="mt-4"><ScoreBars row={manualScores} verdict /></div>}
        {callResult.docs.length > 0 && (
          <div className="mt-4 border-t border-line pt-3">
            <p className="mb-1.5 eyebrow">Contexts ({callResult.docs.length})</p>
            <ol className="max-h-48 list-decimal space-y-1 overflow-y-auto pl-4 text-xs text-muted">
              {callResult.docs.map((d, i) => (<li key={i} className="whitespace-pre-wrap break-words">{d}</li>))}
            </ol>
          </div>
        )}
        <div className="mt-4 border-t border-line pt-3">
          <button type="button" onClick={() => setShowRaw((v) => !v)} className="text-xs font-medium text-muted hover:text-ink">
            {showRaw ? 'Hide raw response' : 'Raw response (JSON)'}
          </button>
          {showRaw && (
            <pre className="mt-2 max-h-72 overflow-auto rounded-sm border border-line bg-surface-2 p-3 text-xs text-ink">
              {JSON.stringify(callResult.raw, null, 2)}
            </pre>
          )}
        </div>
      </div>
    </Card>
  );
}

/** Single tab. Three questions, asked in the same order as the Compare tab:
 * 대상 (which prompt version, or which endpoint as-is) × 입력 (a dataset or one
 * typed message) × 채점. The two axes are independent — every combination runs. */
export default function SingleRunPanel() {
  const {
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
  } = useSingleRun();


  // 실행 조건 카드: 대상·Agent·입력·실행 한 줄, (모델 대상이면) role 표, 채점 한 줄.
  // 항목마다 한 행을 주면 화면의 절반이 아직 누르지도 않은 폼이 된다.
  const inner = (
    <>
      <div className="space-y-2.5">
        <Card className="px-4 py-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
            {/* 대상 = 무엇을 바꾸는가. 셋 중 하나만 변인이고 나머지는 손대지
                않는다 — 그래서 고른 것의 컨트롤만 옆에 나온다. */}
            <InlineField label="대상">
              <SegToggle
                value={target}
                onChange={setTarget}
                options={[
                  { id: 'endpoint', label: 'Default', title: '프롬프트도 모델도 건드리지 않고, 고른 Agent 를 지금 상태 그대로 호출합니다' },
                  { id: 'model', label: 'Model', title: 'role 별 모델을 바꿔서 실행합니다' },
                  { id: 'prompt', label: 'Prompt', title: '고른 프롬프트 버전을 활성화한 뒤 실행합니다', disabled: !PROMPT_TARGET_ENABLED },
                ]}
              />
              {target === 'prompt' && (
                <>
                  <Select variant="chip" value={nodeNm} onChange={(e) => setNodeNm(e.target.value)} className="w-40">
                    <option value="" disabled>노드</option>
                    {nodes.map((n) => (<option key={n.node_nm} value={n.node_nm}>{n.node_nm}</option>))}
                  </Select>
                  <VersionSelect versions={versions} value={ver} onChange={setVer} className="w-28" placeholder="버전" />
                </>
              )}
            </InlineField>

            <InlineDivider />

            <InlineField label="Agent">
              <EndpointSelect endpoints={endpoints} value={endpointId} onChange={setEndpointId} />
            </InlineField>

            <InlineDivider />

            <InlineField label="입력">
              <SegToggle
                value={source}
                onChange={setSource}
                options={[{ id: 'dataset', label: '데이터셋' }, { id: 'manual', label: '직접 입력' }]}
              />
              {source === 'dataset' && (
                <>
                  <DatasetSelect variant="chip" datasets={datasets} value={datasetId} onChange={setDatasetId} />
                  <CategorySelect cats={folders} value={caseType} onChange={setCaseType} />
                  {datasetId != null && (
                    <span className="inline-flex items-center">
                      <Button
                        variant="secondary"
                        size="md"
                        className="!h-[34px]"
                        onClick={() => setPicking(true)}
                        title="이 데이터셋(폴더)에서 돌릴 케이스만 고릅니다"
                      >
                        {pickedCases ? `선택 ${pickedCases.size}건` : '케이스 선택'}
                      </Button>
                      {pickedCases && (
                        <button
                          type="button"
                          aria-label="선택 해제"
                          title="선택 해제 — 전체 실행"
                          onClick={() => setPickedCases(null)}
                          className="ml-1 rounded-full p-1 text-muted-soft transition-colors hover:bg-surface-3 hover:text-ink"
                        >
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
                            <path d="M18 6 6 18M6 6l12 12" />
                          </svg>
                        </button>
                      )}
                    </span>
                  )}
                </>
              )}
            </InlineField>

            <InlineDivider />

            {/* 실행 버튼은 방금 고른 입력 바로 옆에 선다. 카드 오른쪽 끝으로
                밀어두면 폼과 버튼 사이가 비어, 조건을 다 채우고도 어디를 눌러야
                하는지 한 번 더 찾게 된다. */}
            <div className="flex shrink-0 items-center gap-2.5">
              {source === 'dataset' ? (
                <Button
                  size="md"
                  variant={status === 'running' ? 'secondary' : 'primary'}
                  className="!h-[34px] whitespace-nowrap"
                  disabled={status === 'running' ? cancelling : !canRun}
                  onClick={status === 'running' ? cancel : run}
                >
                  {status === 'running' ? (
                    cancelling ? '취소 중…' : '취소'
                  ) : (
                    <>
                      <PlayIcon />
                      {data.count != null ? `${data.count}건 실행` : '실행'}
                    </>
                  )}
                </Button>
              ) : (
                <Button size="md" variant="primary" className="!h-[34px] whitespace-nowrap" disabled={!canCall} onClick={call}>
                  {callStatus === 'running' ? '호출 중…' : '호출'}
                </Button>
              )}
              {modelErr && <span className="text-caption text-bad">{modelErr}</span>}
              <StatusPill status={source === 'dataset' ? status : callStatus} />
            </div>

            {source === 'dataset' && <DatasetPurposeLine datasets={datasets} datasetId={datasetId} />}
          </div>

          {/* 모델 대상일 때만 role 표가 열린다 — 다른 대상에서는 실행에 쓰이지도 않는다. */}
          {target === 'model' && (
            <div className="mt-2.5 border-t border-line pt-2.5">
              <ModelPicker roles={roles} columns={[{ key: 'a', drafts: models, onChange: setModels }]} />
            </div>
          )}

          {/* 채점은 자기 줄을 쓴다 — 지표가 켜지고 꺼질 때마다 위 줄이 접혀서 실행
              버튼까지 밀려 내려가던 자리다. */}
          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line pt-2.5">
            <InlineField label="채점">
              <ScoreToggle on={scoreOn} onChange={setScoreOn} />
              {scoreOn && (
                <>
                  <EvalOptions metrics={metrics} setMetrics={setMetrics} />
                  {metrics.length === 0 && <span className="text-caption text-bad">하나 이상</span>}
                </>
              )}
            </InlineField>
          </div>

          {source === 'manual' && (
            <div className="mt-2.5 grid gap-2.5 border-t border-line pt-2.5 sm:grid-cols-2">
              <Textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={3}
                placeholder="메시지 *"
                className="w-full text-sm"
              />
              {wantsExpected && (
                <Textarea
                  value={expected}
                  onChange={(e) => setExpected(e.target.value)}
                  rows={3}
                  placeholder="기대 정답"
                  className="w-full text-sm"
                />
              )}
            </div>
          )}
        </Card>

        {picking && datasetId != null && (
          <CasePickerModal
            datasetId={datasetId}
            caseType={caseType}
            value={pickedCases}
            onClose={() => setPicking(false)}
            onApply={setPickedCases}
          />
        )}
      </div>

      {source === 'manual' ? (
        <>
          {callError && <ErrBox msg={callError} />}
          {callStatus === 'idle' && !callError && (
            <LastRunPreview kind="single" />
          )}
          {callStatus === 'running' && (
            <Card className="px-6 py-12 text-center"><PendingHint label="외부 API 호출 중…" /></Card>
          )}
          {callResult && callStatus !== 'running' && (
            <DirectCallResult result={callResult} message={message} expected={expected} />
          )}
        </>
      ) : (
        <>
          {error && <ErrBox msg={error} />}
          {detail?.error_msg && <ErrBox msg={detail.error_msg} />}

          {status === 'idle' && !error && (
            <LastRunPreview kind="single" />
          )}

          {/* Live streaming view while running: answers appear first, scores fill in. */}
          {status === 'running' && (
            <Card>
              <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3 text-xs text-muted">
                <h3 className="mr-1 text-sm font-semibold text-ink">Results</h3>
                <Badge tone="neutral" dot>{cancelling ? 'CANCELLING' : 'RUNNING'}</Badge>
                {(runMeta?.nodeNm ?? nodeNm) && <span className="font-medium text-ink">{runMeta?.nodeNm ?? nodeNm}</span>}
                <Badge tone="neutral">{runMeta?.verLabel ?? verLabel(ver)}</Badge>
              </div>
              <div className="border-b border-line px-4 py-3">
                <RunProgress rows={live} total={total} scoreOn={scoreOn} metrics={runMetrics} />
              </div>
              <div className="p-4">
                {live.length > 0 ? (
                  <div className="overflow-hidden rounded-sm border border-line bg-surface">
                    <CaseTable
                      detail={{ results: live } as RagasRunDetail}
                      scored={scoreOn}
                      rerunning={rerunning ?? undefined}
                    />
                  </div>
                ) : (
                  <div className="py-8 text-center"><PendingHint label="답변 생성 중…" /></div>
                )}
              </div>
            </Card>
          )}

          {detail && status !== 'running' && (
            <div className="space-y-4">
              {/* Anything scored at all — runMean is RAGAS-only, so gating on it
                  would drop the dashboard for a 정답 일치 only run. */}
              {scoredMetrics(detail).length > 0 && <SingleRunSummaryDashboard detail={detail} />}
              {/* 어떤 키가 자주 깨졌나 — 케이스 목록을 열기 전에 답하는 판. */}
              <KeyBreakdown rows={detail.results} />
              <Card>
                <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3 text-xs text-muted">
                  <h3 className="mr-1 text-sm font-semibold text-ink">Results Detail</h3>
                  <Badge tone={detail.status === 'FAILED' ? 'bad' : 'neutral'} dot>{detail.status}</Badge>
                  {detail.node_nm && <span className="font-medium text-ink">{detail.node_nm}</span>}
                  {detail.prompt_id && <Badge tone="neutral">{verLabel(detail.prompt_id)}</Badge>}
                  <span className="ml-auto flex items-center gap-2">
                    <RerunSummary detail={detail} />
                    <RunDurationTag runs={[detail]} />
                    <span>·</span>
                    <span>Engine {detail.engine ?? '—'}</span>
                    <span>·</span>
                    <span>{detail.results.length} case{detail.results.length === 1 ? '' : 's'}</span>
                    {/* 지난 실행을 기록에서 열면 상태가 PENDING·RUNNING 일 수 있다 —
                        그때는 취소만 서고, 재실행은 끝난 뒤에야 선다(아직 도는 실행에
                        재실행을 보내면 서버가 "아직 끝나지 않은 실행입니다" 로 되돌린다). */}
                    {RUN_TERMINAL.includes(detail.status) ? (
                      <RerunButton detail={detail} picking={rerunPick} className="ml-1" />
                    ) : (
                      <CancelRunButton
                        runs={[{ ragas_run_id: detail.ragas_run_id, status: detail.status }]}
                        onDone={() => void openRecord(detail.ragas_run_id)}
                      />
                    )}
                  </span>
                </div>
                <div className="p-4">
                  <div className="overflow-hidden rounded-sm border border-line bg-surface">
                    <CaseTable detail={detail} picking={rerunPick} onPassChanged={() => void settle(detail.ragas_run_id)} />
                  </div>
                </div>
              </Card>
            </div>
          )}
        </>
      )}
    </>
  );

  return <div className="space-y-5">{inner}</div>;
}
