'use client';

import {
  useCallback, useEffect, useRef, useState,
  type MouseEvent as ReactMouseEvent, type ReactNode,
} from 'react';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Field';
import { api, ApiError } from '@/lib/api';
import { copyText } from '@/lib/clipboard';
import { cn } from '@/lib/cn';
import { formatModelPair, formatModelSnapshot, parseModelSnapshot } from '@/lib/modelSnapshot';
import {
  ALL_METRICS,
  EXACT_MATCH,
  PICKED_CASES,
  RAGAS_METRICS,
  METRIC_LABELS,
  type RagasMetric,
  type Dataset,
  type DatasetCategory,
  type Endpoint,
  type LlmModel,
  type FlowCurrent,
  type FlowNode,
  type PromptVersionSummary,
  type RagasResultRow,
  type RagasRunDetail,
} from '@/lib/types';
import { MatchDiff, PaneLabel, ValuePanel, valueFields } from './MatchDiff';
import AddExpectedButton from './AddExpectedButton';

// ---- formatting ------------------------------------------------------------

/** The server's `{detail}` is already a sentence written for this screen — show
 * it as-is. JSON.stringify would wrap it in quotes and escape it into a log line;
 * String(e) would prefix the class name. Only a non-string detail gets encoded. */
export const errText = (e: unknown) => {
  if (e instanceof ApiError) return typeof e.detail === 'string' ? e.detail : JSON.stringify(e.detail);
  return e instanceof Error ? e.message || String(e) : String(e);
};
export const fmt2 = (v: number | null | undefined) => (v != null ? Number(v).toFixed(2) : '—');
export const fmt3 = (v: number | null | undefined) => (v != null ? Number(v).toFixed(3) : '—');

/** Compact table timestamp from the server's YYYY-MM-DDTHH:MM:SS string: time
 * only if today, MM-DD HH:MM within the year, full date otherwise. The full
 * string stays available via the cell's title tooltip. */
export function fmtDt(iso: string): string {
  const [d, t] = iso.split('T');
  if (!d || !t) return iso;
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const hm = t.slice(0, 5);
  if (d === today) return hm;
  return d.startsWith(`${now.getFullYear()}-`) ? `${d.slice(5)} ${hm}` : `${d} ${hm}`;
}

/** 시작 · 종료 시각이 달린 실행. `first_*` 는 이 실행이 처음 돌았을 때의 구간으로,
 * 재실행이 덮지 않는다 — 마이그레이션 전 DB 와 옛 행에서는 없다. */
type Timed =
  | {
      started_dt: string | null;
      ended_dt: string | null;
      first_started_dt?: string | null;
      first_ended_dt?: string | null;
    }
  | null
  | undefined;

const tsAt = (v: string | null | undefined) => (v ? Date.parse(v.replace(' ', 'T')) : NaN);

/** 실행이 시작해서 끝나기까지(ms). 끝나지 않았거나 시각이 없으면 null.
 * A/B 는 두 실행이 함께 돌므로 먼저 시작한 쪽부터 나중에 끝난 쪽까지 — 두 실행의
 * 합이 아니라 기다린 시간이다. */
export function runSpanMs(...runs: Timed[]): number | null {
  return spanOf(runs, (r) => r?.started_dt, (r) => r?.ended_dt);
}

/** 이 실행이 **처음** 돌았을 때의 소요(ms). 재실행한 적이 없거나 컬럼이 없는 DB 면 null. */
export function runFirstSpanMs(...runs: Timed[]): number | null {
  return spanOf(runs, (r) => r?.first_started_dt, (r) => r?.first_ended_dt);
}

function spanOf(
  runs: Timed[],
  start: (r: Timed) => string | null | undefined,
  end: (r: Timed) => string | null | undefined,
): number | null {
  if (!runs.length) return null;
  const starts = runs.map((r) => tsAt(start(r)));
  const ends = runs.map((r) => tsAt(end(r)));
  if ([...starts, ...ends].some(Number.isNaN)) return null;
  const ms = Math.max(...ends) - Math.min(...starts);
  return ms >= 0 ? ms : null;
}

/**
 * 이 결과 줄이 제자리 재실행으로 다시 쓰인 것인가.
 *
 * 재실행은 그 케이스의 옛 줄을 지우고 새로 쓴다. 그래서 실행이 처음 끝난 시각보다
 * 늦게 쓰인 줄이 곧 '이번에 다시 돌린 것' 이다 — 어느 케이스를 다시 돌렸는지 따로
 * 저장하지 않아도, 나중에 기록을 열어 봐도 그대로 읽힌다.
 */
export function isRerunRow(row: { created_dt?: string | null }, run: Timed): boolean {
  const first = tsAt(run?.first_ended_dt);
  const made = tsAt(row?.created_dt);
  if (Number.isNaN(first) || Number.isNaN(made)) return false;
  // 1초 여유: 최초 실행의 마지막 줄과 종료 시각은 사실상 같은 순간이다.
  return made - first > 1000;
}

/**
 * 이 실행이 재실행을 거쳤나 — 최초 시작이 마지막 시작과 다르면.
 *
 * 두 값이 같으면 처음 돌고 그대로인 실행이라, 화면에 '최초' 와 '재실행' 을 나눠
 * 적을 이유가 없다(같은 사실을 두 줄로 적게 된다).
 */
export function wasRerun(...runs: Timed[]): boolean {
  return runs.some((r) => {
    const first = tsAt(r?.first_started_dt);
    const last = tsAt(r?.started_dt);
    return !Number.isNaN(first) && !Number.isNaN(last) && last - first > 1000;
  });
}

/** 이 실행을 처음 돌린 시각 — 화면에는 시간만 적고, 그게 언제였는지는 툴팁이 맡는다. */
function firstStartedText(runs: Timed[]): string | null {
  const at = runs.map((r) => r?.first_started_dt).filter(Boolean) as string[];
  if (!at.length) return null;
  return fmtDt(at.sort()[0]);
}

/** 실행 전체 소요시간 표기 — 케이스 한 건(`fmtElapsed`)과 같은 단위로, 초 · 소수점
 * 둘째 자리. 분으로 올려 적으면 케이스 시간(초)과 단위가 달라 둘을 나란히 읽을 수
 * 없다. */
export function fmtDuration(ms: number): string {
  return `${(ms / 1000).toFixed(2)}초`;
}

/**
 * 결과 카드 머리줄의 소요시간. 케이스마다의 시간은 각 줄에 있고, 이것은 실행
 * 한 번을 통째로 기다린 시간이다.
 *
 * 위가 이 실행에 걸린 시간이고, 재실행을 거쳤으면 그 아래 한 줄이 더 선다. 위 줄에
 * 이름을 붙이지 않는 까닭은 그것이 기본값이기 때문이다 — 라벨이 필요한 쪽은 나중에
 * 덧붙은 '재실행' 이고, 둘에 다 이름을 달면 어느 쪽이 그 실행의 시간인지가 흐려진다.
 *
 * 분 표기는 그 줄의 괄호 안에 붙인다. 제 줄을 주면 위아래의 '다른 시간' 들 사이에
 * 끼어 세 번째 사실처럼 보이는데, 실은 바로 옆 숫자를 단위만 바꿔 적은 것이다.
 */
export function RunDurationTag({ runs, className }: { runs: Timed[]; className?: string }) {
  const ms = runSpanMs(...runs);
  if (ms === null) return null;
  const rerun = wasRerun(...runs);
  const firstMs = rerun ? runFirstSpanMs(...runs) : null;
  // 위 줄은 그 실행에 걸린 시간 — 재실행을 거쳤으면 처음 돌렸을 때의 것이고,
  // 아닌 실행에서는 방금 돌린 그것이다. 둘 다 '이 실행에 걸린 시간' 이라 자리가 같다.
  const headMs = firstMs ?? ms;
  const sides = pairSides(runs);
  return (
    <span
      className={cn('inline-flex flex-col items-end whitespace-nowrap leading-tight text-muted', className)}
      title={
        rerun
          ? `실행 ${fmtDuration(headMs)}${firstStartedText(runs) ? ` (${firstStartedText(runs)})` : ''} · 재실행 ${fmtDuration(ms)} — 재실행은 다시 돌린 케이스만 잰 시간입니다`
          : sides
            ? 'A · B 각각 시작 → 종료 · 전체는 먼저 시작한 쪽부터 나중에 끝난 쪽까지'
            : '실행 시작 → 종료'
      }
    >
      {/* Pair: 윗줄 A · B, 아랫줄 전체 · 재실행. */}
      {sides && (
        <span className="text-[11px]">
          {sides.map((s, i) => (
            <span key={s.label} className={i > 0 ? 'ml-2.5' : undefined}>
              {s.label}{' '}
              <span className="font-mono text-[12.5px] font-semibold tabular-nums text-ink">
                {s.ms == null ? '—' : fmtDuration(s.ms)}
              </span>
            </span>
          ))}
        </span>
      )}
      <span>
        {sides && <span className="mr-1 text-[11px]">전체</span>}
        <span className="font-mono font-semibold tabular-nums text-ink">{fmtDuration(headMs)}</span>
        <Paren ms={headMs} />
        {sides && rerun && (
          <span className="ml-2.5 text-[11px]">
            재실행 <span className="font-mono tabular-nums">{fmtDuration(ms)}</span>
            <Paren ms={ms} />
          </span>
        )}
      </span>
      {!sides && rerun && (
        <span className="text-[11px]">
          재실행 <span className="font-mono tabular-nums">{fmtDuration(ms)}</span>
          <Paren ms={ms} />
        </span>
      )}
    </span>
  );
}

/** Pair 실행의 A · B 각자 걸린 시간. 단일 실행이면 null — 전체와 같은 수를 두 번
 * 적게 된다. 각 쪽도 전체와 같은 규칙: 재실행을 거쳤으면 처음 돌렸을 때의 시간. */
function pairSides(runs: Timed[]): { label: string; ms: number | null }[] | null {
  if (runs.length !== 2) return null;
  return runs.map((r, i) => ({
    label: i === 0 ? 'A' : 'B',
    ms: (wasRerun(r) ? runFirstSpanMs(r) : null) ?? runSpanMs(r),
  }));
}

/**
 * 결과 머리줄의 재실행 요약 — 이번에 무엇을 다시 돌렸는지.
 *
 * 케이스 줄마다 표식이 붙어 있어도, 스물네 줄 가운데 세 줄이면 훑다가 놓친다.
 * 머리줄에서 먼저 '세 건을 다시 돌렸다' 고 말해 두면 아래에서 그 셋을 찾게 된다.
 */
export function RerunSummary({ detail, className }: { detail: RagasRunDetail; className?: string }) {
  const n = detail.results.filter((r) => isRerunRow(r, detail)).length;
  if (!n) return null;
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm border border-accent-line bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent',
        className,
      )}
      title="가장 최근 재실행에서 다시 돌린 케이스 — 아래 목록에 재실행 표식이 붙어 있습니다"
    >
      재실행 <span className="font-mono font-semibold tabular-nums">{n}</span>건
    </span>
  );
}

/** 이번 재실행으로 다시 돌아온 줄에 붙는 표식. 남겨 둔 줄과 섞여 있으니, 어느
 * 것이 방금 다시 돈 것인지는 줄 위에 적혀 있어야 한다. */
export function RerunMark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center whitespace-nowrap rounded-sm border border-accent-line bg-accent-soft px-1.5 py-px text-[10px] font-semibold text-accent',
        className,
      )}
      title="이번 재실행으로 다시 돌린 케이스"
    >
      재실행
    </span>
  );
}

/** 다시 도는 중인 줄 — 옛 결과는 자리를 지키고, 이 표식만 그 위에 얹힌다. */
export function RerunningMark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-sm border border-line bg-surface-2 px-1.5 py-px text-[10px] font-semibold text-muted',
        className,
      )}
    >
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
      다시 도는 중
    </span>
  );
}

/** 60초를 넘을 때만 붙는 분 환산 — 바로 앞 숫자를 다시 적은 것이라 괄호 안에 둔다. */
function Paren({ ms }: { ms: number }) {
  const min = fmtMinutes(ms);
  if (!min) return null;
  return <span className="ml-1 text-[10.5px] text-muted-soft">({min})</span>;
}

/** 초 아래에 붙이는 분 · 시간 표기 — 60초가 넘어 분으로 가늠할 필요가 있을 때만.
 * 가늠용이라 초는 정수로 적는다(정확한 값은 바로 위 줄이 말한다). */
export function fmtMinutes(ms: number): string | null {
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return null;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h > 0 ? `${h}시간 ${m}분 ${s}초` : `${m}분 ${s}초`;
}

