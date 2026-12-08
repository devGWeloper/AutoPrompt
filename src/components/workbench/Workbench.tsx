'use client';

// 워크벤치 — B 시안(테스트 러너식 3분할)을 실제 실행에 붙인 화면.
//
//   왼쪽  : 실행 조건 폼
//   가운데: 고른 케이스 하나 (기존 케이스 표의 펼친 모양 그대로)
//   오른쪽: 실행 요약 · 키별 불일치 · 폴더별 케이스 목록
//
// 실행을 띄우고 스트림에 붙고 취소하는 길은 기존 화면과 같은 훅(useSingleRun ·
// useCompareRun)이다. 이 파일은 배치만 다르다 — 동작을 따로 두 벌 갖지 않는다.

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { Select, Textarea } from '@/components/ui/Field';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { readActiveRun } from '@/lib/activeRun';
import { scoredFields } from '@/lib/fieldStats';
import { PICKED_CASES, type RagasResultRow, type RagasRunDetail, type RagasRunSummary, type TestCase } from '@/lib/types';
import { pickLatest } from '@/components/ragas/LastRunPreview';
import RerunButton from '@/components/ragas/RerunButton';
import CasePickerModal from '@/components/ragas/CasePickerModal';
import { CaseCompareTable, CompareVerdict } from '@/components/ragas/CompareTable';
import { ModelPicker } from '@/components/ragas/ModelPicker';
import { DirectCallResult } from '@/components/ragas/SingleRunPanel';
import { PlayIcon } from '@/components/ragas/RunSetupToolbar';
import { COUNT_PILL, LABEL, MetaList, PaneBody, PaneEmpty, PaneHeader, PaneSection, Panes, TREE_CHILDREN, treeItemCls } from './Panes';
import { metricText } from './RecordsWorkbench';
import { useSingleRun, type SingleRun } from '@/components/ragas/useSingleRun';
import { manualDetail, useCompareRun, type CompareRun } from '@/components/ragas/useCompareRun';
import {
  CancelRunButton,
  Chevron,
  CaseTable,
  CategorySelect,
  DatasetPurposeLine,
  DatasetSelect,
  EndpointSelect,
  ErrBox,
  EvalOptions,
  PendingHint,
  PROMPT_TARGET_ENABLED,
  RUN_TERMINAL,
  fmtDuration,
  runSpanMs,
  RunProgress,
  ScoreToggle,
  SegToggle,
  StatusPill,
  VersionSelect,
  compareSideLabel,
  fmt3,
  fmtDt,
  folderLabel,
  runMean,
  runTargetLabel,
  runTitleParts,
  type RunTitleFields,
} from '@/components/ragas/shared';

type Row = RagasResultRow;

// ---- 케이스 판정 · 목록 -----------------------------------------------------

type Verdict = 'ok' | 'bad' | 'none';

/** 목록의 점 하나. 사람이 통과시킨 케이스는 맞은 것으로 — 실행 점수와 같은 규칙. */
function verdictOf(r: Row | undefined): Verdict {
  if (!r) return 'none';
  if (r.passed || r.exact_match === 1) return 'ok';
  if (r.exact_match === 0 || (!!r.error_msg && r.answer == null)) return 'bad';
  return 'none';
}

/** 이 케이스에서 어긋난 키들 — 키별 집계와 같은 판정(scoredFields)을 쓴다. */
function failPaths(r: Row | undefined): Set<string> {
  const m = r ? scoredFields(r) : null;
  return new Set(m ? m.fields.filter((f) => f.status !== 'match').map((f) => f.path) : []);
}

interface Item {
  key: string;
  /** 실행 안에서의 순번(1부터) — 케이스 id 는 DB 번호라 읽을 수 있는 이름이 아니다. */
  no: number;
  q: string;
  folder: string | null;
  a?: Row;
  b?: Row;
  failA: Set<string>;
  failB: Set<string>;
}

const NONE = new Set<string>();

function singleItems(rows: Row[], folders: Map<number, string> | null): Item[] {
  return rows.map((r, i) => ({
    key: r.case_id != null ? `c${r.case_id}` : `r${r.ragas_result_id}`,
    no: i + 1,
    q: r.question ?? '—',
    folder: r.case_id != null ? folders?.get(r.case_id) ?? null : null,
    a: r,
    failA: failPaths(r),
    failB: NONE,
  }));
}

/** A · B 를 케이스 하나로 묶는다 — 비교 표(CaseCompareTable)와 같은 짝짓기. */
function pairItems(aRows: Row[], bRows: Row[], folders: Map<number, string> | null): Item[] {
  const byA = new Map(aRows.map((r) => [r.case_id, r] as const));
  const byB = new Map(bRows.map((r) => [r.case_id, r] as const));
  const ids = Array.from(new Set([...byA.keys(), ...byB.keys()]));
  return ids.map((cid, i) => {
    const a = byA.get(cid);
    const b = byB.get(cid);
    return {
      key: `c${cid}`,
      no: i + 1,
      q: a?.question ?? b?.question ?? '—',
      folder: cid != null ? folders?.get(cid) ?? null : null,
      a,
      b,
      failA: failPaths(a),
      failB: failPaths(b),
    };
  });
}

/** 데이터셋 케이스의 폴더. 결과 줄에는 폴더가 실리지 않아 케이스 목록에서 읽는다. */
function useCaseFolders(datasetId: number | null | undefined): Map<number, string> | null {
  const [map, setMap] = useState<Map<number, string> | null>(null);
  useEffect(() => {
    if (datasetId == null) { setMap(null); return; }
    let alive = true;
    api
      .get<TestCase[]>(`/datasets/${datasetId}/cases`)
      .then((cs) => { if (alive) setMap(new Map(cs.map((c) => [c.case_id, c.case_type]))); })
      .catch(() => { if (alive) setMap(null); });
    return () => { alive = false; };
  }, [datasetId]);
  return map;
}

/** 목록에서 고른 케이스. 목록이 바뀌어(키 필터 · 새 실행) 사라지면 첫 불일치로,
 * 그것도 없으면 첫 케이스로 옮긴다. ↑ ↓ 로 오간다. */
