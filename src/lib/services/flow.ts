import { readConn, withConn } from "@/lib/db";
import type { OracleConnection, OracleModule } from "@/lib/db";
import { ApiError, badRequest, errorText, notFound } from "@/lib/http";
import { METRIC_COLS, effectiveExactExpr, insertReturningId, mapRagasRun, runCols } from "@/lib/db/rows";
import { hasColumn } from "@/lib/db/optionalColumn";
import { ALL_METRICS, DIRECT_SINK_NM, EXACT_MATCH, PICKED_CASES, SYSTEM_USER } from "@/lib/types";
import type {
  EndpointHeader,
  FlowCurrent,
  LlmMetric,
  ModelSelection,
  RagasMetric,
  RagasRunOut,
  RagasResultRow,
  RunEvent,
} from "@/lib/types";
import { exactMatchScore } from "@/lib/exactMatch";
import { getCaseDelayMs, resolveRagasEngine } from "@/lib/config";
import { sleep } from "@/lib/sleep";
import { requireDataset } from "./datasets";
import { CONFIG_ENDPOINT_A, CONFIG_ENDPOINT_B, resolveEndpoint, selectableEndpoints } from "./endpoints";
import { currentModelSnapshot, explicitSnapshot, modelSnapshot, pinContext } from "./models";
import { llmKeyHeaders } from "./llmServers";
import { stageCallConfig, writeCallConfig } from "./callConfig";
import * as agent from "./externalAgent";
import { readTraceVar } from "./trace";
import * as registry from "./runRegistry";
import { chosenMetrics, llmMetrics, parseCase, scoreCaseAsync, toScore } from "./ragas";
import type { CaseScore } from "./ragas";

// ---- current flow (node list) ----

export async function getCurrentFlow(): Promise<FlowCurrent> {
  return readConn(async (conn) => {
    // Distinct NODE_NM ordered by first appearance; latest version per node.
    const res = await conn.execute(
      `SELECT PROMPT_ID, NODE_NM, VERSION_NO, MODEL_NM, CRT_TM
         FROM PTX_PROMPT_HIS
        ORDER BY CRT_TM DESC, PROMPT_ID DESC`,
    );
    const rows = (res.rows ?? []) as Record<string, unknown>[];
    const latest = new Map<string, { prompt_id: number; version_no: string; model_nm: string | null }>();
    const order: string[] = [];
    // rows are newest-first → first seen per node is the latest.
    for (const r of rows) {
      const nm = String(r.NODE_NM);
      if (!latest.has(nm)) {
        latest.set(nm, {
          prompt_id: Number(r.PROMPT_ID),
          version_no: String(r.VERSION_NO),
          model_nm: r.MODEL_NM != null ? String(r.MODEL_NM) : null,
        });
      }
    }
    // Node order by first appearance (oldest prompt_id first) for a stable list.
    const seen = new Set<string>();
    for (const r of [...rows].sort((a, b) => Number(a.PROMPT_ID) - Number(b.PROMPT_ID))) {
      const nm = String(r.NODE_NM);
      if (!seen.has(nm)) {
        seen.add(nm);
        order.push(nm);
      }
    }
    return {
      nodes: order.map((nm) => {
        const lp = latest.get(nm)!;
        return {
          node_nm: nm,
          latest_prompt_id: lp.prompt_id,
          latest_version_no: lp.version_no,
          latest_model_nm: lp.model_nm,
        };
      }),
    };
  }, { nodes: [] });
}

// ---- run row helper ----

/**
 * What this run pins its models to. A run tab always sends a selection — every
 * role, exactly as shown — so that is taken literally. Only a caller that sends
 * none at all falls back to the saved role defaults.
 */
async function runModels(
  conn: OracleConnection,
  sel: ModelSelection | null | undefined,
): Promise<string | null> {
  // The picked model carries the server it runs on; the address behind that
  // name is resolved here rather than trusted from the request.
  return sel ? explicitSnapshot(sel, await pinContext(conn)) : modelSnapshot(conn);
}

async function fetchRun(conn: OracleConnection, runId: number): Promise<RagasRunOut | null> {
  const res = await conn.execute(`SELECT ${await runCols(conn)} FROM PTX_RUN_MAS WHERE RUN_ID = :id`, { id: runId });
  const rows = (res.rows ?? []) as Record<string, unknown>[];
  return rows.length ? mapRagasRun(rows[0]) : null;
}

async function promptNode(conn: OracleConnection, promptId: number): Promise<string | null> {
  const res = await conn.execute(`SELECT NODE_NM FROM PTX_PROMPT_HIS WHERE PROMPT_ID = :id`, { id: promptId });
  const rows = (res.rows ?? []) as Record<string, unknown>[];
  return rows.length ? String(rows[0].NODE_NM) : null;
}

/**
 * Settle which folder a run covers. null = the whole dataset.
 *
 * An empty folder is refused rather than started: a run over zero cases
 * finishes instantly with no rows and every score null, which reads in the
 * records list exactly like a run that failed.
 */
async function runCaseType(
  conn: OracleConnection,
  datasetId: number,
  requested: string | null | undefined,
): Promise<string | null> {
  const ct = (requested ?? "").trim();
  if (!ct) return null;
  const res = await conn.execute(
    `SELECT COUNT(*) AS N FROM PTX_DATASET_DET
      WHERE DATASET_ID = :id AND NVL(TYPE_CD, 'NORMAL') = :ct`,
    { id: datasetId, ct },
  );
  const n = Number(((res.rows ?? []) as Record<string, unknown>[])[0]?.N ?? 0);
  if (n === 0) throw badRequest(`'${ct}' 폴더에 케이스가 없습니다`);
  return ct;
}

// ---- create runs ----

export async function createFlowRagasRun(args: {
  datasetId: number;
  caseType?: string | null;
  caseIds?: number[] | null;
  metrics: string[];
  nodeNm?: string | null;
  promptId?: number | null;
  score?: boolean;
  models?: ModelSelection | null;
}): Promise<RagasRunOut> {
  await requireDataset(args.datasetId);
  return withConn(async (conn, oracle) => {
    // A hand-picked run writes the reserved PICKED_CASES in the folder column: the
    // records list reads it as '선택 N건', and a run whose picked set was lost (a
    // server restart before it started) ends with 0 cases instead of quietly
    // running a whole folder.
    let subset: number[] | null = null;
    let caseType: string | null;
    if (args.caseIds != null) {
      const want = Array.from(
        new Set((Array.isArray(args.caseIds) ? args.caseIds : []).map(Number).filter(Number.isInteger)),
      );
      if (!want.length) throw badRequest("실행할 케이스를 하나 이상 고르세요");
      const have = new Set((await loadCases(conn, args.datasetId, null)).map((c) => c.case_id));
      subset = want.filter((id) => have.has(id));
      if (!subset.length) throw badRequest("고른 케이스가 이 데이터셋에 없습니다");
      caseType = PICKED_CASES;
    } else {
      caseType = await runCaseType(conn, args.datasetId, args.caseType);
    }
    if (args.promptId != null) {
      const nm = await promptNode(conn, args.promptId);
      if (nm === null || (args.nodeNm != null && nm !== args.nodeNm)) {
        throw notFound(`prompt version ${args.promptId} not found for node ${JSON.stringify(args.nodeNm)}`);
      }
    }
    // METRIC_CTN='[]' marks a no-scoring run (answers only); chosenMetrics never
    // returns [] so the marker can't collide with a real selection.
    const chosen = args.score === false ? [] : chosenMetrics(args.metrics);
    const id = await insertReturningId(
      conn,
      oracle,
      `INSERT INTO PTX_RUN_MAS (PROMPT_ID, DATASET_ID, DATASET_NM, TYPE_CD, STATUS_CD, METRIC_CTN, MODEL_CTN, USER_ID)
       VALUES (:pid, :did, (SELECT DATASET_NM FROM PTX_DATASET_MAS WHERE DATASET_ID = :did),
               :ctype, 'PENDING', :metrics, :models, :cby) RETURNING RUN_ID INTO :out_id`,
      {
        pid: args.promptId ?? null,
        did: args.datasetId,
        ctype: caseType,
        metrics: JSON.stringify(chosen),
        models: await runModels(conn, args.models),
        cby: SYSTEM_USER,
      },
    );
    if (subset) RUN_SUBSETS.set(id, new Set(subset));
    return (await fetchRun(conn, id))!;
  }, { commit: true });
}

/**
 * Cases a re-test run is limited to, by run id. Held in memory rather than on
 * the run row (no schema change): the client opens the run's stream right after
 * creating it, and `setupRun` takes the set once. Parked on globalThis so a dev
 * hot reload of this module does not drop a set between create and stream.
 */