/**
 * 목록 칸의 소요시간. 위는 그 실행에 걸린 시간, 아래는 재실행을 거쳤으면 그 시간.
 *
 * 머리줄 표기(RunDurationTag)와 같은 순서·같은 규칙이다 — 같은 값을 두 화면에서
 * 다른 순서로 적으면, 목록에서 본 수와 상세에서 본 수가 다른 줄에 서서 같은 것인지
 * 의심하게 된다. 재실행이 없는 실행에서는 아래 줄이 분 환산 자리로 돌아간다.
 */
export function RunDurationStack({ runs }: { runs: Timed[] }) {
  const ms = runSpanMs(...runs);
  if (ms === null) return <span className="text-muted">—</span>;
  const rerun = wasRerun(...runs);
  const firstMs = rerun ? runFirstSpanMs(...runs) : null;
  const headMs = firstMs ?? ms;
  const min = fmtMinutes(headMs);
  const firstAt = firstStartedText(runs);
  const sides = pairSides(runs);
  return (
    <span
      className="flex flex-col leading-tight"
      title={
        rerun
          ? [
              `실행 ${fmtDuration(headMs)}${firstAt ? ` (${firstAt})` : ''}`,
              `재실행 ${fmtDuration(ms)} — 다시 돌린 케이스만 잰 시간`,
            ].join('\n')
          : undefined
      }
    >
      {sides && (
        <span>
          {sides.map((sd, i) => (
            <span key={sd.label} className={i > 0 ? 'ml-2' : undefined}>
              <span className="text-[10.5px] text-muted-soft">{sd.label}</span>{' '}
              <span className="font-semibold text-ink">{sd.ms == null ? '—' : fmtDuration(sd.ms)}</span>
            </span>
          ))}
        </span>
      )}
      <span>
        {sides && <span className="mr-1 text-[10.5px] text-muted-soft">전체</span>}
        <span className={sides ? 'font-semibold text-ink' : undefined}>{fmtDuration(headMs)}</span>
        {sides && rerun && <span className="ml-2 text-[10.5px] text-muted-soft">재실행 {fmtDuration(ms)}</span>}
      </span>
      {sides ? (
        !rerun && min && <span className="text-[10.5px] text-muted-soft">{min}</span>
      ) : rerun ? (
        <span className="text-[10.5px] text-muted-soft">재실행 {fmtDuration(ms)}</span>
      ) : (
        min && <span className="text-[10.5px] text-muted-soft">{min}</span>
      )}
    </span>
  );
}

type Scored = { [K in RagasMetric]?: number | null };

/**
 * Mean of the available RAGAS metric scores — 정답 일치 is deliberately excluded.
 * It is a 0/1 verdict, not a graded score: averaging it in makes O + faithfulness
 * 0.6 read as 0.800, which is neither the match result nor the RAGAS quality.
 * The two are shown side by side instead (`OxBadge` + this mean).
 * Accepts anything carrying the metric fields — run details, summaries, or one case.
 */
export function ragasMean(d: Scored | undefined): number | null {
  if (!d) return null;
  const vs = RAGAS_METRICS.map((m) => d[m]).filter((v): v is number => v != null);
  return vs.length ? vs.reduce((s, v) => s + Number(v), 0) / vs.length : null;
}

export const runMean = ragasMean;
export const caseMean = ragasMean;

/** Metrics that actually carry a score — the only ones worth rendering. */
export function scoredMetrics(d: Scored): RagasMetric[] {
  return ALL_METRICS.filter((m) => d[m] != null);
}

/** Insert or replace a streamed result row, keeping case order (by result id). */
export function upsertResult(cur: RagasResultRow[], row: RagasResultRow): RagasResultRow[] {
  // 케이스로도 찾는다. 제자리 재실행은 옛 줄을 지우고 새로 쓰므로 결과 id 가
  // 달라진다 — id 로만 맞추면 같은 케이스가 옛 답과 새 답 두 줄로 남는다.
  const i = cur.findIndex(
    (x) =>
      x.ragas_result_id === row.ragas_result_id ||
      (row.case_id != null && x.case_id === row.case_id),
  );
  if (i === -1) return [...cur, row].sort((a, b) => a.ragas_result_id - b.ragas_result_id);
  const next = cur.slice();
  next[i] = row;
  return next;
}

// ---- hooks -----------------------------------------------------------------

/**
 * 데이터셋 목록 — 앱 전체가 한 벌을 본다.
 *
 * 훅마다 자기 복사본을 들고 있으면, 데이터셋 탭에서 이름을 고쳐도 실행 화면은 옛
 * 이름을 계속 보여 준다. 실행 패널은 탭을 떠나도 마운트된 채로 숨겨지기만 하므로
 * (스트리밍이 끊기면 서버가 취소로 읽는다) 다시 들어와도 새로 읽지 않는다 —
 * 그래서 등록 API 와 같이 모듈 캐시 + 구독으로 두고, 누가 고치면 그 자리에서
 * 모두에게 전해진다.
 */
let flowDatasetCache: Dataset[] | null = null;
const flowDatasetSubs = new Set<(next: Dataset[]) => void>();

function publishFlowDatasets(next: Dataset[]): void {
  flowDatasetCache = next;
  for (const fn of flowDatasetSubs) fn(next);
  // 데이터셋이 움직였으면 그 안의 폴더 목록도 늙었다 — 이름·건수가 같이 바뀐다.
  bumpDatasetEpoch();
}

export function useFlowDatasets() {
  const [datasets, setDatasets] = useState<Dataset[]>(flowDatasetCache ?? []);
  const reload = useCallback(() => {
    api
      .get<Dataset[]>('/flow/datasets')
      .then(publishFlowDatasets)
      .catch(() => publishFlowDatasets([]));
  }, []);
  useEffect(() => {
    flowDatasetSubs.add(setDatasets);
    // 캐시가 있으면 그것으로 시작한다 — 목록이 빈 채 한 번 깜빡이지 않게.
    if (flowDatasetCache === null) reload();
    else setDatasets(flowDatasetCache);
    return () => {
      flowDatasetSubs.delete(setDatasets);
    };
  }, [reload]);
  return { datasets, reload };
}

/**
 * '데이터셋 쪽이 바뀌었다' 는 신호. 폴더 목록처럼 데이터셋에 딸린 것들이 이 수를
 * 보고 다시 읽는다 — 목록을 또 하나 캐시하는 대신, 다시 읽을 때를 알리기만 한다.
 */
let datasetEpoch = 0;
const datasetEpochSubs = new Set<(n: number) => void>();

export function bumpDatasetEpoch(): void {
  datasetEpoch += 1;
  for (const fn of datasetEpochSubs) fn(datasetEpoch);
}

function useDatasetEpoch(): number {
  const [n, setN] = useState(datasetEpoch);
  useEffect(() => {
    datasetEpochSubs.add(setN);
    setN(datasetEpoch);
    return () => {
      datasetEpochSubs.delete(setN);
    };
  }, []);
  return n;
}

export function usePromptNodes() {
  const [nodes, setNodes] = useState<FlowNode[]>([]);
  useEffect(() => {
    api
      .get<FlowCurrent>('/flow/current')
      .then((f) => setNodes(f.nodes))
      .catch(() => setNodes([]));
  }, []);
  return nodes;
}

// ---- small shared controls -------------------------------------------------

/** '채점' master switch, shared by every run mode. 라벨은 바로 앞 InlineField 가
 * 이미 달고 있어서 스위치는 상태만 보인다. */
export function ScoreToggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      aria-label="채점"
      className="group inline-flex items-center whitespace-nowrap"
    >
      <span
        aria-hidden
        className={cn(
          'relative h-4 w-7 shrink-0 rounded-full border transition-colors',
          on ? 'border-primary bg-primary' : 'border-line-strong bg-surface-3 group-hover:bg-line',
        )}
      >
        <span
          className={cn(
            'absolute left-0.5 top-0.5 h-3 w-3 rounded-full bg-white shadow-[0_1px_2px_rgba(17,24,39,0.35)] transition-transform',
            on && 'translate-x-3',
          )}
        />
      </span>
    </button>
  );
}

/**
 * 하나의 지표 선택. 버튼이 아니라 체크박스인 이유는 이게 '누르는 동작'이 아니라
 * '고르는 목록'이기 때문이다 — 눌린 버튼과 안 눌린 버튼을 색으로 구별하는 대신,
 * 체크 표시가 무엇이 켜져 있는지 한눈에 답한다.
 */
function Check({
  label, checked, indeterminate, onChange, strong,
}: {
  label: string;
  checked: boolean;
  /** RAGAS 묶음이 일부만 선택된 상태. */
  indeterminate?: boolean;
  onChange: () => void;
  strong?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  // indeterminate 는 속성이 아니라 프로퍼티라 JSX 로는 설정할 수 없다.
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!indeterminate;
  }, [indeterminate]);
  return (
    <label
      className="inline-flex cursor-pointer select-none items-center gap-1.5 whitespace-nowrap"
    >
      <input
        ref={ref}
        type="checkbox"
        checked={checked}
        onChange={onChange}
        className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-accent"
      />
      <span
        className={cn(
          'transition-colors',
          strong ? 'text-xs font-semibold' : 'text-[11px] font-medium',
          checked || indeterminate ? 'text-ink' : 'text-muted',
        )}
      >
        {label}
      </span>
    </label>
  );
}

/**
 * Evaluation-option picker: two groups — 정답 일치 (no LLM) and RAGAS. Turning
 * RAGAS on selects all five metrics and reveals them for individual picking;
 * turning it off (or deselecting all five) hides them again.
 *
 * 채점 스위치 바로 옆, 실행 조건 줄에 그대로 선다 — 켠 다음 무엇을 잴지가 이어지는
 * 한 문장이라 떨어뜨려 놓으면 스위치만 켜고 지나치게 된다. RAGAS 상자는 다섯 중
 * 일부만 켜져 있으면 indeterminate 라, 요약과 실제 선택이 어긋나 보이지 않는다.
 */
export function EvalOptions({ metrics, setMetrics }: { metrics: string[]; setMetrics: (f: (cur: string[]) => string[]) => void }) {
  const exactOn = metrics.includes(EXACT_MATCH);
  const chosen = RAGAS_METRICS.filter((m) => metrics.includes(m));
  const allRagas = chosen.length === RAGAS_METRICS.length;
  const ragasOn = chosen.length > 0;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3.5 gap-y-2">
      <Check
        strong
        label={METRIC_LABELS[EXACT_MATCH]}
        checked={exactOn}
        onChange={() => setMetrics((cur) => (exactOn ? cur.filter((x) => x !== EXACT_MATCH) : [...cur, EXACT_MATCH]))}
      />
      <InlineDivider />
      <Check
        strong
        label="RAGAS"
        checked={allRagas}
        indeterminate={ragasOn && !allRagas}
        onChange={() =>
          setMetrics((cur) =>
            ragasOn
              ? cur.filter((x) => !RAGAS_METRICS.includes(x as (typeof RAGAS_METRICS)[number]))
              : [...cur, ...RAGAS_METRICS],
          )
        }
      />
      {ragasOn && (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-2 border-l border-line pl-3">
          {RAGAS_METRICS.map((m) => (
            <Check
              key={m}
              label={METRIC_LABELS[m]}
              checked={metrics.includes(m)}
              onChange={() => setMetrics((cur) => (cur.includes(m) ? cur.filter((x) => x !== m) : [...cur, m]))}
            />
          ))}
        </span>
      )}
    </div>
  );
}

/** A/B 사이드 이름: 버전을 고른 실행이면 그 버전, 아니면 바꾼 것이 없다는 뜻이라
 * 대상 토글과 같은 이름으로 적는다. */
export const sideLabel = (label: string) => (label ? `v${label}` : 'Default');

/**
 * 이 사이드가 상대와 무엇이 달라서 이 자리에 있는지 — 한 조각으로 적은 이름.
 *
 * 버전 비교는 버전이, 모델 비교는 모델이 다르다. 그런데 모델 비교에는 프롬프트
 * 버전이 아예 없어서, 버전만 읽던 이전 방식은 A·B 양쪽을 똑같이 'Default' 로
 * 적어 놓았다 — 두 사이드를 가르라고 있는 라벨이 둘을 구별하지 못했다.
 * 모델은 실행이 스탬프한 MODEL_CTN 에 그대로 남아 있으므로 여기서 꺼내 쓴다.
 */
/** 비교 머리줄의 A · B 이름표. 작은 배지 하나로는 두 사이드가 무엇인지가 묻혀서,
 * 사이드 글자를 앞에 세운 칸으로 크게 적는다. B 만 파랑 — 표의 B 칸과 같은 색이다. */