function useSelection(visible: Item[]) {
  const [sel, setSel] = useState<string | null>(null);
  const cur = visible.find((it) => it.key === sel) ?? null;
  useEffect(() => {
    if (cur || !visible.length) return;
    const firstBad = visible.find((it) => verdictOf(it.a) === 'bad' || (it.b && verdictOf(it.b) === 'bad'));
    setSel((firstBad ?? visible[0]).key);
  }, [cur, visible]);
  const idx = cur ? visible.indexOf(cur) : -1;
  const step = (d: number) => {
    const next = visible[idx + d];
    if (next) setSel(next.key);
  };
  return { cur, idx, setSel, step };
}

/** 입력 칸 밖에서 ↑ ↓ (또는 k j) — 목록을 마우스 없이 훑는다. 숨겨진 화면은 듣지 않는다. */
function useArrowKeys(active: boolean, step: (d: number) => void) {
  useEffect(() => {
    if (!active) return;
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"]'))) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); step(1); }
      else if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); step(-1); }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [active, step]);
}

/** 화면에 아무 실행도 없을 때 가장 최근에 끝난 실행을 띄운다 — 기존 화면의 '지난 실행'
 * 자리와 같은 규칙(LastRunPreview.pickLatest). 새로 고침으로 이어 붙는 실행이 있으면
 * 그쪽이 먼저다. */