const RUN_SUBSETS: Map<number, Set<number>> =
  ((globalThis as { __ptxRunSubsets?: Map<number, Set<number>> }).__ptxRunSubsets ??= new Map());

/** The source run's current dataset name, refusing a run that cannot be re-tested. */
async function rerunDatasetName(conn: OracleConnection, src: RagasRunOut): Promise<string> {
  const ds = src.dataset_id == null
    ? []
    : ((await conn.execute(`SELECT DATASET_NM FROM PTX_DATASET_MAS WHERE DATASET_ID = :did`, {
        did: src.dataset_id,
      })).rows ?? []) as Record<string, unknown>[];
  if (!ds.length) throw badRequest("데이터셋이 삭제된 실행이라 다시 돌릴 수 없습니다");
  const name = String(ds[0].DATASET_NM);
  if (name === DIRECT_SINK_NM) throw badRequest("직접 입력 실행은 재테스트할 수 없습니다 — 데이터셋 실행에서만 됩니다");
  return name;
}

/** Cases any of these runs got 불일치 on (정답 일치 = 0) that are still in the
 * dataset. For an A/B pair that is either side's failures — the re-test is a
 * comparison again, so both sides run the same set. */
async function mismatchCaseIds(conn: OracleConnection, datasetId: number, runIds: number[]): Promise<number[]> {
  const binds: Record<string, unknown> = { did: datasetId };
  const names = runIds.map((id, i) => {
    binds[`r${i}`] = id;
    return `:r${i}`;
  });
  // 사람이 통과시킨 케이스는 빠진다 — 손으로 맞다고 판단해 둔 것을 다시 돌려
  // 또 불일치로 만들면, 그 판단이 매번 없던 일이 된다.
  const exact = await effectiveExactExpr(conn, "r.");
  const res = await conn.execute(
    `SELECT DISTINCT r.CASE_ID
       FROM PTX_RUN_DET r
       JOIN PTX_DATASET_DET c ON c.CASE_ID = r.CASE_ID AND c.DATASET_ID = :did
      WHERE r.RUN_ID IN (${names.join(", ")}) AND ${exact} = 0`,
    binds,
  );
  const ids = ((res.rows ?? []) as Record<string, unknown>[]).map((r) => Number(r.CASE_ID));
  if (!ids.length) throw badRequest("다시 돌릴 불일치 케이스가 없습니다");
  return ids;
}

/** 고른 케이스만 다시 돌릴 때. 원래 실행에 있었고 아직 데이터셋에 남아 있는 것만
 * 받는다 — 다른 실행의 케이스 id 를 끼워 넣어도 그 실행 밖으로는 나가지 않는다. */
async function pickedCaseIds(
  conn: OracleConnection,
  datasetId: number,
  runIds: number[],
  caseIds: number[],
): Promise<number[]> {
  const uniq = [...new Set(caseIds)];
  if (!uniq.length) throw badRequest("다시 돌릴 케이스를 고르세요");
  if (uniq.length > 1000) throw badRequest("한 번에 1000건까지 다시 돌릴 수 있습니다");
  const binds: Record<string, unknown> = { did: datasetId };
  const runNames = runIds.map((id, i) => {
    binds[`r${i}`] = id;
    return `:r${i}`;
  });
  const caseNames = uniq.map((id, i) => {
    binds[`c${i}`] = id;
    return `:c${i}`;
  });
  const res = await conn.execute(
    `SELECT DISTINCT r.CASE_ID
       FROM PTX_RUN_DET r
       JOIN PTX_DATASET_DET c ON c.CASE_ID = r.CASE_ID AND c.DATASET_ID = :did
      WHERE r.RUN_ID IN (${runNames.join(", ")}) AND r.CASE_ID IN (${caseNames.join(", ")})`,
    binds,
  );
  const ids = ((res.rows ?? []) as Record<string, unknown>[]).map((r) => Number(r.CASE_ID));
  if (!ids.length) throw badRequest("고른 케이스가 데이터셋에 남아 있지 않습니다");
  return ids;
}

/** 끝나지 않은 실행은 다시 돌릴 수 없다 — 돌아가는 중인 실행의 결과 행을 지우면
 * 진행 중인 스트림이 자기가 쓴 것을 잃는다. */
const SETTLED = new Set(["DONE", "FAILED", "CANCELLED"]);

/**
 * 이 실행을 `ids` 만 다시 돌릴 수 있는 상태로 되돌린다 — 새 실행을 만들지 않고.
 *
 * 여기서는 아무것도 지우지 않는다. 실행 행을 PENDING 으로 돌려 스트림이 열리기를
 * 기다리게 하고, 다시 돌릴 케이스 집합만 적어 둔다. 옛 결과를 실제로 치우는 건
 * 스트림이 열려 setupRun 이 돌 때다 — 버튼만 누르고 창을 닫아 버려도 기록이
 * 결과 없는 껍데기로 남지 않는다. 실행 단위 점수도 건드리지 않는다: 재실행이
 * 끝나면 finalize 가 결과 행 전체에서 다시 내고, 끝나지 않으면 옛 점수가 옛
 * 결과와 함께 그대로 맞아떨어진다.
 *
 * TYPE_CD 는 건드리지 않는다. 몇 건만 다시 돌렸다고 해서 이 실행이 덮는 범위가
 * 바뀌는 건 아니다 — 여전히 같은 데이터셋(폴더)의 실행이다.
 */
async function resetForRerun(conn: OracleConnection, runId: number, ids: number[]): Promise<void> {
  await conn.execute(
    `UPDATE PTX_RUN_MAS SET STATUS_CD = 'PENDING', END_TM = NULL, ERROR_CTN = NULL WHERE RUN_ID = :id`,
    { id: runId },
  );
  RUN_SUBSETS.set(runId, new Set(ids));
}

/**
 * 이 실행을 그 자리에서 다시 돌린다 — 불일치였던 케이스만, 또는 `caseIds` 로
 * 고른 케이스만. 새 기록이 생기지 않고 이 실행의 해당 케이스 결과가 덮인다.
 *
 * 새 실행을 만들지 않는 건 기록의 뜻 때문이다. 재실행은 "이 실행을 다시 해 본
 * 것" 이지 별개의 실행이 아니라서, 목록에 한 줄이 더 서면 같은 조건의 실행이
 * 두 개인 것처럼 읽히고 둘 중 어느 쪽이 지금 상태인지가 흐려진다.
 */
export async function createMismatchRerun(sourceRunId: number, caseIds?: number[] | null): Promise<RagasRunOut> {
  const run = await withConn(async (conn) => {
    const src = await fetchRun(conn, sourceRunId);
    if (!src) throw notFound("ragas run not found");
    if (src.ab_group_id != null) throw badRequest("Compare 실행은 A·B 를 함께 다시 돌립니다");
    if (!SETTLED.has(src.status)) throw badRequest("아직 끝나지 않은 실행입니다");
    await rerunDatasetName(conn, src);
    const ids = caseIds
      ? await pickedCaseIds(conn, src.dataset_id, [sourceRunId], caseIds)
      : await mismatchCaseIds(conn, src.dataset_id, [sourceRunId]);
    await resetForRerun(conn, sourceRunId, ids);
    return (await fetchRun(conn, sourceRunId))!;
  }, { commit: true });
  // 되돌려 둔 실행을 여기서 바로 띄운다 — 커밋이 끝난 뒤라야 executeRun 이 PENDING
  // 행을 제대로 읽는다. 자세한 이유는 kickRerun 주석.
  await kickRerun(run);
  return run;
}

/** A·B 한 쌍을 그 자리에서 다시 돌린다 — 어느 한쪽이라도 불일치였던 케이스만.
 * 두 사이드가 같은 집합을 돌려야 다시 비교가 되므로 집합은 하나다. */
export async function createAbMismatchRerun(
  groupId: number,
  caseIds?: number[] | null,
): Promise<{ ragas_run_a_id: number; ragas_run_b_id: number }> {
  const { a, b } = await withConn(async (conn) => {
    const res = await conn.execute(
      `SELECT RUN_ID FROM PTX_RUN_MAS WHERE AB_GROUP_ID = :g ORDER BY RUN_ID ASC`,
      { g: groupId },
    );
    const runIds = ((res.rows ?? []) as Record<string, unknown>[]).map((r) => Number(r.RUN_ID));
    if (runIds.length !== 2) throw notFound("compare run not found");
    const a = (await fetchRun(conn, runIds[0]))!;
    const b = (await fetchRun(conn, runIds[1]))!;
    if (!SETTLED.has(a.status) || !SETTLED.has(b.status)) throw badRequest("아직 끝나지 않은 실행입니다");
    await rerunDatasetName(conn, a);
    const ids = caseIds
      ? await pickedCaseIds(conn, a.dataset_id, runIds, caseIds)
      : await mismatchCaseIds(conn, a.dataset_id, runIds);
    await resetForRerun(conn, a.ragas_run_id, ids);
    await resetForRerun(conn, b.ragas_run_id, ids);
    return { a, b };
  }, { commit: true });
  // 커밋 뒤 두 사이드를 서버에서 바로 띄운다 — Compare 탭이 아직 안 떠 있어도
  // PENDING 에 멈추지 않는다. 열리는 두 스트림은 그냥 붙어서 따라 본다.
  await kickAbRerun(a, b);
  return { ragas_run_a_id: a.ragas_run_id, ragas_run_b_id: b.ragas_run_id };
}

