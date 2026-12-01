'use client';

// Records 를 워크벤치 배치로: 기록 목록 | 고른 기록의 결과 | 실행 당시 조건.
// 목록을 읽고 거르고 지우는 길은 기존 화면과 같은 훅(useRecordsList)이고, 가운데
// 결과는 기존 상세 화면(RagasRunDetailView · AbCompareView)을 그대로 쓴다.

import { useEffect } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Field';
import { cn } from '@/lib/cn';
import { formatModelPair, formatModelSnapshot } from '@/lib/modelSnapshot';
import { PICKED_CASES, type RagasRunSummary } from '@/lib/types';
import {
  API_BASE, AbCompareView, RagasRunDetailView, RUN_TYPE_FILTERS, StatusText, groupType, pct, useRecordsList, type RunGroup,
} from '@/components/ragas/RecordsPanel';
import {
  DownloadIcon, ErrBox, fmt2, fmtDt, folderLabel, runMean, RunDurationTag, runTitleParts, SegToggle, TrashIcon, UNSCORED_LABEL, useArmed,
} from '@/components/ragas/shared';
import { COUNT_PILL, MetaList, PaneBody, PaneEmpty, PaneHeader, PaneSection, Panes, rowCls } from './Panes';

const METRIC_NAME: Record<string, string> = { exact_match: '정답 일치' };

/** METRIC_CTN 원문 → 사람이 읽는 목록. '[]' 는 채점하지 않은 실행. */
export function metricText(raw: string | null): string {
  if (!raw) return '—';
  try {
    const list = JSON.parse(raw);
    if (Array.isArray(list)) return list.length ? list.map((m) => METRIC_NAME[m] ?? m).join(', ') : UNSCORED_LABEL;
  } catch { /* 원문 그대로 */ }
  return raw;
}

/** 목록 오른쪽 점수 — 정답 일치가 있으면 그 비율, 없으면 RAGAS 평균. */
function scoreOf(r: RagasRunSummary): string | null {
  if (r.exact_match != null) return pct(r.exact_match);
  const m = runMean(r);
  return m != null ? fmt2(m) : null;
}

const keyOf = (g: RunGroup) => (g.kind === 'single' ? `s_${g.run.ragas_run_id}` : `ab_${g.groupId}`);

function RecordRow({ g, on, onPick }: { g: RunGroup; on: boolean; onPick: () => void }) {
  const head = g.kind === 'single' ? g.run : g.a;
  const t = g.kind === 'single' ? runTitleParts(g.run) : runTitleParts(g.a, g.b);
  const sa = scoreOf(head);
  const sb = g.kind === 'ab' ? scoreOf(g.b) : null;
  const bad = head.status !== 'DONE' || (g.kind === 'ab' && g.b.status !== 'DONE');
  return (
    <button type="button" onClick={onPick} className={cn(rowCls(on), 'grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1 border-b border-line px-4 py-3')}>
      <span className={cn('truncate text-[14px] text-ink', on ? 'font-semibold' : 'font-medium')} title={t.apiHint ?? t.api}>{t.api}</span>
      <span className="text-right text-[15px] font-bold tabular-nums text-ink">
        {g.kind === 'ab' ? (
          <>{sa ?? '—'}<span className="text-[12px] font-normal text-muted-soft"> → </span><span className="text-accent">{sb ?? '—'}</span></>
        ) : (
          sa ?? <span className="text-xs font-normal text-muted-soft">{t.unscored ? UNSCORED_LABEL : '—'}</span>
        )}
      </span>
      <span className="col-span-2 truncate text-[12.5px] text-body" title={t.changeHint ?? t.change}>
        {[t.change, [t.scope, t.count].filter(Boolean).join(' ')].filter(Boolean).join(' · ')}
      </span>
      <span className="col-span-2 flex items-center gap-2 text-[11.5px]">
        <span className="rounded-[4px] bg-surface-3 px-1.5 py-px font-medium text-muted">{g.kind === 'ab' ? 'Pair' : 'Single'}</span>
        {bad && <StatusText s={g.kind === 'ab' && g.a.status !== g.b.status ? `${g.a.status}/${g.b.status}` : head.status} />}
        <span className="ml-auto tabular-nums text-muted-soft">{fmtDt(head.created_dt)}</span>
      </span>
    </button>
  );
}