export function SidePair({ a, b }: { a: string; b: string }) {
  const tag = (side: 'A' | 'B', label: string) => (
    <span
      title={label}
      className={cn(
        'inline-flex h-7 min-w-0 max-w-[420px] items-center gap-1.5 rounded-[6px] border pl-1 pr-2.5 text-[13px] font-semibold',
        side === 'B' ? 'border-accent-line bg-accent-soft text-accent-deep' : 'border-line-strong bg-surface text-ink',
      )}
    >
      <span
        className={cn(
          'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] font-mono text-[11px] font-bold',
          side === 'B' ? 'bg-accent text-white' : 'bg-surface-3 text-body',
        )}
      >
        {side}
      </span>
      <span className="truncate">{label}</span>
    </span>
  );
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      {tag('A', a)}
      <span className="text-xs text-muted-soft">vs</span>
      {tag('B', b)}
    </span>
  );
}

export function compareSideLabel(run: {
  version_no?: string | null;
  model_snapshot?: string | null;
}): string {
  // 키(티어)는 모델명 옆에 늘 따라붙는다 — 같은 모델을 키만 바꿔 견준 A/B 는
  // 모델명만으로는 두 사이드가 글자 하나까지 같아, 이 라벨이 둘을 가르지 못한다.
  const key = tierText(run.model_snapshot ?? null);
  const withKey = (base: string) => (key ? `${base} · key ${key}` : base);

  const v = (run.version_no ?? '').trim();
  if (v) return withKey(`v${v}`);
  const models = parseModelSnapshot(run.model_snapshot);
  if (models) {
    // 여러 role 을 고정했어도 이름은 하나여야 한다 — 나머지는 아래 ModelStamp 가
    // 전부 적는다. 실제로 모델이 박힌 첫 role 이 그 사이드를 대표한다.
    const pinned = Object.values(models).find((e) => (e.model ?? '').trim() !== '');
    if (pinned?.model) return withKey(pinned.model.trim());
  }
  return withKey('Default');
}

/** 이 실행이 무엇을 바꿔서 돌았는지 — 실행 폼의 대상 토글이 쓰는 이름 그대로.
 * 프롬프트 버전을 올린 실행은 노드·버전으로 따로 적히므로 여기서 가르는 것은
 * 나머지 둘이다: 모델을 고정했으면 Model, 아무것도 바꾸지 않았으면 Default. */
export function runTargetLabel(r: { model_snapshot: string | null }): 'Model' | 'Default' {
  return r.model_snapshot ? 'Model' : 'Default';
}

/** 같은 이름에 무엇을 바꿨는지까지 붙인, 목록에 적히는 제목. 대상이 Model 인
 * 실행들은 이름만으로는 서로 구별되지 않는데, 그 실행에서 유일하게 다른 값이
 * 모델명이라 그것이 곧 제목의 나머지 절반이 된다. 역할이 여럿이면 첫 모델과
 * 나머지 개수까지만 — 전체 조합은 아래 서브라인이 이미 적고 있다.
 *
 * 모델명이 같고 키(티어)만 다른 실행도 있으므로, 티어가 걸려 있으면 그것까지
 * 적는다 — 그래야 미리보기 머리글에서 두 실행이 구별된다. */
export function runTargetTitle(r: { model_snapshot: string | null }): string {
  const base = runTargetLabel(r);
  if (base !== 'Model') return base;
  const parsed = parseModelSnapshot(r.model_snapshot);
  const names = Array.from(
    new Set(Object.values(parsed ?? {}).map((e) => e.model).filter((m): m is string => !!m)),
  );
  const tier = tierText(r.model_snapshot);
  if (!names.length) return tier ? `${base} · key ${tier}` : base;
  return `Model · ${names[0]}${names.length > 1 ? ` 외 ${names.length - 1}` : ''}${
    tier ? ` · key ${tier}` : ''
  }`;
}

// ---- run title -------------------------------------------------------------

/** 제목이 읽는 실행 한 건. 목록(RagasRunSummary)에 다 들어 있는 값들이고, 여기
 * 없는 값은 제목에 못 쓴다 — 예를 들어 RAGAS 채점 LLM 은 config.yml 전역값이라
 * 실행마다 다르지 않고 PTX_RUN_MAS.JUDGE_MODEL_NM 에 적히지도 않는다. */
export interface RunTitleFields {
  node_nm: string | null;
  version_no: string | null;
  dataset_nm: string | null;
  case_type: string | null;
  case_count: number | null;
  first_question: string | null;
  is_manual: boolean;
  model_snapshot: string | null;
  endpoint_nm: string | null;
  endpoint_url: string | null;
  metrics: string | null;
}

/** 이 실행이 부른 API 를 한 조각으로. 등록 목록에서 골랐으면 그 이름이고, 직접
 * URL 로 불렀으면 host 만 — 목록 한 칸에 전체 URL 을 늘어놓을 수는 없고, 어디로
 * 갔는지를 가르는 건 host 다. 전체 주소는 셀 툴팁이 들고 있다. */
function endpointText(r: RunTitleFields): string | null {
  if (r.endpoint_nm) return r.endpoint_nm;
  if (!r.endpoint_url) return null;
  try {
    return new URL(r.endpoint_url).host;
  } catch {
    // 스킴 없이 저장된 값 — 등록 시 막고 있지만, 그때는 적힌 그대로 보여준다.
    return r.endpoint_url;
  }
}

/** 폴더를 고르지 않은 실행은 TYPE_CD 가 비어 있다 — 데이터셋 전체를 돌렸다는
 * 말이라, 폴더 칸에 '전체'가 선다. 나머지는 폴더 이름 그대로(folderLabel). */
function runFolder(caseType: string | null): string {
  return caseType ? folderLabel(caseType) : '전체';
}

/** 이 실행에서 고정한 모델들. 역할이 여럿이면 첫 모델과 나머지 개수까지만 —
 * 전체 조합은 서브라인이 이미 적고 있다. */
function pinnedModels(snapshot: string | null): string[] {
  const parsed = parseModelSnapshot(snapshot);
  return Array.from(
    new Set(Object.values(parsed ?? {}).map((e) => e.model).filter((m): m is string => !!m)),
  );
}

function modelText(snapshot: string | null): string | null {
  const names = pinnedModels(snapshot);
  if (!names.length) return null;
  return `${names[0]}${names.length > 1 ? ` 외 ${names.length - 1}` : ''}`;
}

/** 이 실행이 쓴 키의 이름 — `hcp-pro-tier` 처럼 이름이 곧 티어다.
 *
 * 모델명 옆에 따로 적는다. 같은 모델을 티어만 바꿔 돌린 두 실행은 대상 줄이
 * 글자 하나까지 같아져서, 점수가 갈려도 기록만 보고는 무엇이 달랐는지 알 수
 * 없었다. 키 *값* 은 어디에도 안 남고 이름만 남는다 (MODEL_CTN.api_key_ref). */
function tierText(snapshot: string | null): string | null {
  const parsed = parseModelSnapshot(snapshot);
  const names = Array.from(
    new Set(
      Object.values(parsed ?? {})
        .map((e) => e.api_key_ref)
        .filter((v): v is string => !!v),
    ),
  );
  if (!names.length) return null;
  return `${names[0]}${names.length > 1 ? ` 외 ${names.length - 1}` : ''}`;
}

/** 서브라인에 적을 역할별 모델 조합. 역할이 하나뿐이고 그 role 에 모델 이름 말고는
 * 적을 것이 없으면 아무것도 적지 않는다 — 대상 줄의 모델 이름이 이미 그 전부라서,
 * 안 그러면 `… · gpt-4o` 바로 아래에 `LLM=gpt-4o` 가 한 번 더 선다.
 *
 * 거꾸로 서버·키(티어)·temperature 중 하나라도 걸려 있으면 이 줄이 서야 한다:
 * 대상 줄은 모델 이름만 적으므로, 그것들은 이 줄이 아니면 목록에 안 남는다. */
export function runModelDetail(snapshot: string | null): string | null {
  const parsed = parseModelSnapshot(snapshot);
  if (!parsed) return null;
  const entries = Object.values(parsed);
  const [one] = entries;
  if (entries.length === 1 && one.temperature === undefined && !one.server && !one.api_key_ref) {
    return null;
  }
  return formatModelSnapshot(snapshot);
}

const QUESTION_MAX = 22;

/** 채점하지 않은 실행의 점수 칸. '—'(점수가 안 나옴)와 다른 말이라 따로 적는다 —
 * 실행 폼의 '채점' 스위치를 끄고 돌렸다는 뜻이다. */
export const UNSCORED_LABEL = '채점 없음';

/** 프롬프트도 모델도 건드리지 않고 그 API 를 그대로 부른 실행. 대상 칸 아랫줄이
 * 이 말로 채워진다 — 실행 폼의 대상 토글에 있는 이름과 같은 말이다. */
export const DEFAULT_LABEL = 'default';

/** 데이터셋 없이 질문 하나로 부른 실행. 데이터 칸에서 데이터셋 이름이 설 자리에
 * 대신 선다 — 그 실행의 데이터셋은 화면에 없는 sink 라 이름을 적을 수 없다. */
export const DIRECT_LABEL = '직접 입력';

/**
 * 실행 한 건을 목록에 적는 조각들 — 기록 표의 `#` · `대상` · `데이터` 칸이다.
 *
 *   #       대상                         데이터
 *   44      운영 Agent                   고객상담셋/전체 24건
 *           default
 *   41      운영 Agent                   고객상담셋/요약  5건
 *           고객상담 라우팅 v3
 *   40      운영 Agent                   고객상담셋/요약  5건
 *           고객상담 라우팅 v3 · model: gpt-4o
 *   42/43   운영 Agent vs 스테이징 Agent   고객상담셋/요약  5건
 *           default
 *   35/36   운영 Agent                   고객상담셋/전체 24건
 *           model: gpt-4o-mini vs gpt-4o
 *
 * 제목 자리는 **어디로 보냈나** 하나가 쓴다. 모든 실행이 어떤 API 를 부르고,
 * 그게 이 표에서 가장 굵은 사실이다. 그 아래 작은 글씨는 **무엇을 바꿔서
 * 보냈나** — 프롬프트 버전, `model:` 을 단 고정 모델, A/B 라면 갈린 축.
 *
 * - **api**: 등록 목록에서 고른 API 의 이름, 직접 URL 이면 host. 엔드포인트를
 *   기록하기 전에 돌았던 실행은 남은 값이 없어 `—` 다.
 * - **change**: 이 실행이 기본과 달랐던 점. 바꾼 게 없으면 `default`.
 * - **scope / count**: 무엇으로 쟀나. 데이터셋·폴더와 건수, 직접 실행이면 물어본
 *   문장. 건수를 따로 두는 건 칸이 좁을 때 그것부터 잘리면 안 되기 때문이다.
 * - **unscored**: 채점하지 않은 실행(METRIC_CTN='[]'). 열을 따로 두지 않는다 —
 *   점수 칸이 빈 이유를 대는 값이라 그 칸에서 '채점 없음'으로 선다.
 *
 * `b` 가 있으면 A/B 한 쌍이다 — 두 사이드에서 갈린 값만 `vs` 로 잇고, 같은 값은
 * 한 번만 적는다. 그 차이가 곧 그 실행에서 시험한 것이라서다.
 */