/**
 * 재실행을 서버에서 곧바로 실행한다 — 브라우저가 스트림을 열어 주기를 기다리지
 * 않는다.
 *
 * 왜 필요한가: 실행은 PENDING 으로 만들어지고, streamRun 이 열릴 때 비로소
 * registry.startRun 으로 돈다. 보통 실행은 띄운 그 탭이 곧바로 스트림을 여니 문제가
 * 없지만, 재실행은 결과 화면·기록에서 띄워 스트리밍 탭(Single/Compare)으로 넘기는
 * 길이라, 그 탭이 아직 mount 돼 있지 않으면(특히 이번 세션에 Compare 를 한 번도 안
 * 열었을 때) 넘기는 이벤트를 놓쳐 실행이 PENDING 에 그대로 머문다. 서버가 바로
 * 시작해 두면 브라우저가 붙든 안 붙든 돈다 — 나중에 열리는 스트림은 registry 가
 * 이미 살아 있는 실행에 붙여(startRun 이 false 를 돌려줌) 지나간 것을 replay 한다.
 *
 * 엔드포인트를 등록 목록에서 못 찾으면(지워진 드문 경우) 시작하지 않고 예전처럼
 * 스트림이 끌고 가도록 둔다 — 여기서 섣불리 FAILED 로 떨구지 않는다.
 */
async function kickRerun(run: RagasRunOut): Promise<void> {
  const endpointId = await rerunEndpointId(run);
  if (endpointId == null) return;
  registry.startRun(run.ragas_run_id, (emit, sig) =>
    executeRun(run.ragas_run_id, emit, sig, { endpointId }));
}

/** A·B 재실행 — 두 사이드를 각자 제 엔드포인트로 띄운다. 서로 다른 API 면
 * 엔드포인트 비교라 side 로 가른다(rerun.ts 의 `saved.side` 와 같은 규칙). 둘
 * 모두 attachBoth 가 열던 두 스트림과 같은 방식으로 독립해서 돈다. */
async function kickAbRerun(a: RagasRunOut, b: RagasRunOut): Promise<void> {
  const [idA, idB] = await Promise.all([rerunEndpointId(a), rerunEndpointId(b)]);
  if (idA == null || idB == null) return;
  const side = idA !== idB;
  registry.startRun(a.ragas_run_id, (emit, sig) =>
    executeRun(a.ragas_run_id, emit, sig, { endpointId: idA, side: side ? "a" : null }));
  registry.startRun(b.ragas_run_id, (emit, sig) =>
    executeRun(b.ragas_run_id, emit, sig, { endpointId: idB, side: side ? "b" : null }));
}

/** 이 실행이 부른 API 를 등록 목록에서 다시 찾아 그 id 를 돌려준다 — 이름 먼저,
 * 없으면 주소로. 클라이언트(rerun.ts 의 endpointOf)가 POST 전에 같은 목록으로 이미
 * 확인하므로 보통은 반드시 찾힌다. 못 찾으면 null(호출부가 서버 시작을 건너뛴다). */
async function rerunEndpointId(run: RagasRunOut): Promise<number | null> {
  const list = await selectableEndpoints();
  const ep =
    (run.endpoint_nm ? list.find((e) => e.endpoint_nm === run.endpoint_nm) : undefined) ??
    (run.endpoint_url ? list.find((e) => e.endpoint_url === run.endpoint_url) : undefined);
  return ep?.endpoint_id ?? null;
}

export async function createFlowRagasAbRun(args: {
  datasetId: number;
  caseType?: string | null;
  nodeNm?: string | null;
  promptIdA?: number | null;
  promptIdB?: number | null;
  metrics: string[];
  score?: boolean;
  modelsA?: ModelSelection | null;
  modelsB?: ModelSelection | null;
}): Promise<{ ragas_run_a_id: number; ragas_run_b_id: number }> {
  await requireDataset(args.datasetId);
  return withConn(async (conn, oracle) => {
    // Both sides get the same category — an A/B over two different case
    // sets would not be a comparison.
    const caseType = await runCaseType(conn, args.datasetId, args.caseType);
    // Prompt versions are optional: an A/B may instead pin each side to its own
    // endpoint (base_url passed on the run's stream), in which case there is no
    // version to swap and PROMPT_ID stays null.
    for (const pid of [args.promptIdA, args.promptIdB]) {
      if (pid == null) continue;
      const nm = await promptNode(conn, pid);
      if (nm === null || (args.nodeNm != null && nm !== args.nodeNm)) {
        throw notFound(`prompt version ${pid} not found for node ${JSON.stringify(args.nodeNm)}`);
      }
    }
    const chosen = args.score === false ? [] : chosenMetrics(args.metrics);
    // Each side pins its own models, which is the only way a model-vs-model
    // comparison can work: one shared setting would hand both sides the same
    // value. The Compare tab pre-fills both from the defaults, so leaving them alone
    // varies the prompt/endpoint and nothing else.
    const ids: number[] = [];
    for (const [pid, models] of [
      [args.promptIdA ?? null, await runModels(conn, args.modelsA)],
      [args.promptIdB ?? null, await runModels(conn, args.modelsB)],
    ] as [number | null, string | null][]) {
      const id = await insertReturningId(
        conn,
        oracle,
        `INSERT INTO PTX_RUN_MAS (PROMPT_ID, DATASET_ID, DATASET_NM, TYPE_CD, STATUS_CD, METRIC_CTN, MODEL_CTN, USER_ID)
         VALUES (:pid, :did, (SELECT DATASET_NM FROM PTX_DATASET_MAS WHERE DATASET_ID = :did),
                 :ctype, 'PENDING', :metrics, :models, :cby) RETURNING RUN_ID INTO :out_id`,
        {
          pid, did: args.datasetId, ctype: caseType,
          metrics: JSON.stringify(chosen), models, cby: SYSTEM_USER,
        },
      );
      ids.push(id);
    }
    const group = ids[0];
    await conn.execute(`UPDATE PTX_RUN_MAS SET AB_GROUP_ID = :g WHERE RUN_ID IN (:a, :b)`, {
      g: group,
      a: ids[0],
      b: ids[1],
    });
    return { ragas_run_a_id: ids[0], ragas_run_b_id: ids[1] };
  }, { commit: true });
}

// ---- direct external-API calls (recorded as ENGINE_CD='direct') ----

const DIRECT_ENGINE = "direct";
/** ENGINE_CD value for a run scored only by 정답 일치 (no judge LLM involved). */
const EXACT_ENGINE = "exact";

async function directSinkDatasetId(conn: OracleConnection, oracle: OracleModule): Promise<number> {
  const res = await conn.execute(
    `SELECT DATASET_ID FROM PTX_DATASET_MAS WHERE DATASET_NM = :nm AND ACTIVE_YN = 'N' FETCH FIRST 1 ROWS ONLY`,
    { nm: DIRECT_SINK_NM },
  );
  const rows = (res.rows ?? []) as Record<string, unknown>[];
  if (rows.length) return Number(rows[0].DATASET_ID);
  return insertReturningId(
    conn,
    oracle,
    `INSERT INTO PTX_DATASET_MAS (DATASET_NM, DESC_CTN, ACTIVE_YN, USER_ID)
     VALUES (:nm, :descr, 'N', :cby) RETURNING DATASET_ID INTO :out_id`,
    { nm: DIRECT_SINK_NM, descr: "직접 호출 기록 전용 (자동 생성, 목록 비표시)", cby: SYSTEM_USER },
  );
}

/** Make the one call, with the requested prompt version swapped active for its
 * duration. Same swap a dataset run performs — a manual message aimed at a
 * version has to hit the same agent state a dataset run would. Without a
 * version there is nothing to swap: the endpoint answers as it stands. */