export default function RecordsWorkbench() {
  const r = useRecordsList();
  const { groups, paged, selectedGroup, setSelectedKey, curPage, pageCount, setPage } = r;

  // 고른 것이 없으면 맨 위 기록을 연다 — 빈 가운데 칸보다 방금 돌린 실행이 낫다.
  useEffect(() => {
    if (!selectedGroup && paged[0]) setSelectedKey(keyOf(paged[0]));
  }, [selectedGroup, paged, setSelectedKey]);

  const left = (
    <>
      <PaneHeader title="실행 기록" count={groups.length} actions={<Button variant="secondary" size="sm" onClick={r.reload}>새로고침</Button>} />
      <div className="shrink-0 space-y-2 border-b border-line px-4 py-2.5">
        <SegToggle value={r.filter} onChange={r.setFilter} options={RUN_TYPE_FILTERS} />
        <Input value={r.query} onChange={(e) => r.setQuery(e.target.value)} placeholder="노드 · 데이터셋 · 모델 · 질문 검색" className="h-8 w-full text-xs" />
        <div className="flex items-center gap-1 text-xs text-muted">
          <span className="mr-1">정렬</span>
          {([['created', '실행 시각'], ['avg', '점수']] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => r.toggleSort(k)}
              className={cn('rounded-[6px] px-2 py-0.5 transition-colors', r.sort.key === k ? 'bg-surface-3 font-semibold text-ink' : 'hover:text-ink')}
            >
              {label}{r.sort.key === k && (r.sort.dir === 'desc' ? ' ↓' : ' ↑')}
            </button>
          ))}
        </div>
      </div>
      <PaneBody>
        {r.delErr && <div className="p-3"><ErrBox msg={r.delErr} /></div>}
        {paged.map((g) => (
          <RecordRow key={keyOf(g)} g={g} on={selectedGroup != null && keyOf(selectedGroup) === keyOf(g)} onPick={() => setSelectedKey(keyOf(g))} />
        ))}
        {groups.length === 0 && <PaneEmpty icon={r.query ? 'search' : 'empty'}>{r.query ? '검색 결과가 없습니다' : '아직 실행 기록이 없습니다'}</PaneEmpty>}
      </PaneBody>
      {pageCount > 1 && (
        <div className="flex shrink-0 items-center justify-between border-t border-line px-4 py-2 text-xs text-muted">
          <Button variant="secondary" size="sm" disabled={curPage === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>이전</Button>
          <span className="tabular-nums">{curPage + 1} / {pageCount}</span>
          <Button variant="secondary" size="sm" disabled={curPage >= pageCount - 1} onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}>다음</Button>
        </div>
      )}
    </>
  );

  const g = selectedGroup;
  const csvHref = g
    ? g.kind === 'single'
      ? `${API_BASE}/ragas-runs/${g.run.ragas_run_id}/export?fmt=csv`
      : `${API_BASE}/ragas-runs/ab/${g.groupId}/export?fmt=csv`
    : '';
  const remove = () => {
    if (!g) return;
    if (g.kind === 'single') void r.del(g.run.ragas_run_id);
    else void r.delPair([g.a.ragas_run_id, g.b.ragas_run_id], g.groupId);
  };

  const center = g ? (
    <>
      <PaneHeader
        className="bg-surface"
        title={(() => { const t = g.kind === 'single' ? runTitleParts(g.run) : runTitleParts(g.a, g.b); return t.api; })()}
        count={g.kind === 'single' ? `#${g.run.ragas_run_id}` : `#${g.a.ragas_run_id} · #${g.b.ragas_run_id}`}
        actions={
          <>
            <Button variant="secondary" size="sm" disabled={r.selectedIndex <= 0} onClick={r.handlePrevGroup} title="이전 기록">이전</Button>
            <Button variant="secondary" size="sm" disabled={r.selectedIndex >= groups.length - 1} onClick={r.handleNextGroup} title="다음 기록">다음</Button>
            <a href={csvHref} className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line-strong bg-surface px-3.5 text-[13px] font-medium text-ink transition hover:bg-surface-3">
              <DownloadIcon /> CSV
            </a>
            <RecordDelete pair={g.kind === 'ab'} onConfirm={remove} />
          </>
        }
      />
      <PaneBody className="space-y-4 px-6 py-5">
        {g.kind === 'single' ? (
          <RagasRunDetailView key={g.run.ragas_run_id} ragasId={g.run.ragas_run_id} manual={g.run.is_manual} />
        ) : (
          <AbCompareView key={g.groupId} aId={g.a.ragas_run_id} bId={g.b.ragas_run_id} manual={g.a.is_manual} />
        )}
      </PaneBody>
    </>
  ) : (
    <PaneEmpty icon="pick">왼쪽에서 기록을 고르세요</PaneEmpty>
  );

  const right = (
    <>
      <PaneHeader title="실행 당시 조건" />
      <PaneBody>{g && <Conditions g={g} />}</PaneBody>
    </>
  );

  return <Panes left={left} center={center} right={right} leftW={320} rightW={300} storageKey="records" />;
}