export function runTitleParts(
  r: RunTitleFields,
  b?: RunTitleFields | null,
): {
  api: string;
  /** 제목에 마우스를 올렸을 때 나올 전체 주소. 목록에는 이름(또는 host)만 선다. */
  apiHint: string | null;
  change: string;
  /** change 줄의 툴팁 — 역할이 여럿이면 조합 전체가 여기 들어간다. */
  changeHint: string | null;
  scope: string | null;
  count: string | null;
  unscored: boolean;
} {
  // ---- 제목: 어디로 보냈나
  const ea = endpointText(r);
  const eb = b ? endpointText(b) : null;
  let api: string;
  let apiHint: string | null;
  if (b && ea && eb && ea !== eb) {
    // 양쪽이 다른 API 를 부른 A/B — 그 대비가 곧 이 실행이다.
    api = `${ea} vs ${eb}`;
    apiHint = [r.endpoint_url, b.endpoint_url].filter(Boolean).join(' vs ') || null;
  } else {
    api = ea ?? '—';
    apiHint = r.endpoint_url;
  }

  // ---- 그 아래: 무엇을 바꿔서 보냈나
  //
  // 모델은 `model:` 을 앞에 달아 둔다. 모델명만 적어 두면 그게 모델인지 버전인지
  // 노드 이름인지가 그 줄만 봐서는 안 갈린다. A/B 는 갈린 쪽만 vs 로 잇고, 양쪽이
  // 공유하는 앞부분(노드 이름, `model:`)은 한 번만 적는다 — 버전 A/B 가 이미
  // `고객상담 라우팅 v2 vs v3` 로 그렇게 적고 있다.
  const ma = modelText(r.model_snapshot);
  const mb = b ? modelText(b.model_snapshot) : null;
  const modelPair = b && ma !== mb ? `model: ${ma ?? '기본값'} vs ${mb ?? '기본값'}` : null;
  const bits: string[] = [];
  if (r.node_nm) {
    const va = `v${r.version_no ?? '—'}`;
    const vb = b ? `v${b.version_no ?? '—'}` : null;
    // 버전이 갈린 A/B 는 vs 가 버전에 붙고, 버전을 양쪽 똑같이 두고 모델만
    // 바꾼 A/B 는 vs 가 모델로 내려간다.
    bits.push(`${r.node_nm} ${vb && vb !== va ? `${va} vs ${vb}` : va}`);
  }
  if (modelPair) bits.push(modelPair);
  else if (!b && ma) bits.push(`model: ${ma}`);
  // 키(티어)는 모델 뒤에 한 조각 더. 양쪽이 같은 티어인 A/B 는 한 번만 적는다 —
  // 모델·버전과 같은 규칙이다.
  const ta = tierText(r.model_snapshot);
  const tb = b ? tierText(b.model_snapshot) : null;
  if (b && ta !== tb) bits.push(`key ${ta ?? '기본값'} vs ${tb ?? '기본값'}`);
  else if (ta) bits.push(`key ${ta}`);
  // 바꾼 게 하나도 없으면 빈 줄로 두지 않고 그렇다고 적는다 — 실행 폼의 대상
  // 토글에 있는 이름 그대로라, 무엇을 골라 돌린 실행인지가 기록에서도 같은 말로
  // 읽힌다.
  const change = bits.length ? bits.join(' · ') : DEFAULT_LABEL;
  const changeHint = b
    ? formatModelPair(r.model_snapshot, b.model_snapshot)
    : formatModelSnapshot(r.model_snapshot);

  // ---- 모수
  let scope: string | null;
  let count: string | null = null;
  if (r.is_manual) {
    // 데이터셋 실행의 `데이터셋/폴더` 와 같은 꼴로 적는다 — 앞은 어느 묶음에서
    // 왔나, 뒤는 그 안의 어디냐. 직접 실행에서 그 '어디'에 해당하는 건 물어본
    // 문장이다. 같은 자리에 같은 모양으로 서야 두 종류의 실행이 한 열에서 읽힌다.
    const q = r.first_question?.trim();
    const asked = q ? `"${q.length > QUESTION_MAX ? `${q.slice(0, QUESTION_MAX)}…` : q}"` : null;
    scope = asked ? `${DIRECT_LABEL}/${asked}` : DIRECT_LABEL;
  } else {
    // 데이터셋과 폴더는 슬래시로 붙인다. 띄어쓰기만으로 두면 '고객상담셋 요약'이
    // 한 낱말처럼 읽혀서, 조각을 가르는 가운뎃점과 급이 헷갈린다.
    scope = `${r.dataset_nm ?? '—'}/${runFolder(r.case_type)}`;
    // 건수는 따로 돌려준다. 한 문자열로 붙여 두면 칸이 좁을 때 오른쪽 끝인
    // 건수부터 잘려 나가는데, 모수가 5건인지 24건인지는 잘려선 안 되는 값이다.
    count = r.case_count != null ? `${r.case_count}건` : null;
  }

  // ---- 채점 여부
  const unscored = (() => {
    if (!r.metrics) return false;
    try {
      const m: unknown = JSON.parse(r.metrics);
      return Array.isArray(m) && m.length === 0;
    } catch {
      return false;
    }
  })();

  return { api, apiHint, change, changeHint, scope, count, unscored };
}

/** 한 줄로 이어붙인 것 — 검색이 쓴다. 화면에 이렇게 서는 자리는 없다. */
export function runTitle(r: RunTitleFields, b?: RunTitleFields | null): string {
  const { api, change, scope, count, unscored } = runTitleParts(r, b);
  return [api, change, scope, count, unscored ? UNSCORED_LABEL : null].filter(Boolean).join(' · ');
}

// ---- run progress ----------------------------------------------------------

/** How far a live run has got, counted from the rows themselves. Answers land in
 * phase 1 and RAGAS scores in phase 2, so they advance one after the other. */
export function runProgress(rows: RagasResultRow[], total: number, metrics?: RagasMetric[] | null) {
  const answered = rows.filter((r) => r.answer != null || r.error_msg != null).length;
  // 정답 일치 is decided during phase 1, so counting it here would show scoring
  // as finished before the judge LLM has been called even once.
  const ragasDone = rows.filter((r) => RAGAS_METRICS.some((m) => r[m] != null) || (r.answer != null && r.error_msg != null)).length;
  const hasRagas = metrics ? metrics.some((m) => m !== EXACT_MATCH) : false;
  return { answered, ragasDone, hasRagas, total };
}

function Bar({ done, total, tone }: { done: number; total: number; tone: 'accent' | 'muted' }) {
  const pct = total > 0 ? Math.min(100, (done / total) * 100) : 0;
  return (
    <span className="relative block h-1 w-full overflow-hidden rounded-full bg-surface-3">
      <span
        className={cn('absolute inset-y-0 left-0 rounded-full transition-[width] duration-300', tone === 'accent' ? 'bg-accent' : 'bg-muted-soft')}
        style={{ width: `${pct}%` }}
      />
    </span>
  );
}

/**
 * Two-phase progress for a running evaluation. RAGAS scoring can take minutes
 * with no visible change — every row already shows its answer by then — so the
 * scoring phase gets its own labelled bar rather than sharing one with answers.
 */
export function RunProgress({
  rows, total, scoreOn, metrics, className,
}: {
  rows: RagasResultRow[];
  total: number;
  scoreOn: boolean;
  metrics?: RagasMetric[] | null;
  className?: string;
}) {
  const { answered, ragasDone, hasRagas } = runProgress(rows, total, metrics);
  const answering = total === 0 || answered < total;
  const scoring = !answering && scoreOn && hasRagas && ragasDone < total;
  const n = total || '…';
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <div className="flex items-center gap-2 text-xs">
        {(answering || scoring) && <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-accent" />}
        <span className={cn('font-medium', answering ? 'text-ink' : 'text-muted')}>
          답변 {answered}/{n}
        </span>
        {scoreOn && hasRagas && (
          <>
            <span className="text-muted-soft">·</span>
            <span className={cn('font-medium', scoring ? 'text-ink' : 'text-muted')}>
              RAGAS 채점 {ragasDone}/{n}
            </span>
          </>
        )}
      </div>
      <div className={cn('grid gap-1', scoreOn && hasRagas ? 'grid-cols-2' : 'grid-cols-1')}>
        <Bar done={answered} total={total} tone={answering ? 'accent' : 'muted'} />
        {scoreOn && hasRagas && <Bar done={ragasDone} total={total} tone={scoring ? 'accent' : 'muted'} />}
      </div>
    </div>
  );
}

export function DatasetSelect({
  datasets, value, onChange, variant, className,
}: { datasets: Dataset[]; value: number | null; onChange: (id: number) => void; variant?: 'field' | 'chip'; className?: string }) {
  // 폭을 좁혀 실행 조건 줄이 한 줄에 서게 한다 — 긴 이름은 잘리니 전체를 title 로.
  const picked = datasets.find((d) => d.dataset_id === value);
  return (
    <Select
      variant={variant}
      value={value ?? ''}
      onChange={(e) => onChange(Number(e.target.value))}
      className={cn('w-40', className)}
      title={picked?.dataset_nm}
    >
      <option value="" disabled>Dataset</option>
      {datasets.map((d) => (
        <option key={d.dataset_id} value={d.dataset_id}>
          {d.dataset_nm}{d.case_count != null ? ` (${d.case_count})` : ''}
        </option>
      ))}
    </Select>
  );
}

/** 데이터셋 설명 한 줄 — "이건 무엇을 시험하는 데이터인가". 이름이 말하지 못하는
 * 목적이 여기 실린다. 비어 있으면 줄을 그리지 않는다: 설명 없는 데이터셋마다 빈
 * 줄이 자리를 잡으면 목록이 성기게 벌어지고, 없다는 사실만 반복해서 보인다. */
export function DatasetPurpose({ text, className }: { text: string | null | undefined; className?: string }) {
  const t = (text ?? '').trim();
  if (!t) return null;
  return (
    <div className={cn('truncate text-[11px] leading-tight text-muted', className)} title={t}>
      {t}
    </div>
  );
}

/** 고른 데이터셋의 설명을 실행 조건 줄 아래에 붙인다. 조건 줄은 flex-wrap 이라
 * basis-full 이 자기 줄을 만든다 — 컨트롤 사이에 끼워 넣으면 셀렉트와 실행 버튼
 * 사이가 문장 하나만큼 벌어진다. */
export function DatasetPurposeLine({ datasets, datasetId }: { datasets: Dataset[]; datasetId: number | null }) {
  const text = datasets.find((d) => d.dataset_id === datasetId)?.description ?? null;
  if (!(text ?? '').trim()) return null;
  return (
    <p className="basis-full text-[11.5px] leading-tight text-muted">
      <span className="mr-1.5 text-muted-soft">목적</span>
      {text}
    </p>
  );
}

/**
 * One dataset's folders, with how many cases each holds. Fetched per selection
 * rather than carried on the dataset list: it is only ever needed for the one
 * dataset in front of you, and it has to be right at the moment a run starts.
 *
 * `reload` is what the dataset screen calls after making, renaming or removing a
 * folder — the same list drives the sidebar and the run picker.
 */
export function useDatasetCategories(datasetId: number | null) {
  const [cats, setCats] = useState<DatasetCategory[]>([]);
  const [seq, setSeq] = useState(0);
  // 데이터셋 목록이 다시 읽힐 때 같이 읽는다 — 폴더 이름을 고치거나 케이스를 옮기면
  // 이름과 건수가 함께 바뀌는데, 그때 실행 화면이 옛 폴더를 들고 있었다.
  const epoch = useDatasetEpoch();
  useEffect(() => {
    if (datasetId == null) { setCats([]); return; }
    let alive = true;
    const done = (next: DatasetCategory[]) => { if (alive) setCats(next); };
    api.get<DatasetCategory[]>(`/datasets/${datasetId}/case-types`).then(done).catch(() => done([]));
    return () => { alive = false; };
  }, [datasetId, seq, epoch]);
  const reload = useCallback(() => setSeq((n) => n + 1), []);
  return { cats, setCats, reload };
}

/** TYPE_CD's column default is what the UI calls 폴더 없음. */
export const UNFILED = 'NORMAL';
export const folderLabel = (t: string) => (t === UNFILED ? '폴더 없음' : t === PICKED_CASES ? '선택' : t);

/** Narrow a run to one folder of the chosen dataset. null = the whole dataset.
 *
 * Absent while the dataset has only one group: a picker whose choices are 전체
 * and the single group it contains is two ways to say the same run. */
export function CategorySelect({
  cats, value, onChange, className,
}: { cats: DatasetCategory[]; value: string | null; onChange: (v: string | null) => void; className?: string }) {
  if (cats.length < 2) return null;
  const total = cats.reduce((n, c) => n + c.case_count, 0);
  return (
    <Select
      variant="chip"
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value || null)}
      className={cn('w-32', className)}
      title="이 폴더의 케이스만 실행합니다"
    >
      <option value="">전체 ({total})</option>
      {cats.map((c) => (
        <option key={c.type_cd} value={c.type_cd} disabled={c.case_count === 0}>
          {folderLabel(c.type_cd)} ({c.case_count})
        </option>
      ))}
    </Select>
  );
}

export function VersionSelect({
  versions, value, onChange, placeholder, className,
}: { versions: PromptVersionSummary[]; value: number | null; onChange: (id: number) => void; placeholder: string; className?: string }) {
  return (
    <Select variant="chip" value={value ?? ''} onChange={(e) => onChange(Number(e.target.value))} className={cn('w-36', className)}>
      <option value="" disabled>{placeholder}</option>
      {versions.map((v) => (
        <option key={v.prompt_id} value={v.prompt_id}>v{v.version_no}</option>
      ))}
    </Select>
  );
}

/**
 * 프롬프트 버전을 대상으로 한 실행이 현재 사용할 수 없는 상태여서, Single ·
 * Compare 양쪽의 "프롬프트 버전" 대상을 임시로 막아둔다. 다시 열 때는 이 값만
 * true 로 되돌리면 되고, 그 아래 동작 코드는 손대지 않았다.
 */
export const PROMPT_TARGET_ENABLED = false;