async function callForPrompt(
  args: Parameters<typeof agent.runDirect>[0] & { promptId?: number | null },
): Promise<agent.AgentAnswer> {
  if (args.promptId == null) return agent.runDirect(args);
  return withConn(async (conn) => {
    const nm = await promptNode(conn, args.promptId!);
    if (nm === null) throw notFound(`prompt version ${args.promptId} not found`);
    await swapActive(conn, nm, args.promptId!);
    try {
      return await agent.runDirect(args);
    } finally {
      await deactivateNode(conn, nm);
    }
  });
}

export interface DirectRunResult extends agent.AgentAnswer {
  run_id: number;
  scores: CaseScore | null;
  score_error: string | null;
  /** Intermediate variable the agent captured for this call, if any. Same
   * mechanism a dataset run uses: a row in PTX_TRACE_HIS under our TRACE_ID.
   * null when the node wrote nothing — then the answer is all there is. */
  trace_var_nm: string | null;
  trace_value: string | null;
  /** Wall time of the endpoint call, in ms. Scoring is not counted. */
  elapsed_ms: number;
  /** Request → first token, in ms. null when the endpoint did not stream. */
  ttft_ms: number | null;
}

export interface DirectRunArgs {
  message: string;
  promptId?: number | null;
  /** Which registered endpoint (PTX_ENDPOINT_MAS) answers. Resolved into the URL
   * and headers below before the call — the screen only ever sends the id. */
  endpointId?: number | null;
  baseUrl?: string | null;
  headers?: EndpointHeader[] | null;
  authKey?: string | null;
  userId?: string | null;
  side?: agent.FlowSide | null;
  score?: boolean;
  metrics?: string[];
  expectedOutput?: string | null;
  models?: ModelSelection | null;
}

export async function recordDirectRun(argsIn: DirectRunArgs): Promise<DirectRunResult> {
  // A picked endpoint decides both the URL and the headers, so it is resolved
  // once here rather than re-read at each layer below.
  const picked = await resolveEndpoint(argsIn.endpointId);
  if (argsIn.endpointId != null && !picked) {
    throw notFound(`등록되지 않은 API입니다: ${argsIn.endpointId}`);
  }
  const args: DirectRunArgs = picked
    ? { ...argsIn, baseUrl: picked.url, headers: picked.headers }
    : argsIn;
  // What the run tab had on screen. No selection at all (a caller outside the
  // tabs) falls back to the saved role defaults.
  const models = args.models
    ? explicitSnapshot(args.models, await pinContext())
    : await currentModelSnapshot();
  // Issued up front so the config can be staged under it before the call. The run
  // row does not exist yet — RUN_ID is backfilled once it does.
  const callId = agent.nextTraceId();
  await stageCallConfig(callId, null, models);
  // Same measurement a dataset case gets: the endpoint call alone.
  const startedAt = Date.now();
  const data = await callForPrompt({ ...args, traceId: callId, extraHeaders: llmKeyHeaders(models) });
  const elapsedMs = Date.now() - startedAt;
  // Timed inside the client, at the first token off the wire — null unless the
  // endpoint streamed its answer.
  const ttftMs = data.ttftMs ?? null;
  // Read before scoring: when the node captured a variable, that is what the
  // case is judged on, exactly as in a dataset run.
  const captured = await readConn((conn) => readTraceVar(conn, callId), null);
  // Optional inline scoring — a single case whose ground truth is whatever the
  // caller typed as the expected answer (blank → gt-based metrics stay null).
  const groundTruth = args.expectedOutput?.trim() ? args.expectedOutput : null;
  const metrics: RagasMetric[] = args.score ? chosenMetrics(args.metrics ?? []) : [];
  const llm = llmMetrics(metrics);
  let scores: CaseScore | null = null;
  let scoreErr: string | null = null;
  let engine: "RAGAS" | "FALLBACK" | null = null;
  if (llm.length) {
    engine = resolveRagasEngine();
    try {
      scores = await scoreCaseAsync({
        question: args.message,
        answer: data.response,
        contexts: data.docs,
        groundTruth,
        metrics: llm,
        engine,
      });
    } catch (e) {
      scoreErr = errorText(e).slice(0, 1000);
    }
  }
  // unwrapBody must stay off for a captured variable — its own `body` key is
  // real data, not the endpoint envelope.
  const em = metrics.includes(EXACT_MATCH)
    ? exactMatchScore(captured ? captured.ctn : data.response, groundTruth, { unwrapBody: !captured })
    : null;
  const dec = (m: LlmMetric) => (scores ? toScore(scores[m] ?? null) : null);
  const runId = await withConn(async (conn, oracle) => {
    const sinkId = await directSinkDatasetId(conn, oracle);
    const runId = await insertReturningId(
      conn,
      oracle,
      `INSERT INTO PTX_RUN_MAS (PROMPT_ID, DATASET_ID, DATASET_NM, STATUS_CD, ENGINE_CD, METRIC_CTN, MODEL_CTN, USER_ID, START_TM, END_TM,
                                 ENDPOINT_NM, ENDPOINT_URL,
                                 EXACT_VAL, FAITH_VAL, ANS_RELEVANCY_VAL, CNTX_PRECISION_VAL, CNTX_RECALL_VAL, ANS_CORRECTNESS_VAL)
       VALUES (:pid, :did, :dnm, 'DONE', :eng, :met, :models, :cby, SYSTIMESTAMP, SYSTIMESTAMP,
               :enm, :eurl, :em, :f, :ar, :cp, :cr, :ac)
       RETURNING RUN_ID INTO :out_id`,
      {
        // Which version answered — a manual call aimed at a version is otherwise
        // indistinguishable in Records from one aimed at the endpoint.
        pid: args.promptId ?? null,
        did: sinkId,
        dnm: DIRECT_SINK_NM,
        // 어느 API 로 나갔는지. 등록 목록에서 고른 게 아니면 이름 없이 URL 만 남는다.
        enm: picked?.name ?? null,
        eurl: args.baseUrl ?? null,
        eng: engine ?? (metrics.length ? EXACT_ENGINE : DIRECT_ENGINE),
        met: metrics.length ? JSON.stringify(metrics) : "[]",
        models,
        cby: SYSTEM_USER,
        em,
        f: dec("faithfulness"),
        ar: dec("answer_relevancy"),
        cp: dec("context_precision"),
        cr: dec("context_recall"),
        ac: dec("answer_correctness"),
      },
    );
    const ttftCol = await hasColumn(conn, "PTX_RUN_DET", "TTFT_MS");
    await conn.execute(
      `INSERT INTO PTX_RUN_DET (RUN_ID, CASE_ID, QUESTION_CTN, ANSWER_CTN, CNTX_CTN, TRUTH_CTN, ERROR_CTN, ELAPSED_MS,
                                    TRACE_ID, TRACE_VAR_NM, TRACE_CTN,${ttftCol ? " TTFT_MS," : ""}
                                    EXACT_VAL, FAITH_VAL, ANS_RELEVANCY_VAL, CNTX_PRECISION_VAL, CNTX_RECALL_VAL, ANS_CORRECTNESS_VAL)
       VALUES (:rid, NULL, :q, :a, :ctx, :gt, :err, :el, :tid, :tvar, :tctn,${ttftCol ? " :ttft," : ""} :em, :f, :ar, :cp, :cr, :ac)`,
      {
        rid: runId,
        q: args.message,
        a: data.response,
        tid: callId,
        tvar: captured?.varNm ?? null,
        // Snapshot — PTX_TRACE_HIS gets purged on retention, run records do not.
        tctn: captured?.ctn ?? null,
        ctx: JSON.stringify(data.docs),
        gt: groundTruth,
        err: scoreErr,
        el: elapsedMs,
        ...(ttftCol ? { ttft: ttftMs } : {}),
        em,
        f: dec("faithfulness"),
        ar: dec("answer_relevancy"),
        cp: dec("context_precision"),
        cr: dec("context_recall"),
        ac: dec("answer_correctness"),
      },
    );
    // Backfill the staged row now that there is a run to attach it to, so it is
    // cleaned up with the record instead of lingering as an orphan.
    await conn.execute(`UPDATE PTX_CALL_MAS SET RUN_ID = :rid WHERE TRACE_ID = :t`, {
      rid: runId,
      t: callId,
    });
    return runId;
  }, { commit: true });
  // score_error rides back with the answer: the call succeeded, so failing
  // silently here would show a blank score block with no reason.
  const trace = { trace_var_nm: captured?.varNm ?? null, trace_value: captured?.ctn ?? null };
  if (!metrics.length) {
    return { ...data, ...trace, run_id: runId, elapsed_ms: elapsedMs, ttft_ms: ttftMs, scores: null, score_error: null };
  }
  return {
    ...data,
    ...trace,
    run_id: runId,
    elapsed_ms: elapsedMs,
    ttft_ms: ttftMs,
    scores: { ...(scores ?? {}), ...(metrics.includes(EXACT_MATCH) ? { exact_match: em } : {}) },
    score_error: scoreErr,
  };
}