function useOpenLatest(kind: 'single' | 'compare', open: (pick: NonNullable<ReturnType<typeof pickLatest>>) => void) {
  useEffect(() => {
    if (readActiveRun(kind)) return;
    let alive = true;
    api
      .get<RagasRunSummary[]>('/ragas-runs')
      .then((runs) => {
        const pick = pickLatest(runs, kind);
        if (alive && pick) open(pick);
      })
      .catch(() => {});
    return () => { alive = false; };
    // 처음 한 번만 — 폼이 움직일 때마다 지난 실행을 다시 띄우면 안 된다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

// ---- 결과 칸 ---------------------------------------------------------------

function Dot({ v, title }: { v: Verdict; title?: string }) {
  return (
    <span
      title={title}
      className={cn(
        'h-2 w-2 shrink-0 rounded-full',
        v === 'ok' ? 'bg-ok-vivid' : v === 'bad' ? 'bg-bad-vivid' : 'bg-line-strong',
      )}
    />
  );
}

function SideTag({ side }: { side: 'A' | 'B' }) {
  return (
    <span
      className={cn(
        'inline-flex h-[16px] w-[16px] shrink-0 items-center justify-center rounded-[4px] font-mono text-[10px] font-bold',
        side === 'B' ? 'bg-accent text-white' : 'bg-surface-3 text-body',
      )}
    >
      {side}
    </span>
  );
}

const KEY_ROWS = 8;

/** 어떤 키가 자주 깨졌나 — 누르면 그 키가 어긋난 케이스만 목록에 남는다. */
function KeyFilter({
  items, pair, value, onChange,
}: { items: Item[]; pair: boolean; value: string | null; onChange: (k: string | null) => void }) {
  const [more, setMore] = useState(false);
  const rows = useMemo(() => {
    const m = new Map<string, [number, number]>();
    const bump = (p: string, i: 0 | 1) => {
      const c = m.get(p) ?? [0, 0];
      c[i]++;
      m.set(p, c);
    };
    for (const it of items) {
      it.failA.forEach((p) => bump(p, 0));
      it.failB.forEach((p) => bump(p, 1));
    }
    return [...m.entries()].sort((x, y) => y[1][0] + y[1][1] - (x[1][0] + x[1][1]) || x[0].localeCompare(y[0]));
  }, [items]);
  if (!rows.length) return null;
  const max = Math.max(1, ...rows.flatMap(([, c]) => c));
  const shown = more ? rows : rows.slice(0, KEY_ROWS);
  const row = (on: boolean) => cn(
    'grid w-full grid-cols-[minmax(0,1fr)_56px_44px] items-center gap-2 rounded-[6px] px-2 py-1.5 text-left transition-colors',
    on ? 'bg-accent-soft text-accent-deep' : 'text-body hover:bg-surface-3',
  );
  return (
    <section className="border-b border-line px-2 py-3.5">
      <div className="mb-1.5 flex items-center justify-between px-2">
        <span className={LABEL}>키별 불일치</span>
        {pair && <span className="flex items-center gap-1"><SideTag side="A" /><SideTag side="B" /></span>}
      </div>
      <button type="button" onClick={() => onChange(null)} className={row(value == null)}>
        <span className={cn('text-[13px]', value == null && 'font-semibold')}>모든 케이스</span>
        <span />
        <span className="text-right"><span className={COUNT_PILL}>{items.length}</span></span>
      </button>
      {shown.map(([path, [a, b]]) => (
        <button
          key={path}
          type="button"
          aria-pressed={value === path}
          onClick={() => onChange(value === path ? null : path)}
          className={row(value === path)}
          title={path}
        >
          <span className={cn('truncate font-mono text-xs', value === path ? 'font-semibold' : 'text-ink')}>{path}</span>
          <span className="grid gap-0.5">
            <span className="h-1 overflow-hidden rounded-full bg-surface-3">
              <span className="block h-full bg-bad-vivid" style={{ width: `${(a / max) * 100}%` }} />
            </span>
            {pair && (
              <span className="h-1 overflow-hidden rounded-full bg-surface-3">
                <span className="block h-full bg-accent" style={{ width: `${(b / max) * 100}%` }} />
              </span>
            )}
          </span>
          <span className="whitespace-nowrap text-right text-xs font-semibold tabular-nums text-bad">
            {a}
            {pair && <> · <span className="text-accent">{b}</span></>}
          </span>
        </button>
      ))}
      {rows.length > KEY_ROWS && (
        <button type="button" onClick={() => setMore((v) => !v)} className="mt-1 rounded-[6px] px-2 py-1 text-xs text-muted transition-colors hover:bg-surface-3 hover:text-ink">
          {more ? '접기' : `${rows.length - KEY_ROWS}개 더`}
        </button>
      )}
    </section>
  );
}

/** 폴더별 케이스 목록 — 다른 탭의 왼쪽 나무와 같은 모양. 폴더가 하나뿐이면(또는 모르면) 머리 없이 평평하게. */
function CaseTree({
  items, pair, cur, onPick,
}: { items: Item[]; pair: boolean; cur: Item | null; onPick: (key: string) => void }) {
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const groups = useMemo(() => {
    const m = new Map<string, Item[]>();
    for (const it of items) {
      const g = it.folder ?? '';
      const list = m.get(g);
      if (list) list.push(it);
      else m.set(g, [it]);
    }
    return [...m.entries()];
  }, [items]);
  const flat = groups.length < 2;
  const bad = (list: Item[], side: 'a' | 'b') => list.filter((it) => verdictOf(it[side]) === 'bad').length;

  const row = (it: Item) => {
    const on = cur?.key === it.key;
    return (
      <button key={it.key} type="button" onClick={() => onPick(it.key)} aria-current={on} className={treeItemCls(on)}>
        <span className="flex shrink-0 gap-[3px]">
          <Dot v={verdictOf(it.a)} title={pair ? 'A' : undefined} />
          {pair && <Dot v={verdictOf(it.b)} title="B" />}
        </span>
        <span className={cn('w-5 shrink-0 font-mono text-[11px] tabular-nums', on ? 'text-accent-deep' : 'text-muted-soft')}>{String(it.no).padStart(2, '0')}</span>
        <span className="min-w-0 flex-1 truncate">{it.q}</span>
        {!pair && it.a?.passed && <span className="shrink-0 text-[11px] font-medium text-ok">통과</span>}
      </button>
    );
  };

  return (
    <section className="px-2 pb-3 pt-3.5">
      <div className="mb-1.5 flex items-center gap-2 px-2">
        <span className={LABEL}>케이스</span>
        <span className={COUNT_PILL}>{items.length}</span>
      </div>
      {!items.length ? (
        <p className="px-2 py-6 text-center text-xs text-muted">이 키가 어긋난 케이스가 없습니다</p>
      ) : flat ? (
        <div className="space-y-px">{items.map(row)}</div>
      ) : (
        groups.map(([g, list]) => {
          const open = !closed.has(g);
          const nA = bad(list, 'a');
          const nB = bad(list, 'b');
          return (
            <div key={g || '—'} className="mb-0.5">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setClosed((c) => { const n = new Set(c); if (n.has(g)) n.delete(g); else n.add(g); return n; })}
                className="flex w-full items-center gap-1.5 rounded-[6px] px-2 py-1.5 text-left text-[13px] font-semibold text-ink transition-colors hover:bg-surface-2"
              >
                <Chevron open={open} />
                <span className="min-w-0 flex-1 truncate">{g ? folderLabel(g) : '폴더 모름'}</span>
                <span className="whitespace-nowrap text-xs font-normal tabular-nums text-muted">
                  {pair ? (
                    <>
                      <span className={cn(nA > 0 && 'font-semibold text-bad')}>{nA}</span>
                      {' · '}
                      <span className={cn(nB > 0 && 'font-semibold text-bad')}>{nB}</span>
                      {' / '}{list.length}
                    </>
                  ) : (
                    <>{nA > 0 && <><span className="font-semibold text-bad">{nA}</span> / </>}{list.length}</>
                  )}
                </span>
              </button>
              {open && <div className={TREE_CHILDREN}>{list.map(row)}</div>}
            </div>
          );
        })
      )}
    </section>
  );
}

/** 정답 일치를 센다 — 판정이 난(또는 사람이 통과시킨) 케이스만 분모에 든다. */
function tally(rows: Row[]) {
  const judged = rows.filter((r) => r.exact_match != null || r.passed);
  return { hit: judged.filter((r) => r.passed || r.exact_match === 1).length, judged: judged.length };
}

/** 상태줄 한 줄짜리 소요시간. 한 쌍이면 A · B · 전체 순서 — 결과 머리의 소요 표시와 같다. */
function spanText(runs: RagasRunDetail[]): string {
  const f = (ms: number | null) => (ms == null ? '—' : fmtDuration(ms));
  if (runs.length === 2) return `A ${f(runSpanMs(runs[0]))} · B ${f(runSpanMs(runs[1]))} · 전체 ${f(runSpanMs(...runs))}`;
  return `소요 ${f(runSpanMs(...runs))}`;
}

// ---- 가운데 칸 ---------------------------------------------------------------

/** 가운데 칸 제목줄: 지금 보는 케이스 · 어긋난 키 수 · 앞뒤 이동. */
function CaseHead({ cur, idx, count, step, pair }: { cur: Item; idx: number; count: number; step: (d: number) => void; pair: boolean }) {
  const failChip = (s: Set<string>, side?: 'A' | 'B') =>
    s.size ? (
      <span key={side ?? 'x'} className="inline-flex items-center gap-1 rounded-full border border-bad-line bg-bad-soft py-px pl-1 pr-2 text-[11.5px] font-semibold text-bad">
        {side ? <SideTag side={side} /> : <span className="ml-1" />}
        키 {s.size}개 다름
      </span>
    ) : null;
  const arrow = (d: 'up' | 'down') => (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
      <path d={d === 'up' ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'} />
    </svg>
  );
  return (
    <PaneHeader
      title={<>케이스 <span className="tabular-nums text-muted">#{String(cur.no).padStart(2, '0')}</span></>}
      count={cur.folder ? folderLabel(cur.folder) : undefined}
      actions={
        <>
          {pair ? [failChip(cur.failA, 'A'), failChip(cur.failB, 'B')] : failChip(cur.failA)}
          <span className="ml-1 text-xs tabular-nums text-muted">{idx + 1} / {count}</span>
          <Button variant="secondary" size="sm" className="!px-2" disabled={idx <= 0} onClick={() => step(-1)} aria-label="이전 케이스" title="이전 케이스 (↑)">{arrow('up')}</Button>
          <Button variant="secondary" size="sm" className="!px-2" disabled={idx >= count - 1} onClick={() => step(1)} aria-label="다음 케이스" title="다음 케이스 (↓)">{arrow('down')}</Button>
        </>
      }
    />
  );
}

// ---- 실행 조건 칸 --------------------------------------------------------------

function FormBlock({ label, children, className }: { label?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('space-y-2 border-b border-line px-4 py-4', className)}>
      {label && <div className={LABEL}>{label}</div>}
      {children}
    </section>
  );
}

function RunButton({
  running, cancelling, disabled, onRun, onCancel, children,
}: { running: boolean; cancelling: boolean; disabled: boolean; onRun: () => void; onCancel: () => void; children: ReactNode }) {
  return (
    <Button
      size="lg"
      variant={running ? 'secondary' : 'primary'}
      className="w-full whitespace-nowrap"
      disabled={running ? cancelling : disabled}
      onClick={running ? onCancel : onRun}
    >
      {running ? (cancelling ? '취소 중…' : '취소') : children}
    </Button>
  );
}

function ScoreBlock({ scoreOn, setScoreOn, metrics, setMetrics }: {
  scoreOn: boolean;
  setScoreOn: (v: boolean) => void;
  metrics: string[];
  setMetrics: (f: (cur: string[]) => string[]) => void;
}) {
  return (
    <FormBlock label="채점">
      <div className="flex flex-wrap items-center gap-2">
        <ScoreToggle on={scoreOn} onChange={setScoreOn} />
        {scoreOn && metrics.length === 0 && <span className="text-caption text-bad">하나 이상</span>}
      </div>
      {scoreOn && <EvalOptions metrics={metrics} setMetrics={setMetrics} />}
    </FormBlock>
  );
}

function ManualFields({ message, setMessage, expected, setExpected, wantsExpected, placeholder }: {
  message: string; setMessage: (v: string) => void; expected: string; setExpected: (v: string) => void; wantsExpected: boolean; placeholder: string;
}) {
  return (
    <div className="space-y-1.5">
      <Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={4} placeholder={placeholder} className="w-full text-sm" />
      {wantsExpected && (
        <Textarea value={expected} onChange={(e) => setExpected(e.target.value)} rows={3} placeholder="기대 정답" className="w-full text-sm" />
      )}
    </div>
  );
}

// ---- 틀 ---------------------------------------------------------------------

/** 실행 화면의 틀: 왼쪽 실행 조건 → 가운데 고른 케이스 → 오른쪽 결과. 조건을 정해
 * 돌리면 결과가 오른쪽에 쌓이고, 거기서 고른 케이스가 가운데에 펼쳐진다. */
function Frame({ id, form, head, center, results, status }: { id: string; form: ReactNode; head: ReactNode; center: ReactNode; results: ReactNode; status: ReactNode }) {
  return (
    <Panes
      left={form}
      center={<>{head}<PaneBody className="px-6 py-5">{center}</PaneBody></>}
      right={results}
      footer={status}
      leftW={384}
      rightW={364}
      storageKey={id}
    />
  );
}

/** 결과 칸 위쪽의 한 덩어리 — 다른 탭의 옆 칸과 같은 조각. */
const Block = PaneSection;

/** 무엇에 보냈나 — 부른 API 가 제목, 바꿔 보낸 것(노드 · 버전 · 모델)이 그 아래. */
function TargetBlock({ api, apiHint, change, changeHint }: { api: ReactNode; apiHint?: string | null; change?: ReactNode; changeHint?: string | null }) {
  return (
    <Block label="대상">
      <div className="truncate text-[15px] font-semibold leading-snug text-ink" title={apiHint ?? undefined}>{api}</div>
      {change && <div className="truncate text-[13px] text-body" title={changeHint ?? undefined}>{change}</div>}
    </Block>
  );
}

const pctOf = (hit: number, judged: number) => (judged ? Math.round((hit / judged) * 100) : 0);

/** 맞은 몫(초록)과 틀린 몫(옅은 빨강)을 한 막대로. */
function HitBar({ hit, judged }: { hit: number; judged: number }) {
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-bad-soft2" role="img" aria-label={`${judged}건 중 ${hit}건 일치`}>
      <div className="h-full rounded-full bg-ok-vivid transition-[width]" style={{ width: `${pctOf(hit, judged)}%` }} />
    </div>
  );
}

function SingleScore({ hit, judged, total, manualPass, mean }: { hit: number; judged: number; total: number; manualPass: number; mean: number | null }) {
  const miss = judged - hit;
  const unjudged = total - judged;
  return (
    <>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[30px] font-bold leading-none tracking-[-0.6px] text-ink tabular-nums">
          {hit}<span className="text-[15px] font-medium tracking-normal text-muted"> / {judged}</span>
        </span>
        <span className="text-[17px] font-semibold tabular-nums text-ink">{pctOf(hit, judged)}%</span>
      </div>
      <HitBar hit={hit} judged={judged} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums">
        <span className="inline-flex items-center gap-1.5 text-body"><Dot v="ok" />일치 {hit}</span>
        <span className={cn('inline-flex items-center gap-1.5', miss ? 'font-semibold text-bad' : 'text-muted')}><Dot v="bad" />불일치 {miss}</span>
        {unjudged > 0 && <span className="inline-flex items-center gap-1.5 text-muted"><Dot v="none" />미판정 {unjudged}</span>}
        {manualPass > 0 && <span className="text-muted">수동 통과 {manualPass} 포함</span>}
      </div>
      {mean != null && (
        <div className="flex items-baseline justify-between border-t border-line pt-2 text-[13px]">
          <span className="text-muted">RAGAS 평균</span>
          <span className="font-semibold tabular-nums text-ink">{fmt3(mean)}</span>
        </div>
      )}
    </>
  );
}

type Tally = { hit: number; judged: number };

function PairScore({ a, b, nameA, nameB }: { a: Tally; b: Tally; nameA: string; nameB: string }) {
  const d = b.hit - a.hit;
  const side = (tag: 'A' | 'B', name: string, t: Tally) => (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <SideTag side={tag} />
        <span className="min-w-0 flex-1 truncate text-[13px] text-body" title={name}>{name}</span>
        <span className="text-[15px] font-bold tabular-nums text-ink">{t.hit}<span className="text-xs font-medium text-muted"> / {t.judged}</span></span>
        <span className="w-9 text-right text-xs font-semibold tabular-nums text-muted">{pctOf(t.hit, t.judged)}%</span>
      </div>
      <HitBar hit={t.hit} judged={t.judged} />
    </div>
  );
  return (
    <>
      {side('A', nameA, a)}
      {side('B', nameB, b)}
      <div className="flex items-baseline justify-between border-t border-line pt-2 text-[13px]">
        <span className="text-muted">B − A</span>
        <span className={cn('font-bold tabular-nums', d > 0 ? 'text-ok' : d < 0 ? 'text-bad' : 'text-muted')}>
          {d > 0 ? `+${d}` : d}건
        </span>
      </div>
    </>
  );
}

/** 상세(RagasRunDetail)를 제목 조각이 읽는 모양으로. 목록 전용 칸은 여기서 채운다. */
function titleFields(d: RagasRunDetail, datasetNm: string | undefined): RunTitleFields {
  return { ...d, dataset_nm: datasetNm ?? null, case_count: d.results.length, first_question: null, is_manual: false };
}

/** 실행 조건 — 어떤 데이터를 얼마나, 무엇으로 채점했나. */
function ConditionBlock({ d, datasetNm }: { d: RagasRunDetail; datasetNm: string | undefined }) {
  const scope = d.case_type === PICKED_CASES ? '선택한 케이스' : d.case_type ? folderLabel(d.case_type) : '전체';
  return (
    <Block label="조건">
      <MetaList
        rows={[
          ['데이터셋', datasetNm ?? '—'],
          ['범위', <span key="s" className="tabular-nums">{scope} · {d.results.length}건</span>],
          ['채점', metricText(d.metrics)],
          ['실행', <span key="t" className="tabular-nums">{fmtDt(d.created_dt)}</span>],
        ]}
      />
    </Block>
  );
}

function ActionRow({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">{children}</div>;
}

function NoRun({ children }: { children: ReactNode }) {
  return <div className="border-b border-line px-4 py-6 text-center text-sm text-muted">{children}</div>;
}

// ---- Single -----------------------------------------------------------------

export function SingleWorkbench({ active }: { active: boolean }) {
  const s: SingleRun = useSingleRun();
  const running = s.status === 'running';
  useOpenLatest('single', (pick) => { if (pick.kind === 'single') void s.openRecord(pick.run.ragas_run_id); });

  // 보이는 것: 도는 중이면 흘러드는 줄, 아니면 기록.
  const base: RagasRunDetail | null = running ? ({ results: s.live } as RagasRunDetail) : s.detail;
  const rows = base?.results ?? [];
  const folders = useCaseFolders(running ? s.datasetId : s.detail?.dataset_id);
  const items = useMemo(() => singleItems(rows, folders), [rows, folders]);
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => { setKey(null); }, [s.detail?.ragas_run_id]);
  const visible = useMemo(() => (key ? items.filter((it) => it.failA.has(key)) : items), [items, key]);
  const { cur, idx, setSel, step } = useSelection(visible);
  useArrowKeys(active, step);
  // 직접 입력을 부르면 가운데는 그 답으로, 목록에서 케이스를 고르면 다시 케이스로.
  const [view, setView] = useState<'case' | 'manual'>('case');

  const { hit, judged } = tally(rows);
  const mean = s.detail && !running ? runMean(s.detail) : null;
  const manualPass = rows.filter((r) => r.passed).length;
  const datasetNm = (id: number | null | undefined) => s.datasets.find((d) => d.dataset_id === id)?.dataset_nm;
  const settledDs = s.detail ? datasetNm(s.detail.dataset_id) : undefined;
  const t = s.detail && !running ? runTitleParts(titleFields(s.detail, settledDs)) : null;

  const results = (
    <>
      <PaneHeader title="결과" count={rows.length || undefined} />
      <PaneBody>
      {running ? (
        <>
          <TargetBlock api={s.runMeta?.verLabel ?? '실행 중'} change={datasetNm(s.datasetId)} />
          <Block label="진행"><RunProgress rows={s.live} total={s.total} scoreOn={s.scoreOn} metrics={s.runMetrics} /></Block>
        </>
      ) : s.detail && t ? (
        <>
          <TargetBlock api={t.api} apiHint={t.apiHint} change={t.change || runTargetLabel(s.detail)} changeHint={t.changeHint} />
          {judged > 0 ? (
            <Block label="정답 일치"><SingleScore hit={hit} judged={judged} total={rows.length} manualPass={manualPass} mean={mean} /></Block>
          ) : mean != null ? (
            <Block label="RAGAS 평균"><div className="text-[30px] font-bold leading-none tracking-[-0.6px] tabular-nums text-ink">{fmt3(mean)}</div></Block>
          ) : (
            <Block label="결과"><div className="text-sm text-body"><span className="font-semibold tabular-nums text-ink">{rows.length}</span>건 · 채점 없음</div></Block>
          )}
          <ConditionBlock d={s.detail} datasetNm={settledDs} />
          <ActionRow>
            {RUN_TERMINAL.includes(s.detail.status) ? (
              <RerunButton detail={s.detail} />
            ) : (
              <CancelRunButton
                runs={[{ ragas_run_id: s.detail.ragas_run_id, status: s.detail.status }]}
                onDone={() => void s.openRecord(s.detail!.ragas_run_id)}
              />
            )}
          </ActionRow>
        </>
      ) : (
        <NoRun>아직 실행이 없습니다</NoRun>
      )}
      {!running && <KeyFilter items={items} pair={false} value={key} onChange={setKey} />}
      <CaseTree items={visible} pair={false} cur={cur} onPick={(k) => { setSel(k); setView('case'); }} />
      </PaneBody>
    </>
  );

  const manualView = s.source === 'manual' && view === 'manual';
  const head = manualView ? <PaneHeader title="직접 입력" /> : cur && cur.a ? <CaseHead cur={cur} idx={idx} count={visible.length} step={step} pair={false} /> : <PaneHeader title="케이스" />;
  const center = manualView ? (
    <div className="space-y-4">
      {s.callError && <ErrBox msg={s.callError} />}
      {s.callStatus === 'running' && <div className="py-16 text-center"><PendingHint label="외부 API 호출 중…" /></div>}
      {s.callResult && s.callStatus !== 'running' && <DirectCallResult result={s.callResult} message={s.message} expected={s.expected} />}
    </div>
  ) : (
    <div className="space-y-4">
      {s.error && <ErrBox msg={s.error} />}
      {s.detail?.error_msg && !running && <ErrBox msg={s.detail.error_msg} />}
      {cur && cur.a ? (
        <div>
          <div className="overflow-hidden rounded-md border border-line bg-surface shadow-sm">
            <CaseTable
              key={`${cur.key}:${running ? 'live' : s.detail?.ragas_run_id}`}
              detail={{ ...(base as RagasRunDetail), results: [cur.a] }}
              scored={running ? s.scoreOn : undefined}
              rerunning={running ? s.rerunning ?? undefined : undefined}
              defaultAllOpen
              onPassChanged={s.detail && !running ? () => void s.settle(s.detail!.ragas_run_id) : undefined}
            />
          </div>
        </div>
      ) : running ? (
        <div className="py-16 text-center"><PendingHint label="답변 생성 중…" /></div>
      ) : (
        <PaneEmpty icon={s.detail ? 'pickRight' : 'empty'}>{s.detail ? '오른쪽 결과에서 케이스를 고르세요' : '왼쪽에서 조건을 정하고 실행하세요'}</PaneEmpty>
      )}
    </div>
  );

  const form = (
    <>
    <PaneHeader title="실행 조건" />
    <PaneBody>
      <FormBlock label="대상">
        <SegToggle
          value={s.target}
          onChange={s.setTarget}
          options={[
            { id: 'endpoint', label: 'Default', title: '프롬프트도 모델도 건드리지 않고, 고른 Agent 를 지금 상태 그대로 호출합니다' },
            { id: 'model', label: 'Model', title: 'role 별 모델을 바꿔서 실행합니다' },
            { id: 'prompt', label: 'Prompt', title: '고른 프롬프트 버전을 활성화한 뒤 실행합니다', disabled: !PROMPT_TARGET_ENABLED },
          ]}
        />
        {s.target === 'prompt' && (
          <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-1.5">
            <Select variant="chip" value={s.nodeNm} onChange={(e) => s.setNodeNm(e.target.value)} className="!w-full">
              <option value="" disabled>노드</option>
              {s.nodes.map((n) => (<option key={n.node_nm} value={n.node_nm}>{n.node_nm}</option>))}
            </Select>
            <VersionSelect versions={s.versions} value={s.ver} onChange={s.setVer} className="!w-full" placeholder="버전" />
          </div>
        )}
        {s.target === 'model' && (
          <ModelPicker compact roles={s.roles} columns={[{ key: 'a', drafts: s.models, onChange: s.setModels }]} />
        )}
      </FormBlock>

      <FormBlock label="Agent">
        <EndpointSelect endpoints={s.endpoints} value={s.endpointId} onChange={s.setEndpointId} className="!w-full" />
      </FormBlock>

      <FormBlock label="입력">
        <SegToggle value={s.source} onChange={s.setSource} options={[{ id: 'dataset', label: '데이터셋' }, { id: 'manual', label: '직접 입력' }]} />
        {s.source === 'dataset' ? (
          <div className="space-y-1.5">
            <DatasetSelect variant="chip" datasets={s.datasets} value={s.datasetId} onChange={s.setDatasetId} className="!w-full" />
            {s.datasetId != null && (
              <div className="flex items-center gap-1.5">
                <CategorySelect cats={s.folders} value={s.caseType} onChange={s.setCaseType} className="!w-auto min-w-0 flex-1" />
                <Button variant="secondary" size="sm" className="shrink-0" onClick={() => s.setPicking(true)} title="이 데이터셋(폴더)에서 돌릴 케이스만 고릅니다">
                  {s.pickedCases ? `선택 ${s.pickedCases.size}건` : '케이스 선택'}
                </Button>
                {s.pickedCases && (
                  <button type="button" onClick={() => s.setPickedCases(null)} className="shrink-0 text-xs text-muted hover:text-ink" title="선택 해제 — 전체 실행">
                    해제
                  </button>
                )}
              </div>
            )}
            <div className="flex flex-wrap"><DatasetPurposeLine datasets={s.datasets} datasetId={s.datasetId} /></div>
          </div>
        ) : (
          <ManualFields
            message={s.message} setMessage={s.setMessage} expected={s.expected} setExpected={s.setExpected}
            wantsExpected={s.wantsExpected} placeholder="메시지 *"
          />
        )}
      </FormBlock>

      <ScoreBlock scoreOn={s.scoreOn} setScoreOn={s.setScoreOn} metrics={s.metrics} setMetrics={s.setMetrics} />


      {s.picking && s.datasetId != null && (
        <CasePickerModal
          datasetId={s.datasetId}
          caseType={s.caseType}
          value={s.pickedCases}
          onClose={() => s.setPicking(false)}
          onApply={s.setPickedCases}
        />
      )}
    </PaneBody>
    <div className="shrink-0 space-y-1.5 border-t border-line bg-surface px-4 py-3">
      {s.source === 'dataset' ? (
        <RunButton running={running} cancelling={s.cancelling} disabled={!s.canRun} onRun={s.run} onCancel={s.cancel}>
          <PlayIcon />
          {s.data.count != null ? `${s.data.count}건 실행` : '실행'}
        </RunButton>
      ) : (
        <Button size="lg" className="w-full" disabled={!s.canCall} onClick={() => { setView('manual'); void s.call(); }}>
          {s.callStatus === 'running' ? '호출 중…' : '호출'}
        </Button>
      )}
      {s.modelErr && <p className="text-caption text-bad">{s.modelErr}</p>}
    </div>
    </>
  );

  const status = (
    <>
      <StatusPill status={manualView ? s.callStatus : s.status} />
      {s.detail && !running && (
        <>
          <span className="font-mono">{fmtDt(s.detail.created_dt)}</span>
          <span>{spanText([s.detail])}</span>
          <span className="ml-auto">Engine {s.detail.engine ?? '—'} · {s.detail.results.length}건</span>
        </>
      )}
    </>
  );

  return <Frame id="single" form={form} head={head} center={center} results={results} status={status} />;
}

// ---- Pair -------------------------------------------------------------------

export function PairWorkbench({ active }: { active: boolean }) {
  const c: CompareRun = useCompareRun();
  const running = c.status === 'running';
  useOpenLatest('compare', (pick) => { if (pick.kind === 'compare') void c.openPair(pick.a.ragas_run_id, pick.b.ragas_run_id); });

  const settled = !running && c.detailA && c.detailB ? { a: c.detailA, b: c.detailB } : null;
  const baseA: RagasRunDetail | null = running ? ({ results: c.liveA } as RagasRunDetail) : c.detailA;
  const baseB: RagasRunDetail | null = running ? ({ results: c.liveB } as RagasRunDetail) : c.detailB;
  const aRows = baseA?.results ?? [];
  const bRows = baseB?.results ?? [];
  const folders = useCaseFolders(running ? c.datasetId : c.detailA?.dataset_id);
  const items = useMemo(() => pairItems(aRows, bRows, folders), [aRows, bRows, folders]);
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => { setKey(null); }, [c.detailA?.ragas_run_id]);
  const visible = useMemo(() => (key ? items.filter((it) => it.failA.has(key) || it.failB.has(key)) : items), [items, key]);
  const { cur, idx, setSel, step } = useSelection(visible);
  useArrowKeys(active, step);
  const [view, setView] = useState<'case' | 'manual'>('case');

  // 사이드 이름: 도는 중이면 폼이 띄운 이름, 기록이면 실행이 스스로 말하는 이름.
  const nameA = settled ? compareSideLabel(settled.a) : c.dispLabel(c.labA);
  const nameB = settled ? compareSideLabel(settled.b) : c.dispLabel(c.labB);
  const ta = tally(aRows);
  const tb = tally(bRows);
  const judged = Math.max(ta.judged, tb.judged);
  const datasetNm = (id: number | null | undefined) => c.datasets.find((d) => d.dataset_id === id)?.dataset_nm;
  const pairDs = datasetNm(settled?.a.dataset_id ?? c.datasetId);
  const pt = settled ? runTitleParts(titleFields(settled.a, pairDs), titleFields(settled.b, pairDs)) : null;

  const results = (
    <>
      <PaneHeader title="결과" count={items.length || undefined} />
      <PaneBody>
      {running ? (
        <>
          <TargetBlock api={<>{nameA} <span className="font-normal text-muted">vs</span> {nameB}</>} change={pairDs} />
          <Block label="진행">
            <div className="space-y-2">
              {([['A', c.liveA], ['B', c.liveB]] as const).map(([side, live]) => (
                <div key={side} className="flex items-start gap-2">
                  <SideTag side={side} />
                  <div className="min-w-0 flex-1"><RunProgress rows={[...live]} total={c.total} scoreOn={c.scoreOn} metrics={c.runMetrics} /></div>
                </div>
              ))}
            </div>
          </Block>
        </>
      ) : settled && pt ? (
        <>
          <TargetBlock api={pt.api} apiHint={pt.apiHint} change={pt.change} changeHint={pt.changeHint} />
          {judged > 0 ? (
            <Block label="정답 일치"><PairScore a={ta} b={tb} nameA={nameA} nameB={nameB} /></Block>
          ) : (
            <Block label="RAGAS 평균">
              <div className="text-[24px] font-bold leading-none tabular-nums text-ink">
                {fmt3(runMean(settled.a))} <span className="text-[15px] font-medium text-muted">→</span> <span className="text-accent">{fmt3(runMean(settled.b))}</span>
              </div>
              <div className="text-xs"><CompareVerdict detailA={settled.a} detailB={settled.b} /></div>
            </Block>
          )}
          <ConditionBlock d={settled.a} datasetNm={pairDs} />
          <ActionRow>
            {RUN_TERMINAL.includes(settled.a.status) && RUN_TERMINAL.includes(settled.b.status) ? (
              <RerunButton detail={settled.a} detailB={settled.b} />
            ) : (
              <CancelRunButton
                runs={[
                  { ragas_run_id: settled.a.ragas_run_id, status: settled.a.status },
                  { ragas_run_id: settled.b.ragas_run_id, status: settled.b.status },
                ]}
                onDone={c.reloadPair}
              />
            )}
          </ActionRow>
        </>
      ) : (
        <NoRun>아직 비교가 없습니다</NoRun>
      )}
      {!running && <KeyFilter items={items} pair value={key} onChange={setKey} />}
      <CaseTree items={visible} pair cur={cur} onPick={(k) => { setSel(k); setView('case'); }} />
      </PaneBody>
    </>
  );

  const manualView = c.source === 'manual' && view === 'manual';
  const head = manualView ? <PaneHeader title="직접 입력" /> : cur && baseA && baseB ? <CaseHead cur={cur} idx={idx} count={visible.length} step={step} pair /> : <PaneHeader title="케이스" />;
  const center = manualView ? (
    <div className="space-y-4">
      {c.callError && <ErrBox msg={c.callError} />}
      {c.callStatus === 'running' && <div className="py-16 text-center"><PendingHint label="A · B 순차 호출 중…" /></div>}
      {c.ab && c.callStatus !== 'running' && (
        <div className="overflow-hidden rounded-md border border-line bg-surface shadow-sm">
          <CaseCompareTable
            detailA={manualDetail(c.ab.a, c.ab.question, c.ab.gt)}
            detailB={manualDetail(c.ab.b, c.ab.question, c.ab.gt)}
            labelA={c.dispLabel(c.labA)}
            labelB={c.dispLabel(c.labB)}
            scored={c.scoreOn}
            defaultAllOpen
          />
        </div>
      )}
    </div>
  ) : (
    <div className="space-y-4">
      {c.error && <ErrBox msg={c.error} />}
      {cur && baseA && baseB ? (
        <div>
          <div className="overflow-hidden rounded-md border border-line bg-surface shadow-sm">
            <CaseCompareTable
              key={`${cur.key}:${running ? 'live' : settled?.a.ragas_run_id}`}
              detailA={{ ...baseA, results: cur.a ? [cur.a] : [] }}
              detailB={{ ...baseB, results: cur.b ? [cur.b] : [] }}
              labelA={running ? nameA : undefined}
              labelB={running ? nameB : undefined}
              scored={running ? c.scoreOn : undefined}
              rerunning={running ? c.rerunning ?? undefined : undefined}
              defaultAllOpen
              onPassChanged={settled ? () => void c.reloadPair() : undefined}
            />
          </div>
        </div>
      ) : running ? (
        <div className="py-16 text-center"><PendingHint label="답변 생성 중…" /></div>
      ) : (
        <PaneEmpty icon={settled ? 'pickRight' : 'empty'}>{settled ? '오른쪽 결과에서 케이스를 고르세요' : '왼쪽에서 A · B 를 정하고 실행하세요'}</PaneEmpty>
      )}
    </div>
  );

  const form = (
    <>
    <PaneHeader title="실행 조건" />
    <PaneBody>
      <FormBlock label="A · B 로 가를 것">
        <SegToggle
          value={c.mode}
          onChange={c.setMode}
          options={[
            { id: 'endpoint', label: 'Default', title: '프롬프트도 모델도 건드리지 않고, 두 Agent 를 지금 상태 그대로 호출합니다' },
            { id: 'model', label: 'Model', title: '같은 Agent 에서 role 별 모델만 A · B 로 바꿉니다' },
            { id: 'version', label: 'Prompt', title: '같은 노드의 두 프롬프트 버전을 차례로 활성화해 비교합니다', disabled: !PROMPT_TARGET_ENABLED },
          ]}
        />
        {c.mode === 'model' && (
          <ModelPicker
            compact
            roles={c.roles}
            columns={[
              { key: 'a', label: 'A', drafts: c.modelsA, onChange: c.setModelsA },
              { key: 'b', label: 'B', drafts: c.modelsB, onChange: c.setModelsB },
            ]}
          />
        )}
      </FormBlock>

      <FormBlock label={<>Agent{c.sameSides && c.mode !== 'model' && <span className="ml-2 text-bad">A ≠ B</span>}</>}>
        {c.mode === 'endpoint' ? (
          <div className="grid grid-cols-[16px_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5">
            <SideTag side="A" />
            <EndpointSelect endpoints={c.endpoints} value={c.epA} onChange={c.setEpA} className="!w-full" />
            <SideTag side="B" />
            <EndpointSelect endpoints={c.endpoints} value={c.epB} onChange={c.setEpB} className="!w-full" />
          </div>
        ) : (
          <>
            <EndpointSelect endpoints={c.endpoints} value={c.epA} onChange={c.setEpA} className="!w-full" />
            {c.mode === 'version' && (
              <div className="grid grid-cols-[minmax(0,1fr)_72px_72px] gap-1.5">
                <Select variant="chip" value={c.nodeNm ?? ''} onChange={(e) => c.setNodeNm(e.target.value)} className="!w-full">
                  <option value="" disabled>노드</option>
                  {c.nodes.map((n) => (<option key={n.node_nm} value={n.node_nm}>{n.node_nm}</option>))}
                </Select>
                <VersionSelect versions={c.versions} value={c.verA} onChange={c.setVerA} className="!w-full" placeholder="A" />
                <VersionSelect versions={c.versions} value={c.verB} onChange={c.setVerB} className="!w-full" placeholder="B" />
              </div>
            )}
          </>
        )}
      </FormBlock>

      <FormBlock label="입력">
        <SegToggle value={c.source} onChange={c.setSource} options={[{ id: 'dataset', label: '데이터셋' }, { id: 'manual', label: '직접 입력' }]} />
        {c.source === 'dataset' ? (
          <div className="space-y-1.5">
            <DatasetSelect variant="chip" datasets={c.datasets} value={c.datasetId} onChange={c.setDatasetId} className="!w-full" />
            <CategorySelect cats={c.folders} value={c.caseType} onChange={c.setCaseType} className="!w-full" />
            <div className="flex flex-wrap"><DatasetPurposeLine datasets={c.datasets} datasetId={c.datasetId} /></div>
          </div>
        ) : (
          <ManualFields
            message={c.message} setMessage={c.setMessage} expected={c.expected} setExpected={c.setExpected}
            wantsExpected={c.wantsExpected} placeholder="메시지 * (A · B 공통)"
          />
        )}
      </FormBlock>

      <ScoreBlock scoreOn={c.scoreOn} setScoreOn={c.setScoreOn} metrics={c.metrics} setMetrics={c.setMetrics} />

    </PaneBody>
    <div className="shrink-0 space-y-1.5 border-t border-line bg-surface px-4 py-3">
      {c.source === 'dataset' ? (
        <RunButton running={running} cancelling={c.cancelling} disabled={!c.canRun} onRun={() => void c.run()} onCancel={() => void c.cancel()}>
          <PlayIcon />
          {c.data.count != null ? `${c.data.count}건 × A · B 실행` : 'A · B 실행'}
        </RunButton>
      ) : (
        <Button size="lg" className="w-full" disabled={!c.canCall} onClick={() => { setView('manual'); void c.callAb(); }}>
          {c.callStatus === 'running' ? '호출 중…' : 'A · B 호출'}
        </Button>
      )}
      {c.modelErr && <p className="text-caption text-bad">{c.modelErr}</p>}
    </div>
    </>
  );

  const status = (
    <>
      <StatusPill status={manualView ? c.callStatus : c.status} />
      {settled && (
        <>
          <span className="font-mono">{fmtDt(settled.a.created_dt)}</span>
          <span>{spanText([settled.a, settled.b])}</span>
          <span className="ml-auto">Engine {settled.a.engine ?? '—'} · {items.length}건</span>
        </>
      )}
    </>
  );

  return <Frame id="pair" form={form} head={head} center={center} results={results} status={status} />;
}