export function SegToggle<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { id: T; label: string; title?: string; disabled?: boolean }[] }) {
  return (
    <div className="inline-flex rounded-md border border-line bg-surface p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          onClick={() => onChange(o.id)}
          disabled={o.disabled}
          title={o.title}
          className={cn(
            'rounded-sm px-3.5 py-1.5 text-sm font-medium transition-colors',
            value === o.id ? 'bg-primary text-primary-fg' : 'text-muted hover:text-ink',
            // Not `disabled:opacity-50` alone — the point is that it stays
            // readable as a real option that is simply out of service.
            o.disabled && 'cursor-not-allowed text-muted-soft hover:text-muted-soft',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function StatusPill({ status }: { status: string }) {
  const dot =
    status === 'done' ? 'bg-ok-vivid'
    : status === 'failed' ? 'bg-bad-vivid'
    : status === 'cancelled' ? 'bg-fail-vivid'
    : status === 'running' ? 'bg-accent animate-pulse'
    : 'bg-muted';
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-muted">
      <span className={'h-1.5 w-1.5 shrink-0 rounded-full ' + dot} />
      {status}
    </span>
  );
}

// ---- icons -----------------------------------------------------------------

export function DownloadIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M8 2.5v7m0 0L5.25 6.75M8 9.5l2.75-2.75M3 12.5h10" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function TrashIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M2.75 4.25h10.5M6.5 2.5h3M5.5 4.5l.4 8a1 1 0 0 0 1 .95h2.2a1 1 0 0 0 1-.95l.4-8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function PencilIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M11.1 2.9a1.35 1.35 0 0 1 1.9 1.9l-6.6 6.6-2.5.6.6-2.5 6.6-6.6ZM10 4l2 2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Arm-then-confirm state for a destructive action: the first click arms it, a
 * second within `ms` commits, and walking away disarms. Cheaper than a modal and
 * still hard to trigger by accident. */
export function useArmed(ms = 4000) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), ms);
    return () => clearTimeout(t);
  }, [armed, ms]);
  return [armed, setArmed] as const;
}

export function ErrBox({ msg }: { msg: string }) {
  return <div className="rounded-sm border border-bad-line bg-bad-soft px-4 py-3 text-sm text-bad">{msg}</div>;
}

/** Placeholder for an answer that hasn't arrived yet. A bare '—' in error red
 * reads as a failure; a pulsing dot reads as "still running". */
export function PendingHint({ label = '응답 대기 중…', className }: { label?: string; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs text-muted', className)}>
      <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-accent" />
      {label}
    </span>
  );
}

// Bounded, scrollable answer box.
export function AnswerBox({
  text,
  error,
  settled,
}: {
  text?: string | null;
  error?: string | null;
  /** The run is over. An absent answer is then the final answer — an empty one —
   * not something still arriving, and '대기 중' would be waiting on nothing.
   * Omitted by callers with no run behind them (a manual call in flight). */
  settled?: boolean;
}) {
  if (text == null) {
    if (error) return <p className="text-sm text-bad">{error}</p>;
    // 200 with an empty body reaches here: the endpoint answered and said
    // nothing. Worth stating plainly — it is a result, and a suspicious one.
    if (settled) return <p className="text-sm text-muted">답변이 비어 있습니다</p>;
    return <PendingHint />;
  }
  // JSON 답변은 한 줄로 흘려 쓰면 읽을 수가 없다 — 들여써서 고정폭으로. 글로 된
  // 답변은 그대로 둔다.
  const json = indentedJson(text);
  return (
    <div
      className={cn(
        'max-h-72 overflow-y-auto whitespace-pre-wrap break-words pr-1 leading-relaxed text-ink',
        json ? 'font-mono text-xs' : 'text-sm',
      )}
    >
      {json ?? text}
    </div>
  );
}

/** 객체·배열 JSON 이면 들여쓴 모양, 아니면 null. 따옴표 한 쌍뿐인 문자열 JSON 은
 * 글이지 구조가 아니라 건드리지 않는다. */
function indentedJson(text: string): string | null {
  const s = text.trim();
  if (!s.startsWith('{') && !s.startsWith('[')) return null;
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return null;
  }
}

/** 한 케이스를 펼쳤을 때 쌓이는 칸들의 공통 모양 — 회색 머리줄 + 흰 본문, 같은
 * 모서리. 어떤 칸은 상자이고 어떤 칸은 맨글자이면, 무엇이 한 덩어리인지부터
 * 헷갈린다. */
export function CasePanel({
  title, trailing, flush, children,
}: {
  title: ReactNode;
  trailing?: ReactNode;
  /** 케이스 본문의 한 상자 안에 다른 패널과 나란히 설 때 — 테두리는 바깥 상자가
   * 두르고, 여기서는 구분선만 남는다. */
  flush?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn('min-w-0 overflow-hidden bg-surface', !flush && 'rounded-md border border-line')}>
      <div className="flex items-center gap-2 border-b border-line bg-surface-2 px-3 py-2">
        {title}
        {trailing && <span className="ml-auto flex items-center gap-2">{trailing}</span>}
      </div>
      <div className="px-3 py-2.5">{children}</div>
    </div>
  );
}

/** Pretty-print JSON for display; anything that isn't JSON is shown as-is. */
function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** Collapse whitespace so a captured value fits a one-line preview. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Marks a preview as showing a captured variable rather than the answer. */
export function TraceTag({ name }: { name?: string | null }) {
  return (
    <span className="shrink-0 rounded-sm border border-line px-1 py-px font-mono text-[10px] text-muted">
      {name || 'trace'}
    </span>
  );
}

/** 접힌 케이스가 한 줄로 보여 주는 것 — 이 실행이 끝내 내놓은 최종 응답이다.
 * 펼치지 않고도 답이 무엇이었는지가 먼저 궁금하다. 중간 변수를 채점했더라도
 * 그 값은 펼친 뒤 '채점 대상' 칸이 그대로 보여 준다. */
export function AnswerPreview({ row, className }: { row: RagasResultRow; className?: string }) {
  if (row.answer == null) {
    return row.error_msg
      ? <span className={cn('truncate text-xs text-bad', className)}>{oneLine(row.error_msg)}</span>
      : <PendingHint label="대기 중" className={className} />;
  }
  return <span className={cn('truncate text-xs text-muted', className)}>{oneLine(row.answer)}</span>;
}

export function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<'' | 'done' | 'fail'>('');
  return (
    <button
      type="button"
      onClick={() => {
        void copyText(text).then((ok) => {
          setState(ok ? 'done' : 'fail');
          setTimeout(() => setState(''), ok ? 1200 : 2000);
        });
      }}
      className={cn(
        'rounded-sm border border-line px-1.5 py-0.5 text-[11px] text-muted transition-colors hover:bg-surface-2',
        state === 'fail' && 'border-bad text-bad',
      )}
    >
      {state === 'done' ? '복사됨' : state === 'fail' ? '복사 실패' : '복사'}
    </button>
  );
}

/** The intermediate variable this case was judged on — the endpoint's response
 * never carried it, so without this block there is no way to see what the O/X
 * was decided from, or to author the expected answer (copy it and edit). */
export function TraceValueBox({ row, flush }: { row: RagasResultRow; flush?: boolean }) {
  if (!row.trace_value) return null;
  return (
    <div className={cn('min-w-0 overflow-hidden bg-surface', !flush && 'rounded-md border border-line')}>
      <div className="flex items-center gap-1.5 border-b border-line bg-surface-2 px-3 py-2">
        <PaneLabel tone="left">채점 대상</PaneLabel>
        <span className="truncate rounded-sm border border-line px-1 py-px font-mono text-[10px] text-muted">
          {row.trace_var_nm || 'trace'}
        </span>
        <span className="ml-auto"><CopyButton text={row.trace_value} /></span>
      </div>
      <pre className="max-h-72 overflow-auto px-3 py-2.5 font-mono text-xs leading-relaxed text-ink">
        {prettyJson(row.trace_value)}
      </pre>
    </div>
  );
}

// Small rotating disclosure chevron shared by collapsible rows.
export function Chevron({ open, className }: { open: boolean; className?: string }) {
  return (
    <svg
      width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden
      className={cn('shrink-0 text-muted transition-transform', open && 'rotate-90', className)}
    >
      <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 'Collapse all / Expand all' strip shown above case lists with >1 case. */
/** 글자를 끌어 고른 뒤 손을 떼면 브라우저는 그 동작도 클릭으로 센다 — 그대로
 * 두면 질문을 복사하려던 드래그가 방금 펼친 케이스를 도로 접는다. 고른 글자가
 * 남아 있는 클릭은 접기/펴기로 치지 않는다. */
export function hasTextSelection(): boolean {
  if (typeof window === 'undefined') return false;
  const sel = window.getSelection();
  return !!sel && !sel.isCollapsed && sel.toString().trim().length > 0;
}

/** 케이스 블록의 머리 줄. `<button>` 이 아니라 role=button 인 div 인 까닭은
 * 브라우저가 버튼 안의 글자를 드래그로 고르지 못하게 막기 때문이다 — 여기 실린
 * 질문은 읽는 것만큼이나 복사해 가는 대상이다. 키보드 조작은 Enter/Space 로
 * 그대로 남긴다. */
export function DisclosureHeader({
  open, onToggle, children,
}: {
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-expanded={open}
      onClick={() => { if (!hasTextSelection()) onToggle(); }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(); }
      }}
      className={cn(
        'flex w-full cursor-pointer items-start gap-2 px-4 py-3 text-left transition-colors hover:bg-surface-2/60',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40',
      )}
    >
      {children}
    </div>
  );
}

/** 재테스트할 케이스를 고른 상태. 결과 카드 머리줄의 재테스트 버튼과 그 아래 케이스
 * 목록이 함께 쓰므로 둘을 품은 쪽이 갖는다. 다른 실행을 보게 되면 비운다. */