/** One typed message, answered by two targets and recorded as an A/B pair.
 * Sequential on purpose: a prompt-version side swaps ACTIVE_YN globally, so
 * overlapping the calls would let B answer under A's prompt. The two runs are
 * linked by AB_GROUP_ID so Records reads them as one comparison. */
export async function recordDirectAbRun(args: {
  message: string;
  score?: boolean;
  metrics?: string[];
  expectedOutput?: string | null;
  a: Pick<DirectRunArgs, "promptId" | "endpointId" | "baseUrl" | "authKey" | "userId" | "models">;
  b: Pick<DirectRunArgs, "promptId" | "endpointId" | "baseUrl" | "authKey" | "userId" | "models">;
}): Promise<{ a: DirectRunResult; b: DirectRunResult }> {
  const common = {
    message: args.message,
    score: args.score,
    metrics: args.metrics,
    expectedOutput: args.expectedOutput,
  };
  // Say which side broke. Both sides run the same message, so an unlabelled
  // "답변 호출 실패" leaves the user guessing which endpoint or version is at fault.
  const sideRun = async (tag: string, a: DirectRunArgs) => {
    try {
      return await recordDirectRun(a);
    } catch (e) {
      throw new ApiError(502, `${tag} — ${errorText(e)}`);
    }
  };
  const a = await sideRun("A", { ...common, ...args.a, side: "a" });
  const b = await sideRun("B", { ...common, ...args.b, side: "b" });
  await withConn(async (conn) => {
    await conn.execute(`UPDATE PTX_RUN_MAS SET AB_GROUP_ID = :g WHERE RUN_ID IN (:a, :b)`, {
      g: a.run_id,
      a: a.run_id,
      b: b.run_id,
    });
  }, { commit: true });
  return { a, b };
}

function messageFromInputs(inputData: string): string {
  let obj: Record<string, string> = {};
  try {
    const parsed = JSON.parse(inputData);
    if (parsed && typeof parsed === "object") {
      for (const [k, v] of Object.entries(parsed)) obj[k] = String(v);
    }
  } catch {
    /* fall through */
  }
  for (const k of ["message", "question", "query", "input", "text"]) {
    if (obj[k]) return obj[k];
  }
  for (const v of Object.values(obj)) if (v) return v;
  return inputData;
}

// ---- cancel ----

export async function requestCancel(runId: number): Promise<{ status: string }> {
  const res = await withConn(async (conn) => {
    const run = await fetchRun(conn, runId);
    if (!run) throw notFound("ragas run not found");
    if (["DONE", "FAILED", "CANCELLED"].includes(run.status)) {
      throw new (await import("@/lib/http")).ApiError(409, `run already ${run.status}`);
    }
    // CANCELLING is a flag the run loop reads between cases and then writes
    // CANCELLED. That only works while the run is actually executing here. A run
    // that is not live in this process has no such loop — a PENDING rerun whose
    // stream never opened, or a run orphaned by a restart — so flipping it to
    // CANCELLING would strand it there forever. Settle those as CANCELLED now.
    // (A stream that opens later finds a terminal status and just replays it,
    // see streamRun; it does not re-run the cases.)
    if (!registry.isExecuting(runId)) {
      await conn.execute(
        `UPDATE PTX_RUN_MAS SET STATUS_CD = 'CANCELLED', END_TM = SYSTIMESTAMP
          WHERE RUN_ID = :id AND STATUS_CD NOT IN ('DONE','FAILED','CANCELLED')`,
        { id: runId },
      );
      return { status: "cancelled" };
    }
    await conn.execute(`UPDATE PTX_RUN_MAS SET STATUS_CD = 'CANCELLING' WHERE RUN_ID = :id`, { id: runId });
    return { status: "cancelling" };
  }, { commit: true });
  // The flag alone is read between cases only, so a cancel pressed during a
  // call used to wait out that call's whole timeout — minutes of "취소 중…" for
  // a button that had already done its job. Abort the run's in-flight requests
  // so the stop happens where the user pressed it. (No-op when it was not live.)
  registry.abortRun(runId);
  return res;
}

// ============================================================
// SSE run execution (replaces the old WebSocket streaming).
// ============================================================

export type Emit = (event: RunEvent) => void;

interface CaseRow {
  case_id: number;
  input_data: string;
  expected_output: string | null;
}

/** caseType null = the whole dataset. NVL: rows predating the category default
 * can hold NULL, and those are 미분류 like any other uncategorised case. */
async function loadCases(
  conn: OracleConnection,
  datasetId: number,
  caseType: string | null,
): Promise<CaseRow[]> {
  const res = await conn.execute(
    `SELECT CASE_ID, INPUT_CTN, EXPECT_CTN FROM PTX_DATASET_DET
      WHERE DATASET_ID = :id${caseType ? " AND NVL(TYPE_CD, 'NORMAL') = :ct" : ''}
      ORDER BY CASE_ID ASC`,
    caseType ? { id: datasetId, ct: caseType } : { id: datasetId },
  );
  return ((res.rows ?? []) as Record<string, unknown>[]).map((r) => ({
    case_id: Number(r.CASE_ID),
    input_data: String(r.INPUT_CTN ?? ""),
    expected_output: r.EXPECT_CTN != null ? String(r.EXPECT_CTN) : null,
  }));
}

async function isCancelRequested(conn: OracleConnection, runId: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return true;
  const res = await conn.execute(`SELECT STATUS_CD FROM PTX_RUN_MAS WHERE RUN_ID = :id`, { id: runId });
  const rows = (res.rows ?? []) as Record<string, unknown>[];
  return rows.length > 0 && rows[0].STATUS_CD === "CANCELLING";
}


async function fetchResultRow(conn: OracleConnection, resultId: number): Promise<RagasResultRow> {
  const { mapRagasResult, resultCols } = await import("@/lib/db/rows");
  const res = await conn.execute(`SELECT ${await resultCols(conn)} FROM PTX_RUN_DET WHERE RESULT_ID = :id`, {
    id: resultId,
  });
  const rows = (res.rows ?? []) as Record<string, unknown>[];
  return mapRagasResult(rows[0]);
}

interface Pending {
  resultId: number;
  caseId: number;
  question: string;
  contexts: string[];
  groundTruth: string | null;
  answer: string | null;
  error: boolean;
}

async function swapActive(conn: OracleConnection, nodeNm: string, promptId: number): Promise<void> {
  await conn.execute(`UPDATE PTX_PROMPT_HIS SET ACTIVE_YN = 'N' WHERE NODE_NM = :nm`, { nm: nodeNm });
  await conn.execute(`UPDATE PTX_PROMPT_HIS SET ACTIVE_YN = 'Y' WHERE PROMPT_ID = :id`, { id: promptId });
  await conn.commit();
}

async function deactivateNode(conn: OracleConnection, nodeNm: string): Promise<void> {
  await conn.execute(`UPDATE PTX_PROMPT_HIS SET ACTIVE_YN = 'N' WHERE NODE_NM = :nm`, { nm: nodeNm });
  await conn.commit();
}

interface RunCtx {
  runId: number;
  engine: "RAGAS" | "FALLBACK";
  /** false = answers-only run (METRIC_CTN='[]'): phase2 is skipped entirely. */
  score: boolean;
  metrics: RagasMetric[];
  /** Metrics that need the judge LLM — empty for a 정답 일치 only run. */
  llm: LlmMetric[];
  /** true when 정답 일치 is selected (scored inline in phase 1). */
  exact: boolean;
  /** Endpoint URL this run calls; null = the side's config URL. */
  baseUrl: string | null;
  /** Headers of the registered endpoint this run picked, when it picked one. */
  headers: EndpointHeader[] | null;
  /** Which configured endpoint this run calls (agent.a.url / agent.b.url). */
  side: agent.FlowSide | null;
  /** role→model JSON stamped on the run row at creation, replayed on every call
   * of this run. Read back from the row rather than recomputed so a mid-run edit
   * to the role defaults cannot change what half the cases ran under. */
  models: string | null;
  cases: CaseRow[];
  swapNode: string | null;
  /** Has any case captured an intermediate variable? null until the first case
   * answers. false skips the commit-race wait for the rest of the run. */
  traceSeen: boolean | null;
  pending: Pending[];
  cancelled: boolean;
}