/** 기록 삭제 — 빨간 휴지통 하나. 한 번 누르면 '삭제 확인' 으로 바뀌고(4초), 그때 누르면 지운다. */
function RecordDelete({ pair, onConfirm }: { pair: boolean; onConfirm: () => void }) {
  const [armed, setArmed] = useArmed();
  const title = pair ? '이 비교 기록 삭제' : '이 기록 삭제';
  return (
    <button
      type="button"
      title={armed ? '한 번 더 누르면 삭제됩니다' : title}
      aria-label={armed ? '삭제 확인' : title}
      onClick={() => { if (armed) { setArmed(false); onConfirm(); } else setArmed(true); }}
      className={cn(
        'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-[6px] border text-[13px] font-semibold transition-colors',
        armed
          ? 'border-bad bg-bad px-3 text-white hover:bg-bad/90'
          : 'w-8 border-bad-line bg-bad-soft text-bad hover:border-bad hover:bg-bad-soft2',
      )}
    >
      <TrashIcon />
      {armed && '삭제 확인'}
    </button>
  );
}

/** 그 실행이 무엇으로 돌았나 — 대상 · 입력 · 설정 · 시간 네 덩어리. 한 쌍이면 갈린 값만 'A vs B' 로. */
function Conditions({ g }: { g: RunGroup }) {
  const a = g.kind === 'single' ? g.run : g.a;
  const b = g.kind === 'ab' ? g.b : null;
  const t = runTitleParts(a, b);
  const folder = a.case_type && (a.case_type === PICKED_CASES ? '선택한 케이스' : folderLabel(a.case_type));
  const models = b ? formatModelPair(a.model_snapshot, b.model_snapshot) : formatModelSnapshot(a.model_snapshot);
  const status = b && a.status !== b.status ? `${a.status} / ${b.status}` : a.status;
  return (
    <>
      <PaneSection label="대상">
        <div className="text-[15px] font-semibold leading-snug text-ink" title={t.apiHint ?? undefined}>{t.api}</div>
        {t.change && <div className="text-[13px] leading-snug text-body" title={t.changeHint ?? undefined}>{t.change}</div>}
      </PaneSection>
      <PaneSection label="입력">
        {a.is_manual ? (
          <div className="text-[13px] text-ink">직접 입력</div>
        ) : (
          <>
            <div className="flex items-baseline gap-2">
              <span className="min-w-0 truncate text-[14px] font-medium text-ink">{a.dataset_nm ?? '—'}</span>
              {t.count && <span className={COUNT_PILL}>{t.count}</span>}
            </div>
            {folder && <div className="text-[12.5px] text-body">{folder}</div>}
            {a.dataset_desc && <p className="text-xs leading-snug text-muted">{a.dataset_desc}</p>}
          </>
        )}
      </PaneSection>
      <PaneSection label="설정">
        <MetaList
          rows={[
            ['종류', groupType(g) === 'compare' ? 'Pair Run' : 'Single Run'],
            ['상태', <StatusText key="st" s={status} />],
            ['모델', models ? <span key="m" className="font-mono text-xs">{models}</span> : 'As-is'],
            ['채점', metricText(a.metrics)],
            ['Engine', a.engine ?? '—'],
          ]}
        />
      </PaneSection>
      <PaneSection label="시간">
        <MetaList
          rows={[
            ['실행', <span key="t" className="tabular-nums">{fmtDt(a.created_dt)}</span>],
            ['소요', <RunDurationTag key="d" runs={b ? [a, b] : [a]} className="!items-start" />],
          ]}
        />
      </PaneSection>
    </>
  );
}