export function usePickedCases(resetKey: unknown) {
  const [picked, setPicked] = useState<Set<number>>(() => new Set());
  useEffect(() => {
    setPicked(new Set());
  }, [resetKey]);
  const toggle = useCallback((id: number, on: boolean) => {
    setPicked((cur) => {
      const next = new Set(cur);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const setAll = useCallback((ids: number[], on: boolean) => setPicked(on ? new Set(ids) : new Set()), []);
  const clear = useCallback(() => setPicked(new Set()), []);
  return { picked, toggle, setAll, clear };
}
export type Picking = ReturnType<typeof usePickedCases>;

/** 케이스 줄의 고르기 상자. 줄 머리를 누르면 펼쳐지므로 클릭 · 키 입력이 거기까지
 * 올라가지 않게 막는다. */
export function PickCheck({
  checked, indeterminate, onChange, label,
}: { checked: boolean; indeterminate?: boolean; onChange: (on: boolean) => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!indeterminate;
  }, [indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      title={label}
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-accent"
    />
  );
}

/** 목록 위 띠의 전체 고르기. 고른 수가 있으면 그 수를 적는다. */
export function PickAll({ picking, ids }: { picking: Picking; ids: number[] }) {
  const n = ids.filter((id) => picking.picked.has(id)).length;
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] font-medium text-muted hover:text-ink">
      <PickCheck
        checked={n > 0 && n === ids.length}
        indeterminate={n > 0 && n < ids.length}
        onChange={(on) => picking.setAll(ids, on)}
        label="전체 선택"
      />
      {n > 0 ? (
        <span>
          <span className="font-mono tabular-nums text-ink">{n}</span>건 선택
        </span>
      ) : (
        '전체 선택'
      )}
    </label>
  );
}

export function CollapseAllStrip({
  allClosed, onToggle, lead,
}: { allClosed: boolean; onToggle: () => void; lead?: ReactNode }) {
  return (
    <div className="flex items-center justify-end gap-3 bg-surface-2/60 px-4 py-1.5">
      {lead && <span className="mr-auto flex items-center">{lead}</span>}
      <button type="button" onClick={onToggle} className="text-[11px] font-medium text-muted hover:text-ink">
        {allClosed ? '모두 펼치기' : '모두 접기'}
      </button>
    </div>
  );
}

/** 정답 일치 verdict: 1 → PASS, 0 → FAIL (a run-level rate renders as a percentage).
 *
 * 케이스 판정은 최소 너비를 잡고 가운데로 세워 어느 줄에서든 같은 폭을 차지하게
 * 한다(비율 배지는 자릿수가 스스로 정한다). */
/**
 * 통과율 배지의 색 — 세 단이다.
 *
 * 100% 만 초록이다. Action Test 는 '전부 통과' 가 목표라, 한 건이 틀린 92% 를 다 맞은
 * 것과 같은 초록으로 칠하면 회귀가 초록 밑에 숨는다. 그렇다고 92% 와 20% 를 같은
 * 빨강으로 두면 그 둘의 차이가 사라지므로, 사이에 노랑을 둔다.
 *
 * 같은 줄의 점수 막대도 이 규칙을 쓴다(RATE_FILL) — 한 줄의 두 조각이 다른 자로
 * 칠해지면 하나는 초록, 하나는 빨강이 되어 어느 쪽을 믿어야 할지 알 수 없다.
 */
export function rateTone(v: number | null): 'ok' | 'warn' | 'bad' | 'none' {
  if (v == null) return 'none';
  return v >= 1 ? 'ok' : v >= 0.8 ? 'warn' : 'bad';
}

const TONE_CHIP: Record<'ok' | 'warn' | 'bad' | 'none', string> = {
  ok: 'border-ok-line bg-ok-soft text-ok',
  warn: 'border-warn-line bg-warn-soft text-warn',
  bad: 'border-bad-line bg-bad-soft text-bad',
  none: 'border-line bg-surface-2 text-muted',
};

/**
 * 실행 전체의 통과 상태 — 케이스 한 건의 PASS/FAIL 이 아니라 '몇 건이 남았나'.
 *
 * 전에는 통과율을 그대로 적어(`PASS 92%`) 빨간 배지에도 PASS 라고 쓰여 있었다.
 * 0% 일 때 'PASS 0%' 는 말이 되지 않는다. 그렇다고 색에 따라 PASS/FAIL 을 바꿔
 * 달면 숫자의 뜻이 색마다 달라져(통과율인지 실패율인지) 열을 훑을 수 없다.
 *
 * 그래서 비율이 아니라 남은 건수를 적는다. 다 통과했으면 그렇다고 말하고, 아니면
 * 몇 건이 걸렸는지 말한다 — 어느 쪽이든 글자와 색이 같은 것을 가리킨다. 비율은
 * 옆의 막대가, 분자·분모는 카드의 'N/M' 이 이미 말한다.
 */
export function PassRateBadge({ hit, total }: { hit: number; total: number }) {
  if (!total) return <span className="text-[11px] text-muted">—</span>;
  const left = total - hit;
  const tone = rateTone(hit / total);
  return (
    <span
      className={cn(
        'inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-semibold',
        TONE_CHIP[tone],
      )}
      title={`${total}건 중 ${hit}건 통과`}
    >
      {left === 0 ? '전체 PASS' : `FAIL ${left}건`}
    </span>
  );
}

export function OxBadge({ value, passed }: { value: number | null; passed?: boolean }) {
  if (value == null && !passed) return <span className="text-[11px] text-muted">—</span>;
  const ok = passed || (value ?? 0) >= 0.5;
  return (
    <span
      className={cn(
        'inline-flex min-w-[52px] items-center justify-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-semibold',
        ok ? TONE_CHIP.ok : TONE_CHIP.bad,
      )}
      // 사람이 통과시킨 줄은 테두리가 점선이다 — 같은 PASS 라도 채점이 낸 것과
      // 사람이 낸 것을 한눈에 가를 수 있어야 실행 점수를 읽을 때 오해가 없다.
      style={passed ? { borderStyle: 'dashed' } : undefined}
      title={passed ? '사람이 통과시킨 케이스 — 채점은 FAIL 이었습니다' : undefined}
    >
      {passed ? 'PASS (수동)' : ok ? 'PASS' : 'FAIL'}
    </span>
  );
}

/**
 * 이 답을 데이터셋의 정답으로 삼는 단추 — 정답지 쪽이 낡았을 때.
 *
 * 불일치는 두 갈래다. 답이 틀렸거나, 정답지가 낡았거나. 앞은 고칠 곳이 에이전트
 * 쪽이고 뒤는 데이터셋 쪽인데, 뒤를 고치러 데이터셋 화면으로 건너가 같은 케이스를
 * 다시 찾아 붙여 넣는 동안 방금 본 답은 손에 없다. 그래서 답을 보고 있는 이 자리에
 * 둔다.
 *
 * 한 번 누르면 바로 쓰고, 그 자리가 '되돌리기' 가 된다 — 바꾸기 전 정답을 들고
 * 있으므로 무를 수 있다. 지난 실행 기록은 건드리지 않는다 — 그 실행은 그때의
 * 정답지로 채점된 사실이다.
 */
export function TruthFixButton({
  datasetId, caseId, truth, prev, side, mode = 'fix', onDone,
}: {
  datasetId: number;
  caseId: number;
  /** 정답으로 삼을 값 — 채점 대상과 같은 것(중간 변수가 있으면 그것). */
  truth: string;
  /** 지금 데이터셋에 들어 있는 정답. 덮어쓴 뒤 되돌릴 값이다 — 없으면(= 처음 넣는
   * 경우) 되돌릴 곳이 없다. */
  prev?: string | null;
  /** A·B 비교에서 어느 쪽 답인지. 정답은 두 사이드가 함께 쓰는 하나라, 어느 답으로
   * 바꾸는 것인지가 툴팁에 적혀 있어야 한다. */
  side?: 'A' | 'B';
  /**
   * 'fix' 는 있던 정답을 이 답으로 바꾸는 것, 'set' 은 아직 정답이 없는 케이스에
   * 처음 넣는 것 — 쓰는 곳은 같은 자리지만 '수정' 과 '저장' 은 사람에게 다른 일이라
   * 글자가 달라야 한다.
   */
  mode?: 'fix' | 'set';
  onDone?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const sideOf = side ? `${side} 의 ` : '';
  // 되돌릴 값이 있는가. 서버는 빈 정답을 받지 않으므로, 없던 정답을 넣은 뒤에는
  // 되돌릴 수 없다 — 그 경우에는 끝난 사실만 적는다.
  const back = (prev ?? '').trim();
  const canUndo = done && !!back;

  /**
   * 한 번 누르면 바로 쓴다 — 쓴 뒤에는 같은 자리가 '되돌리기' 가 된다.
   *
   * 누르기 전에 한 번 더 묻는 방식이었는데, 되묻는 것은 '아직 아무 일도 안 일어난'
   * 상태에서 사람에게 확신을 요구하고, 정작 잘못 눌렀을 때 손쓸 길은 주지 않았다.
   * 되돌리기는 그 반대다: 일은 바로 일어나고, 무르는 길이 그 자리에 남는다.
   */
  async function click(e: ReactMouseEvent) {
    e.stopPropagation();
    if (busy) return;
    const next = canUndo ? back : truth;
    setBusy(true);
    setErr(null);
    try {
      await api.put(`/datasets/${datasetId}/cases/${caseId}/truth`, { ground_truth: next });
      // 되돌렸으면 처음 상태로 — 다시 이 답으로 바꿀 수 있어야 한다.
      setDone(!canUndo);
      onDone?.();
    } catch (x) {
      setErr(errText(x));
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      disabled={busy || (done && !canUndo)}
      onClick={click}
      onKeyDown={(e) => e.stopPropagation()}
      title={
        err ??
        (canUndo
          ? '바꾸기 전 정답으로 되돌립니다'
          : done
            ? `데이터셋의 이 케이스 정답을 ${sideOf}이 답으로 바꿨습니다 — 이 기록은 그대로입니다`
            : mode === 'set'
              ? `정답이 없는 케이스입니다. ${sideOf}이 답을 데이터셋의 정답으로 저장합니다`
              : `데이터셋의 이 케이스 정답을 ${sideOf}지금 답으로 바꿉니다. 지난 기록은 그대로 남습니다`)
      }
      className={cn(
        'whitespace-nowrap rounded-sm border px-1.5 py-px text-[10.5px] font-medium transition-colors disabled:opacity-60',
        err
          ? 'border-bad-line bg-bad-soft text-bad'
          : canUndo
            ? 'border-accent bg-accent-soft text-accent hover:bg-accent-soft2'
            : 'border-line text-muted hover:border-muted-soft hover:bg-surface-2 hover:text-ink',
      )}
    >
      {busy ? '…'
        : err ? '실패'
        : canUndo ? '되돌리기'
        : done ? (mode === 'set' ? '정답 저장됨' : '정답 바뀜')
        : mode === 'set' ? '정답으로 저장' : '정답 수정'}
    </button>
  );
}

/**
 * 불일치로 떨어진 케이스를 사람이 손으로 통과시키는 단추 — 그리고 되돌리기.
 *
 * 표현만 다르거나 정답지 쪽이 낡아 불일치가 난 경우가 있고, 그걸 매번 다시 돌려
 * 봐야 같은 결과다. 채점 결과는 그대로 두고 통과 표시만 세우므로, 펼쳐 보면
 * 원래 무엇이 걸렸던 건지는 그대로 읽힌다.
 *
 * 줄 전체가 펼치기 단추라서 클릭이 위로 새지 않게 막는다 — PickCheck 과 같은 이유.
 */
export function PassButton({
  runId, resultId, passed, disabled, onDone,
}: {
  runId: number;
  resultId: number;
  passed: boolean;
  disabled?: boolean;
  onDone: (passed: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function toggle(e: ReactMouseEvent) {
    e.stopPropagation();
    setBusy(true);
    setErr(null);
    try {
      await api.put(`/ragas-runs/${runId}/results/${resultId}/pass`, { pass: !passed });
      onDone(!passed);
    } catch (x) {
      setErr(errText(x));
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      disabled={busy || disabled}
      onClick={toggle}
      onKeyDown={(e) => e.stopPropagation()}
      title={err ?? (passed ? '통과 처리를 되돌립니다 — 다시 불일치로 셉니다' : '이 케이스를 일치로 처리합니다 — 채점 결과는 그대로 남습니다')}
      className={cn(
        'whitespace-nowrap rounded-sm border px-1.5 py-px text-[10.5px] font-medium transition-colors disabled:opacity-50',
        err
          ? 'border-bad-line bg-bad-soft text-bad'
          : 'border-line text-muted hover:border-muted-soft hover:bg-surface-2 hover:text-ink',
      )}
    >
      {busy ? '…' : err ? '실패' : passed ? 'PASS 해제' : 'PASS 처리'}
    </button>
  );
}

/** 끝난 실행의 상태들 — 이 안에 없으면 아직 도는 중(PENDING·RUNNING·CANCELLING). */
export const RUN_TERMINAL = ['DONE', 'FAILED', 'CANCELLED'];

/**
 * 아직 끝나지 않은 실행을 세운다 — PENDING·RUNNING·CANCELLING.
 *
 * 실행 기록 서랍뿐 아니라 메인 화면(Single·Compare)에서 지난 실행을 열었을 때도
 * 쓴다. 기록에서 띄운 실행이 PENDING 에 머물거나 아직 도는 중이면, 그 화면에
 * 상태 배지만 있고 멈출 길이 없던 자리를 메운다. 서버는 돌고 있지 않은 실행이면
 * 이 요청으로 바로 CANCELLED 로 정리하고(requestCancel), 돌고 있으면 진행 중인
 * 호출을 끊는다. 끝나면 onDone 으로 다시 읽어 화면 상태를 맞춘다. 여러 개(A·B)면
 * 끝나지 않은 것만 멈춘다. 전부 끝나 있으면 아무것도 그리지 않는다. */
export function CancelRunButton({
  runs, onDone,
}: {
  runs: { ragas_run_id: number; status: string }[];
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const live = runs.filter((r) => !RUN_TERMINAL.includes(r.status));
  if (live.length === 0) return null;

  async function cancel() {
    setErr(null);
    setBusy(true);
    try {
      // 한쪽이 이미 끝나 409 가 나도 다른 쪽 취소는 막지 않는다 — 각자 삼킨다.
      await Promise.all(
        live.map((r) => api.post(`/ragas-runs/${r.ragas_run_id}/cancel`, {}).catch(() => null)),
      );
      onDone();
    } catch (x) {
      setErr(errText(x));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      {err && <span className="max-w-[14rem] truncate text-[11px] text-bad" title={err}>{err}</span>}
      <Button variant="secondary" size="sm" disabled={busy} onClick={() => void cancel()}>
        {busy ? '취소 중…' : '실행 취소'}
      </Button>
    </span>
  );
}

/**
 * ms → seconds, always. Minutes are never used: a 92초 call sits next to the
 * 90초 timeout on the same scale, which '1분 32초' hides.
 *
 * Two decimals, because the numbers on this screen are read against each other
 * and a coarser total lies about that comparison — 75.34초 and 75.33초 are not
 * the same call, and one decimal says they are.
 */
export function fmtElapsed(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  return `${(ms / 1000).toFixed(2)}초`;
}

/** How long the endpoint took on this case, 요청 → 답변 완료. 첫 토큰 시각(TTFT)은
 * 여전히 기록되지만 화면에는 걸지 않는다 — 한 줄에 숫자가 둘이면 어느 쪽을 읽는
 * 중인지부터 골라야 했다. */
export function ElapsedTag({
  ms,
  className,
}: {
  ms: number | null | undefined;
  className?: string;
}) {
  const text = fmtElapsed(ms);
  if (text === null) return null;
  return (
    <span className={cn('shrink-0 font-mono text-[11px] tabular-nums text-muted', className)}>{text}</span>
  );
}

export function ScoreBars({
  row,
  cancelled,
  settled,
  verdict = false,
  flush,
}: {
  row: RagasResultRow;
  /** 케이스 본문의 한 상자 안에 설 때 — 바깥 상자가 테두리를 두른다. */
  flush?: boolean;
  /** Action Test 판정도 여기 적는다. 케이스 목록에서는 끈다 — 접힌 줄과 판정표 머리가
   * 이미 O/X 를 말한다. 판정을 말할 곳이 이 상자뿐인 화면(직접 호출 결과)에서만 켠다. */
  verdict?: boolean;
  cancelled?: boolean;
  /** The run has reached a terminal state — nothing more is coming for this
   * case. Without it an empty row is indistinguishable from one still being
   * worked on, which is how a finished run ends up claiming '채점 중…'. */
  settled?: boolean;
}) {
  const shown = scoredMetrics(row);
  // 상자 안에 들어갈 때는 한 줄짜리 알림도 다른 패널과 같은 여백을 갖는다.
  const msg = (node: ReactNode) => (flush ? <div className="px-3 py-2">{node}</div> : node);
  if (!shown.length) {
    // The scorer's own failure — an answer arrived and the message is about
    // judging it. Said first: it is the only case here with something to report.
    if (row.answer != null && row.error_msg) {
      return msg(<span className="text-[11px] text-bad">채점 실패 — {row.error_msg}</span>);
    }
    // A failed call. AnswerBox already prints the message, so this line only has
    // to say why there is no score.
    if (row.error_msg) {
      return msg(<span className="text-[11px] text-muted">답변 실패 — 채점하지 않음</span>);
    }
    // Nothing wrong was recorded, so whether a score is still coming depends
    // entirely on whether the run is still going. Guessing from the row alone —
    // as this used to — leaves a finished run sitting on '채점 중…' forever.
    if (!settled) return msg(<span className="text-[11px] text-muted">채점 중…</span>);
    if (cancelled) return msg(<span className="text-[11px] text-muted">실행 취소 — 채점하지 않음</span>);
    // A call that came back 200 with nothing in it. It is not an error anyone
    // reported, and it is not a pending score — it is an empty answer, which is
    // its own finding and the one thing the old wording hid.
    return msg(
      <span className="text-[11px] text-muted">
        {row.answer == null ? '답변이 비어 있음 — 채점하지 않음' : '채점되지 않음'}
      </span>,
    );
  }
  // Action Test 판정은 (verdict 가 아니면) 여기 다시 적지 않는다 — 접힌 줄과 바로 위
  // '채점 대상 · 기대 정답' 머리가 이미 O/X 를 말했다. Action Test 하나만 돌린 케이스에서
  // 판정 하나를 담으려고 상자를 한 벌 더 여는 것이 이 자리에서 가장 흔한 모습이었다.
  const items = verdict ? shown : shown.filter((m) => m !== EXACT_MATCH);
  const ragas = items.filter((m) => m !== EXACT_MATCH);
  const partial = row.answer != null && !!row.error_msg;
  if (!items.length) {
    return partial ? msg(<p className="text-[11px] text-bad">채점 실패 — {row.error_msg}</p>) : null;
  }
  const mean = caseMean(row);
  return (
    <CasePanel
      flush={flush}
      title={<span className="eyebrow">{ragas.length ? (verdict ? '평가 결과' : 'RAGAS') : 'Action Test'}</span>}
      trailing={
        mean != null && ragas.length > 1 ? (
          <span className="font-mono text-[11px] tabular-nums text-muted">
            <span className="font-sans">평균 </span>
            <span className="font-semibold text-ink">{fmt3(mean)}</span>
          </span>
        ) : undefined
      }
    >
      {/* 격자는 목록 전체가 하나로 쓴다(`li` 는 `contents`) — 줄마다 grid 를 따로
          두면 이름이 긴 지표의 막대만 다른 자리에서 시작한다. Action Test 는 막대
          대신 판정이라 가운데 칸을 비우고 오른쪽 값 칸에 선다. */}
      <ul className="grid grid-cols-[minmax(92px,max-content)_1fr_auto] items-center gap-x-3 gap-y-2">
        {items.map((m) => {
          const v = row[m] != null ? Number(row[m]) : null;
          if (m === EXACT_MATCH) {
            return (
              <li key={m} className="contents">
                <span className="truncate text-[11px] text-body">{METRIC_LABELS[m]}</span>
                <span />
                <span className="justify-self-end"><OxBadge value={v} /></span>
              </li>
            );
          }
          const pct = v != null ? Math.max(0, Math.min(1, v)) * 100 : 0;
          return (
            <li key={m} className="contents">
              <span className="truncate text-[11px] text-body">{METRIC_LABELS[m]}</span>
              <div className="relative h-2 overflow-hidden rounded-full bg-surface-3">
                <span className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: pct + '%' }} />
              </div>
              <span className={'min-w-[48px] justify-self-end text-right font-mono text-xs tabular-nums ' + (v != null ? 'text-ink' : 'text-muted')}>{fmt3(v)}</span>
            </li>
          );
        })}
      </ul>
      {/* Action Test 는 들어왔는데 RAGAS 가 실패한 경우 — 막대만으로는 깨끗한 결과로 읽힌다. */}
      {partial && (
        <p className="-mx-3 -mb-2.5 mt-2.5 border-t border-line px-3 py-2 text-[11px] text-bad">채점 실패 — {row.error_msg}</p>
      )}
    </CasePanel>
  );
}

// Answer-centric case view: each case is a collapsible block. The header line is
// the question (plus its average score when collapsed); the body holds ground
// truth, answer, and the per-metric score bars.
export function CaseTable({
  detail, bordered, scored, defaultAllOpen = false, picking, onPassChanged, rerunning,
}: {
  detail: RagasRunDetail;
  bordered?: boolean;
  scored?: boolean;
  defaultAllOpen?: boolean;
  /** 있으면 케이스마다 고르기 상자가 선다 — 고른 케이스만 재실행. */
  picking?: Picking;
  /** 수동 통과 처리가 끝난 뒤. 실행 단위 점수도 같이 움직이므로, 위쪽 요약까지
   * 맞추려면 부모가 이걸 받아 다시 읽어 온다. 줄 자체는 이 표가 바로 뒤집는다. */
  onPassChanged?: () => void;
  /** 지금 다시 돌고 있는 케이스들. 남겨 둔 결과는 자리를 지키고 이 줄들만
   * '다시 도는 중' 으로 바뀐다 — 재실행이라고 목록을 비우면, 방금까지 보던
   * 스물네 줄이 사라졌다가 세 줄로 돌아온다. */
  rerunning?: Set<number>;
}) {
  // A cancelled run keeps whatever it scored before the stop, so its cases are
  // shown with scores like any other run — the ones that never got there say so.
  const cancelled = detail.status === 'CANCELLED';
  // Whether anything is still on its way is the run's business, not the row's.
  // FAILED belongs here as much as DONE: a run that died mid-way is just as
  // finished, and reading only CANCELLED left those rows waiting forever.
  const settled = !['PENDING', 'RUNNING', 'CANCELLING'].includes(detail.status);
  const showScores = scored ?? (detail.engine !== 'direct' && detail.metrics !== '[]');
  // 점수 칸의 폭은 목록 전체가 한 번만 정한다. 줄마다 내용에 맡기면 열이 어긋나고,
  // 가장 넓은 경우로 못박으면 RAGAS 를 재지 않은 목록에서 오른쪽이 통째로 빈 채
  // 남는다 — 실제로 이 목록에 무엇이 뜨는지를 보고 그만큼만 잡는다.
  const anyMean = detail.results.some((r) => caseMean(r) != null);
  const scoreW = anyMean ? 'w-[150px]' : 'w-[76px]';
  const ids = detail.results.map((r) => r.ragas_result_id);
  // 재테스트는 데이터셋 케이스 단위라, 케이스 id 가 없는 줄은 고를 수 없다.
  const pickable = detail.results.filter((r) => r.case_id != null).map((r) => r.case_id!);
  const [opened, setOpened] = useState<Set<number>>(() =>
    defaultAllOpen ? new Set(ids) : new Set()
  );
  const allClosed = opened.size === 0;
  const toggle = (id: number) =>
    setOpened((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // 방금 뒤집은 통과 상태. 부모가 다시 읽어 오기 전에도 그 줄은 즉시 바뀐다 —
  // 눌렀는데 아무 일도 없어 보이면 한 번 더 누르게 된다.
  const [passOverride, setPassOverride] = useState<Map<number, boolean>>(new Map());
  const isPassed = (r: RagasResultRow) => passOverride.get(r.ragas_result_id) ?? r.passed;
  // 지금 다시 도는 중인 줄 / 이번 재실행으로 이미 돌아온 줄.
  const isRerunning = (r: RagasResultRow) => r.case_id != null && !!rerunning?.has(r.case_id);
  const isRerun = (r: RagasResultRow) => isRerunRow(r, detail);
  const list = (
    <div className="divide-y divide-line">
      {ids.length > 1 && (
        <CollapseAllStrip
          allClosed={allClosed}
          onToggle={() => setOpened(allClosed ? new Set(ids) : new Set())}
          lead={picking && <PickAll picking={picking} ids={pickable} />}
        />
      )}
      {detail.results.map((r) => {
        const isClosed = !opened.has(r.ragas_result_id);
        const mean = caseMean(r);
        const scored = r.trace_value ?? r.answer;
        // 정답 없이 돌린 JSON 결과 — 판정표 자리에 키 · 값 표가 선다.
        const keyed = !isClosed && !r.ground_truth && !!valueFields(scored, !r.trace_value);
        // 정답이 없는 줄에서 이 답을 정답으로 굳히는 자리.
        //
        // 데이터셋에서 온 실행이면 고칠 케이스가 이미 정해져 있다 — 그 케이스에 바로
        // 쓴다. 데이터셋·폴더를 다시 고르고 표에 값을 옮겨 적는 창을 띄우는 건, 이미
        // 아는 답을 사람에게 한 번 더 받는 일이다. 케이스가 없는 실행(직접 호출)에만
        // 그 창이 뜻을 가진다: 어디에 넣을지를 그때 골라야 하니까.
        const truthVal = r.trace_value ?? r.answer;
        const addExpected = !r.ground_truth && (
          detail.dataset_id != null && r.case_id != null && truthVal ? (
            <TruthFixButton mode="set" datasetId={detail.dataset_id} caseId={r.case_id} truth={truthVal} />
          ) : (
            <AddExpectedButton question={r.question} contexts={r.contexts} answer={r.answer} traceValue={r.trace_value} />
          )
        );
        return (
          <div key={r.ragas_result_id}>
            <DisclosureHeader open={!isClosed} onToggle={() => toggle(r.ragas_result_id)}>
              {picking && (
                <span className="mt-1 flex w-3.5 shrink-0">
                  {r.case_id != null && (
                    <PickCheck
                      checked={picking.picked.has(r.case_id)}
                      onChange={(on) => picking.toggle(r.case_id!, on)}
                      label="재테스트할 케이스로 선택"
                    />
                  )}
                </span>
              )}
              <Chevron open={!isClosed} className="mt-1" />
              <span className={cn('min-w-0 flex-1 text-sm text-ink', isClosed ? 'truncate' : 'whitespace-pre-wrap break-words font-medium')}>
                {r.question ?? '—'}
              </span>
              {/* 무엇을 다시 돌렸는지는 그 줄 위에 적힌다 — 남겨 둔 줄과 한 목록에
                  섞여 있으니, 목록 밖 어딘가에 적어 두면 짝을 못 맞춘다. */}
              {isRerunning(r) ? <RerunningMark className="mt-1" /> : isRerun(r) && <RerunMark className="mt-1" />}
              {/* 펼친 케이스의 질문은 그대로 다시 쓰이는 문장이다 — 끌어서 고를
                  수도 있고, 긴 질문은 이 버튼 하나로 통째로 가져간다. */}
              {!isClosed && r.question && (
                <span className="mt-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                  <CopyButton text={r.question} />
                </span>
              )}
              {isClosed && <AnswerPreview row={r} className="mt-0.5 min-w-0 flex-1" />}
              {/* 접힌 줄들은 하나의 표처럼 읽힌다 — 시간과 점수는 내용 길이에
                  따라 떠다니지 않고 고정 폭 칸을 차지한다. 시간은 그 칸의 왼쪽
                  끝에서 시작해, 자릿수가 달라도 숫자의 머리가 한 줄로 선다.
                  빈 값이어도 칸은 남아서 위아래 줄의 같은 것이 같은 자리에 온다. */}
              {/* 시간과 판정은 펼친 뒤에도 그대로 머리줄에 남는다 — 펼치는
                  순간 사라졌다가 아래 상자 어딘가에 다시 나오면, 케이스마다
                  어느 상자에서 읽어야 하는지가 달라진다. */}
              <span className="mt-0.5 w-[76px] shrink-0 text-left">
                <ElapsedTag ms={r.elapsed_ms} />
              </span>
              {showScores && (
                <span className={cn('flex shrink-0 flex-col items-end gap-0.5', scoreW)}>
                  <span className="flex items-center justify-end gap-2">
                    {/* O/X and the RAGAS mean stand on their own — a verdict and a
                        graded score answer different questions, so neither is
                        folded into the other. Both can be present at once. */}
                    {(r.exact_match != null || isPassed(r)) && (
                      <OxBadge value={r.exact_match} passed={isPassed(r)} />
                    )}
                    {mean != null && (
                      <span className="font-mono text-xs tabular-nums text-muted">
                        RAGAS <span className="font-semibold text-ink">{fmt3(mean)}</span>
                      </span>
                    )}
                    {r.exact_match == null && mean == null && (
                      r.error_msg
                        ? <span className="text-[11px] text-bad" title={r.error_msg}>오류</span>
                        : <span className="whitespace-nowrap text-[11px] text-muted">{!settled ? '채점 중…' : cancelled ? '채점 안 함' : '점수 없음'}</span>
                    )}
                  </span>
                  {/* A row that scored *something* can still have a failed metric
                      behind it — the badge above would otherwise read as success.
                      판정 배지 아래 제 줄에 선다: 같은 줄에 두면 좁은 점수 칸에서
                      글자가 한 자씩 세로로 감겼다. */}
                  {(r.exact_match != null || mean != null) && r.answer != null && r.error_msg && (
                    <span className="whitespace-nowrap text-[11px] leading-none text-bad" title={r.error_msg}>일부 실패</span>
                  )}
                  {/* 통과 처리 단추는 판정 배지 아래 제 줄에 선다 — 배지 옆에 두면
                      좁은 점수 칸에서 둘 다 찌그러진다. 채점이 불일치를 낸 줄과
                      이미 통과시킨 줄에만 서고, 끝난 실행에서만 누를 수 있다. */}
                  {/* 기록으로 남은 실행에서만. 스트리밍 중인 표는 아직 기록이 아니라
                      실행 id 자체가 없어서, 누를 곳이 없는 단추가 된다. */}
                  {settled && detail.ragas_run_id != null && (r.exact_match === 0 || isPassed(r)) && (
                    // 두 단추는 세로로 쌓는다 — 나란히 두면 좁은 점수 칸에서 글자가
                    // 감기고, 무엇보다 이 둘은 '고르는 선택지' 라 위아래로 놓였을 때
                    // 한눈에 세어진다.
                    <span className="flex flex-col items-end gap-0.5">
                      <PassButton
                        runId={detail.ragas_run_id}
                        resultId={r.ragas_result_id}
                        passed={isPassed(r)}
                        onDone={(next) => {
                          setPassOverride((cur) => new Map(cur).set(r.ragas_result_id, next));
                          onPassChanged?.();
                        }}
                      />
                      {/* FAIL 의 나머지 갈래 — 답이 아니라 정답지가 낡은 경우.
                          데이터셋에서 온 실행에서만: 직접 호출에는 고칠 케이스가 없다. */}
                      {detail.dataset_id != null && r.case_id != null && !isPassed(r) && (r.trace_value ?? r.answer) && (
                        <TruthFixButton
                          datasetId={detail.dataset_id}
                          caseId={r.case_id}
                          truth={(r.trace_value ?? r.answer)!}
                          prev={r.ground_truth}
                        />
                      )}
                    </span>
                  )}
                </span>
              )}
            </DisclosureHeader>
            {!isClosed && (
              // 펼친 본문은 한 단 들어간 회색 바닥 위에 선다 — 흰 줄들 사이에서
              // 어디까지가 이 케이스인지 경계가 보인다. 그 위의 패널들은 저마다
              // 테두리를 두르는 대신 한 상자 안에서 구분선으로만 갈린다.
              <div className="border-t border-line bg-surface-2 px-4 py-3 pl-10">
                <div className="min-w-0 divide-y divide-line overflow-hidden rounded-md border border-line bg-surface">
                  {/* 기대 정답이 있으면 채점 대상 바로 옆에 놓고 다른 곳만 칠한다 —
                      O/X 를 눈으로 다시 검산하지 않아도 된다. 정답이 없는 실행은
                      비교할 짝이 없으니 채점 대상만 보여준다. */}
                  {r.ground_truth ? (
                    <MatchDiff row={r} flush />
                  ) : keyed ? (
                    <ValuePanel
                      text={scored!}
                      unwrapBody={!r.trace_value}
                      label={r.trace_value ? '채점 대상' : '답변'}
                      tag={r.trace_value ? r.trace_var_nm || 'trace' : null}
                      trailing={addExpected}
                      flush
                    />
                  ) : (
                    <TraceValueBox row={r} flush />
                  )}
                  {/* 답변이 곧 채점 대상이면 위 판정표가 이미 그것이다. 중간 변수를
                      채점했거나 호출이 실패했을 때만 따로 편다. 시간은 머리줄이 이미
                      말했으므로 되풀이하지 않는다. */}
                  {(!r.ground_truth || r.trace_value || !!r.error_msg) &&
                    !(keyed && !r.trace_value && !r.error_msg) && (
                    <CasePanel
                      flush
                      title={<span className="eyebrow">{r.trace_value ? '최종 답변' : '답변'}</span>}
                      trailing={
                        <>
                          {!keyed && addExpected}
                          {r.answer && <CopyButton text={r.answer} />}
                        </>
                      }
                    >
                      <AnswerBox text={r.answer} error={r.error_msg} settled={settled} />
                    </CasePanel>
                  )}
                  {showScores && <ScoreBars row={r} cancelled={cancelled} settled={settled} flush />}
                </div>
              </div>
            )}
          </div>
        );
      })}
      {detail.results.length === 0 && (
        <div className="py-8 text-center text-xs text-muted">결과가 없습니다</div>
      )}
    </div>
  );
  if (detail.error_msg) {
    return (
      <div className="overflow-hidden rounded-sm border border-line bg-surface">
        <div className="border-b border-line bg-bad-soft px-3 py-2 text-xs text-bad">{detail.error_msg}</div>
        {list}
      </div>
    );
  }
  return bordered ? <div className="overflow-hidden rounded-sm border border-line bg-surface">{list}</div> : list;
}

// ---- endpoint registry -----------------------------------------------------

/**
 * The APIs a run may call, as registered on the settings page. One list for the
 * whole app: Single and Compare both stay mounted, so a per-hook copy would let
 * one tab keep offering an endpoint the other one just removed.
 */
let endpointCache: Endpoint[] | null = null;
const endpointSubs = new Set<(next: Endpoint[]) => void>();

function publishEndpoints(next: Endpoint[]): void {
  endpointCache = next;
  for (const fn of endpointSubs) fn(next);
}

export function useEndpoints(): Endpoint[] {
  const [list, setList] = useState<Endpoint[]>(endpointCache ?? []);
  useEffect(() => {
    endpointSubs.add(setList);
    if (endpointCache === null) {
      api.get<Endpoint[]>('/endpoints?selectable=1').then(publishEndpoints).catch(() => publishEndpoints([]));
    } else {
      setList(endpointCache);
    }
    return () => {
      endpointSubs.delete(setList);
    };
  }, []);
  return list;
}



/** Nothing to show yet. An outline mark and the action's own name — the form
 * above already says what the action does, so this does not repeat it. */
export function EmptyState({ icon, label }: { icon?: ReactNode; label: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2.5 px-6 py-16 text-center">
      <span aria-hidden className="text-muted-soft">
        {icon ?? (
          <svg viewBox="0 0 32 32" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
            <rect x="4.5" y="6.5" width="23" height="19" rx="2.5" />
            <path d="M4.5 12h23M11 12v13.5" />
          </svg>
        )}
      </span>
      <span className="text-body-sm text-muted">{label}</span>
    </div>
  );
}

/** The model names a role may be set to, as registered on the settings page.
 * Shared like the endpoint list, and for the same reason. */
let llmCache: LlmModel[] | null = null;
const llmSubs = new Set<(next: LlmModel[]) => void>();

function publishLlms(next: LlmModel[]): void {
  llmCache = next;
  for (const fn of llmSubs) fn(next);
}

export function useLlmModels(): LlmModel[] {
  const [list, setList] = useState<LlmModel[]>(llmCache ?? []);
  useEffect(() => {
    llmSubs.add(setList);
    if (llmCache === null) {
      api.get<LlmModel[]>('/llms').then(publishLlms).catch(() => publishLlms([]));
    } else {
      setList(llmCache);
    }
    return () => {
      llmSubs.delete(setList);
    };
  }, []);
  return list;
}

/** Link to where a missing prerequisite is registered. Shown in place of a
 * control that has nothing to offer yet, so the empty state is the next step. */
export function SettingsLink({ label }: { label: string }) {
  return (
    <a
      href="/settings"
      className="inline-flex items-center gap-1 text-caption text-muted underline decoration-line underline-offset-2 transition-colors hover:text-ink"
    >
      {label} →
    </a>
  );
}

/** Pick the API this run calls. The list carries names only — the address is
 * settings' business, and it made every row long enough to hide the name. It
 * stays reachable as the control's tooltip. */
export function EndpointSelect({
  endpoints,
  value,
  onChange,
  className,
}: {
  endpoints: Endpoint[];
  value: number | null;
  onChange: (id: number) => void;
  className?: string;
}) {
  if (!endpoints.length) return <SettingsLink label="설정에서 API 등록" />;
  const picked = endpoints.find((e) => e.endpoint_id === value);
  return (
    <Select
      variant="chip"
      value={value ?? ""}
      onChange={(e) => onChange(Number(e.target.value))}
      title={picked?.endpoint_url}
      className={cn("w-48", className)}
    >
      <option value="" disabled>
        API 선택
      </option>
      {endpoints.map((e) => (
        <option key={e.endpoint_id} value={e.endpoint_id}>
          {e.endpoint_nm}
        </option>
      ))}
    </Select>
  );
}

/** One setting on a shared line: a small label, then its controls. Replaces the
 * label-column rows so a whole run's settings fit in two lines. */
export function InlineField({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn('flex min-w-0 flex-wrap items-center gap-2', className)}>
      <span className="eyebrow shrink-0">{label}</span>
      {children}
    </div>
  );
}

/** Hairline between two inline settings on the same line. */
export function InlineDivider() {
  return <span aria-hidden className="h-5 w-px shrink-0 bg-line" />;
}

/** What a call falls back to when the run form leaves a box empty — read from
 * the server's config so the form can show the value instead of describing it. */
export interface AgentDefaults {
  runMode: string;
  userId: string;
  timeoutSec: number;
}

let agentDefaults: AgentDefaults | null = null;
const agentDefaultSubs = new Set<(next: AgentDefaults | null) => void>();

export function useAgentDefaults(): AgentDefaults | null {
  const [d, setD] = useState<AgentDefaults | null>(agentDefaults);
  useEffect(() => {
    agentDefaultSubs.add(setD);
    if (agentDefaults === null) {
      fetch('/api/health', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { agent?: AgentDefaults } | null) => {
          agentDefaults = j?.agent ?? null;
          for (const fn of agentDefaultSubs) fn(agentDefaults);
        })
        .catch(() => {});
    }
    return () => {
      agentDefaultSubs.delete(setD);
    };
  }, []);
  return d;
}

/**
 * 직접 입력 칸이 처음 들고 있는 메시지.
 *
 * 폼이 채우는 건 요청 body 의 `message` 하나뿐이고 나머지 키는 서버가 붙인다
 * (`lib/services/externalAgent.ts` 의 buildPayload). 그 형식을 적어 두는 대신
 * 실제로 보낼 수 있는 한 줄을 넣어 둔다 — 그대로 눌러도 호출이 되고, 무엇을
 * 적는 자리인지도 같이 답한다.
 */
export const SAMPLE_MESSAGE = '!@#ActionNode#@! 5EASJ50_C AQ 취소';

/**
 * Settings changed — pull the shared lists again so a run screen that is already
 * mounted offers what was just registered. The caches above live for the life of
 * the tab, so without this a newly added model only appears after a full reload.
 */
export function refreshEndpoints(): void {
  endpointCache = null;
  api
    .get<Endpoint[]>('/endpoints?selectable=1')
    .then(publishEndpoints)
    .catch(() => publishEndpoints([]));
}

/** The settings page already holds the fresh list, so it is published directly
 * rather than re-fetched. */
export function setLlmCatalog(next: LlmModel[]): void {
  publishLlms(next);
}