async function setupRun(
  conn: OracleConnection,
  oracle: OracleModule,
  runId: number,
  emit: Emit,
  baseUrl: string | null,
  headers: EndpointHeader[] | null,
  side: agent.FlowSide | null,
  /** 등록 목록에서 고른 API 의 이름. 직접 URL 로 부른 실행에는 없다. */
  endpointNm: string | null,
  /** 기록에 남길 주소. 호출 주소를 side 가 정하는 A/B 에서만 baseUrl 과 갈린다 —
   * 그쪽은 baseUrl 이 null 인 채로 config.yml 의 사이드 URL 로 나가기 때문이다. */
  endpointUrl?: string | null,
): Promise<RunCtx | null> {
  const run = await fetchRun(conn, runId);
  if (!run) return null;
  // Already finished (e.g. an EventSource reconnected after completion) → replay
  // the terminal event and do NOT execute again.
  if (["DONE", "FAILED", "CANCELLED"].includes(run.status)) {
    if (run.status === "DONE") {
      const summary = Object.fromEntries(ALL_METRICS.map((m) => [m, run[m]])) as Record<string, number | null>;
      emit({ event: "DONE", run_id: runId, engine: run.engine, summary });
    } else if (run.status === "CANCELLED") {
      emit({ event: "CANCELLED", run_id: runId });
    } else {
      emit({ event: "FAILED", run_id: runId, error: run.error_msg ?? "failed" });
    }
    return null;
  }
  // METRIC_CTN='[]' = answers-only run: skip scoring later and leave ENGINE_CD empty.
  let parsedMetrics: string[] | null = null;
  try {
    parsedMetrics = run.metrics ? (JSON.parse(run.metrics) as string[]) : null;
  } catch {
    parsedMetrics = null;
  }
  const score = !(parsedMetrics && parsedMetrics.length === 0);
  const metrics = score ? chosenMetrics(parsedMetrics ?? [...ALL_METRICS]) : [];
  const llm = llmMetrics(metrics);
  const exact = metrics.includes(EXACT_MATCH);
  const engine = resolveRagasEngine();
  // A run scored only by 정답 일치 never touches the judge LLM, so it records
  // ENGINE_CD='exact' rather than claiming RAGAS/FALLBACK.
  //
  // 엔드포인트도 여기서 찍는다. 행이 만들어질 때(PENDING)는 아직 어디로 보낼지
  // 정해지지 않았고 — 그건 실행을 시작하는 쪽이 고른다 — 이 시점에는 정해져 있다.
  // FIRST_START_TM 은 비어 있을 때만 채운다 — 처음 돌 때 한 번 찍히고, 재실행은
  // START_TM 만 다시 찍는다. 컬럼이 없는 DB 에서는 이 절이 빠지고 예전과 같이 돈다.
  const firstTm = (await hasColumn(conn, "PTX_RUN_MAS", "FIRST_START_TM"))
    ? ", FIRST_START_TM = NVL(FIRST_START_TM, SYSTIMESTAMP)"
    : "";
  await conn.execute(
    `UPDATE PTX_RUN_MAS
        SET STATUS_CD = 'RUNNING', START_TM = SYSTIMESTAMP,
            ENDPOINT_NM = :enm, ENDPOINT_URL = :eurl${score ? ", ENGINE_CD = :eng" : ""}${firstTm}
      WHERE RUN_ID = :id`,
    score
      ? { enm: endpointNm, eurl: endpointUrl ?? baseUrl, eng: llm.length ? engine : EXACT_ENGINE, id: runId }
      : { enm: endpointNm, eurl: endpointUrl ?? baseUrl, id: runId },
  );
  await conn.commit();
  // A re-test run covers only the cases it was created for (createMismatchRerun).
  // Matched by id across the whole dataset: a case moved to another folder since
  // is still the case that failed.
  const only = RUN_SUBSETS.get(runId);
  RUN_SUBSETS.delete(runId);
  const cases = only
    ? (await loadCases(conn, run.dataset_id, null)).filter((c) => only.has(c.case_id))
    : await loadCases(conn, run.dataset_id, run.case_type);
  // 케이스 없는 오류 행(recordFailure) 만 먼저 치운다 — 이번 실행이 대신한다.
  // 케이스별 옛 결과는 그 케이스의 새 답이 들어오는 순간에 바꾼다(phase1). 미리
  // 다 지우면 재실행을 도중에 취소했을 때 아직 못 돈 케이스의 답이 사라진다.
  await deleteResultsFor(conn, runId, []);
  await conn.commit();
  emit({
    event: "RUNNING",
    run_id: runId,
    total: cases.length,
    metrics,
    case_ids: cases.map((c) => c.case_id),
  });

  // No prompt version on the run (A/B pinned to two endpoints) → nothing to swap:
  // the endpoint itself is the version under test.
  let swapNode: string | null = null;
  if (run.prompt_id) {
    const nm = await promptNode(conn, run.prompt_id);
    if (nm) {
      await swapActive(conn, nm, run.prompt_id);
      swapNode = nm;
    }
  }

  return {
    runId, engine, score, metrics, llm, exact, baseUrl, headers, side, cases, swapNode,
    models: run.model_snapshot,
    traceSeen: null, pending: [], cancelled: false,
  };
}

/** 한 실행에서 이 케이스들의 결과 행을 치운다. Oracle 의 IN 목록 상한 때문에
 * 500 개씩 끊어 돈다. */
async function deleteResultsFor(conn: OracleConnection, runId: number, caseIds: number[]): Promise<void> {
  await conn.execute(`DELETE FROM PTX_RUN_DET WHERE RUN_ID = :id AND CASE_ID IS NULL`, { id: runId });
  for (let i = 0; i < caseIds.length; i += 500) {
    const binds: Record<string, unknown> = { id: runId };
    const names = caseIds.slice(i, i + 500).map((cid, j) => {
      binds[`c${j}`] = cid;
      return `:c${j}`;
    });
    await conn.execute(
      `DELETE FROM PTX_RUN_DET WHERE RUN_ID = :id AND CASE_ID IN (${names.join(", ")})`,
      binds,
    );
  }
}

async function phase1(conn: OracleConnection, oracle: OracleModule, ctx: RunCtx, emit: Emit, signal?: AbortSignal): Promise<void> {
  const total = ctx.cases.length;
  // Read once per phase, so half a run cannot pace differently from the other
  // half because someone edited the config file while it was running.
  const delayMs = getCaseDelayMs();
  let done = 0;
  for (const [i, c] of ctx.cases.entries()) {
    // 케이스 사이 간격(agent.caseDelaySec) — 엔드포인트가 연속 호출을 못 받는
    // 경우를 위한 것이다. 첫 케이스는 기다리지 않고, 대기는 취소로 끊긴다:
    // 바로 아래 취소 확인이 대기 직후에 오도록 이 순서를 지킨다.
    if (i > 0 && delayMs > 0) await sleep(delayMs, signal);
    if (await isCancelRequested(conn, ctx.runId, signal)) {
      ctx.cancelled = true;
      break;
    }
    const fields = parseCase(c.input_data, c.expected_output);
    const message = fields.question || messageFromInputs(c.input_data);
    let answer: string | null = null;
    let error = false;
    let errMsg: string | null = null;
    let contexts = fields.contexts;
    let traceId: string | null = null;
    // The id is issued here, not inside the client, because the model config has
    // to be staged (and committed) under it before the request goes out.
    const callId = agent.nextTraceId();
    await writeCallConfig(conn, callId, ctx.runId, ctx.models);
    // Timed around the endpoint call alone — the config staging above and the
    // trace read below are ours, not the agent's, and would muddy the number.
    const startedAt = Date.now();
    let elapsedMs: number;
    // Request → first token, measured inside the client off the live stream.
    // Stays null when the endpoint answers in one body: there is no first token
    // to catch, and reporting the total under that name would be a lie.
    let ttftMs: number | null = null;
    try {
      // The LLM keys for this run's models go out with the request only — read
      // from config.yml now, never staged in PTX_CALL_MAS alongside the rest.
      const data = await agent.flowAnswer(
        message,
        ctx.baseUrl,
        ctx.side,
        callId,
        ctx.headers,
        llmKeyHeaders(ctx.models),
      );
      elapsedMs = Date.now() - startedAt;
      ttftMs = data.ttftMs ?? null;
      answer = data.response;
      traceId = data.traceId ?? null;
      if (!contexts.length && data.docs.length) contexts = data.docs;
    } catch (e) {
      // A failure took time too — for a timeout that time IS the finding.
      elapsedMs = Date.now() - startedAt;
      error = true;
      answer = null;
      errMsg = errorText(e).slice(0, 1000);
      traceId = agent.errorTraceId(e);
    }
    // Cancel cuts the call in flight, so the failure just caught may be the
    // cancel itself. That is not a result: recording it would leave the run
    // with a case that "failed" for no reason the user can act on.
    if (signal?.aborted) {
      ctx.cancelled = true;
      break;
    }
    // Some nodes are judged on a variable the response never carries — the agent
    // committed it to PTX_TRACE_HIS under this TRACE_ID. A row existing IS the
    // signal; nothing is configured per node or per case. Only the first case
    // waits out the commit race, so runs that never capture anything (the nodes
    // judged on their final answer) pay that wait once, not per case.
    const captured = await readTraceVar(conn, traceId, ctx.traceSeen !== false);
    if (captured) ctx.traceSeen = true;
    else if (ctx.traceSeen === null) ctx.traceSeen = false;
    else if (ctx.traceSeen && errMsg === null) {
      // The node records on every call, so a run that captured before and not now
      // died ahead of the capture. Say so — otherwise the answer is scored against
      // a ground truth meant for the variable and the X looks unexplained.
      errMsg = "트레이스 없음 — 최종 답변으로 채점됨";
    }
    // 정답 일치 needs no LLM, so it is decided here with the answer instead of
    // waiting for the scoring phase. A captured variable is scored even when the
    // call failed: the node may have committed it before dying downstream.
    const em =
      ctx.exact && (captured !== null || !error)
        ? exactMatchScore(captured ? captured.ctn : answer, fields.groundTruth, { unwrapBody: !captured })
        : null;
    const ttftCol = await hasColumn(conn, "PTX_RUN_DET", "TTFT_MS");
    // 제자리 재실행이면 이 케이스의 옛 결과를 새 결과와 같은 커밋에서 바꾼다.
    await conn.execute(`DELETE FROM PTX_RUN_DET WHERE RUN_ID = :id AND CASE_ID = :cid`, { id: ctx.runId, cid: c.case_id });
    const resultId = await insertReturningId(
      conn,
      oracle,
      `INSERT INTO PTX_RUN_DET (RUN_ID, CASE_ID, QUESTION_CTN, CNTX_CTN, TRUTH_CTN, ANSWER_CTN, ERROR_CTN, EXACT_VAL,
                                TRACE_ID, TRACE_VAR_NM, TRACE_CTN, ELAPSED_MS${ttftCol ? ", TTFT_MS" : ""})
       VALUES (:rid, :cid, :q, :ctx, :gt, :a, :err, :em, :tid, :tvar, :tctn, :el${ttftCol ? ", :ttft" : ""}) RETURNING RESULT_ID INTO :out_id`,
      {
        rid: ctx.runId,
        cid: c.case_id,
        q: fields.question,
        ctx: JSON.stringify(contexts),
        gt: fields.groundTruth,
        a: answer,
        err: errMsg,
        em,
        tid: traceId,
        tvar: captured?.varNm ?? null,
        // Snapshot — PTX_TRACE_HIS gets purged on retention, run records do not.
        tctn: captured?.ctn ?? null,
        el: elapsedMs,
        ...(ttftCol ? { ttft: ttftMs } : {}),
      },
    );
    await conn.commit();
    ctx.pending.push({
      resultId,
      caseId: c.case_id,
      question: fields.question,
      contexts,
      groundTruth: fields.groundTruth,
      answer,
      error,
    });
    done++;
    emit({ event: "ANSWER", run_id: ctx.runId, done, total, case_id: c.case_id, result: await fetchResultRow(conn, resultId) });
  }
}

/** Why a case ended up with no RAGAS score even though nothing errored.
 * faithfulness needs contexts; context_precision/recall need both contexts and a
 * ground truth; answer_correctness needs a ground truth; answer_relevancy needs
 * the embedding endpoint. */
function skipReason(contexts: string[], groundTruth: string | null): string {
  const missing: string[] = [];
  if (contexts.join("").trim() === "") missing.push("contexts");
  if (!(groundTruth ?? "").trim()) missing.push("정답(ground truth)");
  const why = missing.length
    ? `케이스에 ${missing.join(" · ")}이(가) 없어 해당 지표를 건너뛰었습니다.`
    : "심판이 유효한 점수를 반환하지 않았습니다.";
  return `채점된 지표가 없습니다 — ${why}`;
}

async function phase2(conn: OracleConnection, ctx: RunCtx, emit: Emit, signal?: AbortSignal): Promise<void> {
  const total = ctx.cases.length;
  let done = 0;
  for (const p of ctx.pending) {
    if (await isCancelRequested(conn, ctx.runId, signal)) {
      ctx.cancelled = true;
      break;
    }
    done++;
    if (p.answer !== null && !p.error) {
      try {
        const cs = await scoreCaseAsync({
          question: p.question,
          answer: p.answer,
          contexts: p.contexts,
          groundTruth: p.groundTruth,
          metrics: ctx.llm,
          engine: ctx.engine,
        });
        const sets: string[] = [];
        const binds: Record<string, unknown> = { id: p.resultId };
        let stored = false;
        for (const m of ctx.llm) {
          const dec = toScore(cs[m] ?? null);
          if (dec !== null) {
            sets.push(`${METRIC_COLS[m]} = :${m}`);
            binds[m] = dec;
            stored = true;
          }
        }
        if (stored) {
          await conn.execute(`UPDATE PTX_RUN_DET SET ${sets.join(", ")} WHERE RESULT_ID = :id`, binds);
        } else {
          // Nothing threw, so every selected metric simply had nothing to work
          // with. Say which input was missing — a blank score column with no
          // explanation reads as "RAGAS is broken".
          await conn.execute(`UPDATE PTX_RUN_DET SET ERROR_CTN = :err WHERE RESULT_ID = :id`, {
            err: skipReason(p.contexts, p.groundTruth),
            id: p.resultId,
          });
        }
      } catch (e) {
        // Same as phase 1: an aborted judge call is the cancel arriving, not a
        // scoring failure. Leave the case's answer as it stands and stop.
        if (signal?.aborted) {
          ctx.cancelled = true;
          break;
        }
        // Per-case scoring failure (e.g. LLM/embedding call failed) — record and continue.
        await conn.execute(`UPDATE PTX_RUN_DET SET ERROR_CTN = :err WHERE RESULT_ID = :id`, {
          err: errorText(e).slice(0, 1000),
          id: p.resultId,
        });
      }
      await conn.commit();
    }
    emit({ event: "SCORE", run_id: ctx.runId, done, total, case_id: p.caseId, result: await fetchResultRow(conn, p.resultId) });
  }
}

async function finalize(conn: OracleConnection, ctx: RunCtx, emit: Emit): Promise<void> {
  if (ctx.cancelled) {
    // Per-case scores computed before the stop stay exactly as they are — they
    // were real judgements on real answers, and throwing them away is what makes
    // a cancelled run useless to look at afterwards.
    //
    // The run-level averages stay NULL on purpose: an average over whatever
    // prefix happened to finish is not this dataset's score, and in Records it
    // would sit in the same column as fully scored runs.
    await conn.execute(`UPDATE PTX_RUN_MAS SET STATUS_CD = 'CANCELLED', END_TM = SYSTIMESTAMP WHERE RUN_ID = :id`, {
      id: ctx.runId,
    });
    await conn.commit();
    emit({ event: "CANCELLED", run_id: ctx.runId });
    return;
  }
  // 실행 단위 점수는 이 실행의 결과 행 전체에서 낸다. 방금 돌린 케이스만 세면
  // 제자리 재실행에서 남겨 둔 케이스가 통째로 빠진 점수가 기록에 남는다 — 24건짜리
  // 실행을 3건만 다시 돌리고 나면 그 3건의 평균이 실행 점수가 되어 버린다.
  const exactExpr = await effectiveExactExpr(conn);
  const avgRes = await conn.execute(
    `SELECT ${ALL_METRICS.map((m) =>
      `AVG(${METRIC_COLS[m] === "EXACT_VAL" ? exactExpr : METRIC_COLS[m]}) AS ${METRIC_COLS[m]}`,
    ).join(", ")}
       FROM PTX_RUN_DET WHERE RUN_ID = :id`,
    { id: ctx.runId },
  );
  const avgRow = (((avgRes.rows ?? []) as Record<string, unknown>[])[0] ?? {});
  const sets: string[] = [];
  const binds: Record<string, unknown> = { id: ctx.runId };
  const summary: Record<string, number | null> = {};
  for (const m of ALL_METRICS) {
    const raw = avgRow[METRIC_COLS[m]];
    const a = raw == null || !Number.isFinite(Number(raw)) ? null : Number(raw);
    sets.push(`${METRIC_COLS[m]} = :${m}`);
    binds[m] = a;
    summary[m] = a;
  }
  const firstEnd = (await hasColumn(conn, "PTX_RUN_MAS", "FIRST_END_TM"))
    ? ", FIRST_END_TM = NVL(FIRST_END_TM, SYSTIMESTAMP)"
    : "";
  await conn.execute(
    `UPDATE PTX_RUN_MAS SET STATUS_CD = 'DONE', END_TM = SYSTIMESTAMP${firstEnd}, ${sets.join(", ")} WHERE RUN_ID = :id`,
    binds,
  );
  await conn.commit();
  emit({
    event: "DONE",
    run_id: ctx.runId,
    engine: ctx.score ? (ctx.llm.length ? ctx.engine : EXACT_ENGINE) : null,
    summary,
  });
}

async function recordFailure(conn: OracleConnection, runId: number, msg: string, emit: Emit): Promise<void> {
  try {
    await conn.execute(
      `UPDATE PTX_RUN_MAS SET STATUS_CD = 'FAILED', ERROR_CTN = :err, END_TM = SYSTIMESTAMP WHERE RUN_ID = :id`,
      { err: msg.slice(0, 1000), id: runId },
    );
    await conn.execute(`INSERT INTO PTX_RUN_DET (RUN_ID, ERROR_CTN) VALUES (:id, :err)`, {
      id: runId,
      err: msg.slice(0, 1000),
    });
    await conn.commit();
  } catch {
    /* best effort */
  }
  emit({ event: "FAILED", run_id: runId, error: msg });
}

/** What endpoint a run talks to: the registered one it picked, or — when it
 * picked none — the side's configured endpoint. */
export interface RunEndpointOpts {
  endpointId?: number | null;
  baseUrl?: string | null;
  side?: agent.FlowSide | null;
}

/** Execute a single flow RAGAS run, streaming events via ``emit``. */
export async function executeRun(
  runId: number,
  emit: Emit,
  signal?: AbortSignal,
  opts?: RunEndpointOpts,
): Promise<void> {
  // Resolved once per run: every case of the run then calls the same endpoint
  // with the same headers, even if the registry is edited mid-run.
  const picked = await resolveEndpoint(opts?.endpointId);
  await withConn(async (conn, oracle) => {
    let ctx: RunCtx | null = null;
    try {
      ctx = await setupRun(
        conn,
        oracle,
        runId,
        emit,
        picked?.url ?? opts?.baseUrl ?? null,
        picked?.headers ?? null,
        opts?.side ?? null,
        picked?.name ?? null,
      );
      if (!ctx) return;
      try {
        await phase1(conn, oracle, ctx, emit, signal);
        if (!ctx.cancelled && ctx.score && ctx.llm.length) await phase2(conn, ctx, emit, signal);
      } finally {
        if (ctx.swapNode) await deactivateNode(conn, ctx.swapNode);
      }
      await finalize(conn, ctx, emit);
    } catch (e) {
      await recordFailure(conn, runId, errorText(e), emit);
    }
  });
}

/** A run left RUNNING with nothing driving it — the process that owned it is
 * gone. Re-executing would append a second set of PTX_RUN_DET rows, so it is
 * failed instead and the answers already stored stay readable. */
const INTERRUPTED = "실행이 중단되었습니다 (서버 재시작 등). 다시 실행해 주세요.";

async function runStatus(runId: number): Promise<string | null> {
  return readConn(async (conn) => {
    const res = await conn.execute(`SELECT STATUS_CD FROM PTX_RUN_MAS WHERE RUN_ID = :id`, { id: runId });
    const rows = (res.rows ?? []) as Record<string, unknown>[];
    return rows.length ? String(rows[0].STATUS_CD) : null;
  }, null as string | null);
}

async function markInterrupted(runId: number): Promise<void> {
  await withConn(async (conn) => {
    await conn.execute(
      `UPDATE PTX_RUN_MAS SET STATUS_CD = 'FAILED', ERROR_CTN = :err, END_TM = SYSTIMESTAMP
        WHERE RUN_ID = :id AND STATUS_CD NOT IN ('DONE', 'FAILED', 'CANCELLED')`,
      { err: INTERRUPTED, id: runId },
    );
  }, { commit: true });
}

/**
 * Drive one SSE connection for ``runId``: start the run if it hasn't started,
 * attach to it if it is already going, or replay its ending if it has finished.
 *
 * The returned promise settles when the run reaches a terminal event or the
 * client disconnects (``signal``). Disconnecting only detaches this listener —
 * the run itself keeps going, which is what makes a refresh survivable.
 */
export async function streamRun(
  runId: number,
  emit: Emit,
  signal?: AbortSignal,
  opts?: RunEndpointOpts,
): Promise<void> {
  if (!registry.isExecuting(runId)) {
    const status = await runStatus(runId);
    if (status === null) {
      emit({ event: "FAILED", run_id: runId, error: "ragas run not found" });
      return;
    }
    if (status === "RUNNING" || status === "CANCELLING") {
      await markInterrupted(runId);
      emit({ event: "FAILED", run_id: runId, error: INTERRUPTED });
      return;
    }
    if (status !== "PENDING") {
      // Already DONE/FAILED/CANCELLED → executeRun replays the terminal event.
      await executeRun(runId, emit, undefined, opts);
      return;
    }
    // The registry's signal, not this connection's: the run belongs to the
    // server, and only Cancel may stop it — a client that drops just detaches.
    registry.startRun(runId, (e, sig) => executeRun(runId, e, sig, opts));
  }

  await new Promise<void>((resolve) => {
    let unsub: (() => void) | null = null;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      unsub?.();
      resolve();
    };
    unsub = registry.subscribe(runId, (e) => {
      emit(e);
      if (registry.isTerminalEvent(e)) finish();
    });
    // Replay above may already have delivered the terminal event.
    if (settled || !unsub) {
      unsub?.();
      resolve();
      return;
    }
    if (signal) {
      if (signal.aborted) finish();
      else signal.addEventListener("abort", finish, { once: true });
    }
  });
}

/** Resolve an A/B group's two run ids and execute them (used by the SSE route). */
export async function executeAbGroup(groupId: number, emit: Emit, signal?: AbortSignal): Promise<void> {
  const ids = await readConn(async (conn) => {
    const res = await conn.execute(
      `SELECT RUN_ID FROM PTX_RUN_MAS WHERE AB_GROUP_ID = :g ORDER BY RUN_ID ASC`,
      { g: groupId },
    );
    return ((res.rows ?? []) as Record<string, unknown>[]).map((r) => Number(r.RUN_ID));
  }, [] as number[]);
  if (ids.length !== 2) {
    emit({ event: "FAILED", run_id: groupId, error: "ab pair not found" });
    return;
  }
  await executeAbRun(ids[0], ids[1], emit, signal);
}

/** Execute an A/B pair with phases interleaved: A answers → B answers → A scores → B scores. */
export async function executeAbRun(aId: number, bId: number, emit: Emit, signal?: AbortSignal): Promise<void> {
  await withConn(async (conn, oracle) => {
    const ctxs: (RunCtx | null)[] = [];
    try {
      const sides: agent.FlowSide[] = ["a", "b"];
      // 데이터셋 A/B 는 요청에 엔드포인트가 없다 — 두 사이드가 config.yml 의
      // agent.a / agent.b 를 각각 부른다. 그 둘을 여기서 풀어 두는 건 호출 주소를
      // 바꾸려는 게 아니라(외부 호출은 지금까지처럼 side 로 정해진다) 실행 행에
      // 어디로 갔는지를 남기기 위해서다.
      const cfgSides = await Promise.all([
        resolveEndpoint(CONFIG_ENDPOINT_A),
        resolveEndpoint(CONFIG_ENDPOINT_B),
      ]);
      for (const [i, id] of [aId, bId].entries()) {
        const cfg = cfgSides[i];
        ctxs.push(
          await setupRun(conn, oracle, id, emit, null, null, sides[i], cfg?.name ?? null, cfg?.url ?? null),
        );
      }
      // Phase 1 — answers for A, then B (each under its own active-prompt swap).
      for (const ctx of ctxs) {
        if (!ctx) continue;
        try {
          await phase1(conn, oracle, ctx, emit, signal);
        } finally {
          if (ctx.swapNode) await deactivateNode(conn, ctx.swapNode);
        }
      }
      // Phase 2 — scores for A, then B.
      for (const ctx of ctxs) {
        if (!ctx || ctx.cancelled || !ctx.score || !ctx.llm.length) continue;
        await phase2(conn, ctx, emit, signal);
      }
      for (const ctx of ctxs) {
        if (!ctx) continue;
        await finalize(conn, ctx, emit);
      }
    } catch (e) {
      for (const id of [aId, bId]) await recordFailure(conn, id, errorText(e), emit);
    }
  });
}
