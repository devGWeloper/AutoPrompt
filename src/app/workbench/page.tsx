'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/cn';
import { readActiveRun } from '@/lib/activeRun';
import { COMPARE_ATTACH_EVENT, SINGLE_ATTACH_EVENT } from '@/lib/rerun';
import { StatusBadges } from '@/components/ui/AppShell';
import { PairWorkbench, SingleWorkbench } from '@/components/workbench/Workbench';
import DatasetsWorkbench from '@/components/workbench/DatasetsWorkbench';
import RecordsWorkbench from '@/components/workbench/RecordsWorkbench';
import PromptWorkbench from '@/components/workbench/PromptWorkbench';
import SettingsWorkbench from '@/components/workbench/SettingsWorkbench';

type Tab = 'single' | 'pair' | 'datasets' | 'records' | 'prompt' | 'settings';

// 실행 두 탭과 관리 네 탭 — 사이를 가는 선 하나로 가른다.
const RUN_TABS: { id: Tab; label: string }[] = [
  { id: 'single', label: 'Single Run' },
  { id: 'pair', label: 'Pair Run' },
];
const DATA_TABS: { id: Tab; label: string }[] = [
  { id: 'datasets', label: 'Datasets' },
  { id: 'records', label: 'Records' },
  { id: 'prompt', label: 'Prompt' },
  { id: 'settings', label: 'Settings' },
];
const ALL = [...RUN_TABS, ...DATA_TABS].map((t) => t.id);

function readTab(): Tab | null {
  const t = new URLSearchParams(window.location.search).get('tab');
  return t && (ALL as string[]).includes(t) ? (t as Tab) : null;
}

// 실행 두 화면은 떠나도 내리지 않고 숨긴다 — 내리면 흘러들던 결과와 스트림이 같이
// 사라지고, 끊긴 스트림은 서버가 취소로 읽는다. 관리 탭은 열 때마다 새로 그려
// 목록을 다시 읽는다 (기존 화면과 같은 규칙).
export default function WorkbenchPage() {
  const [tab, setTab] = useState<Tab>('single');
  const [opened, setOpened] = useState<Set<Tab>>(() => new Set<Tab>(['single']));
  const open = (t: Tab) => {
    setTab(t);
    setOpened((cur) => (cur.has(t) ? cur : new Set(cur).add(t)));
    // 새로 고침해도 같은 탭에 서도록 주소에 남긴다. 기록은 쌓지 않는다.
    const url = new URL(window.location.href);
    url.searchParams.set('tab', t);
    window.history.replaceState(null, '', url);
  };

  useEffect(() => {
    const wanted = readTab();
    if (wanted) open(wanted);
    // 새로 고침 전에 비교가 돌던 탭이면 Pair 를 띄워야 그 실행에 다시 붙는다.
    if (readActiveRun('compare')) setOpened((cur) => new Set(cur).add('pair'));
    if (readActiveRun('compare') && !wanted) open('pair');
    // 재실행은 어디서 눌렀든(기록 탭 포함) 그 종류의 실행 탭에서 흐른다.
    const toSingle = () => open('single');
    const toPair = () => open('pair');
    window.addEventListener(SINGLE_ATTACH_EVENT, toSingle);
    window.addEventListener(COMPARE_ATTACH_EVENT, toPair);
    return () => {
      window.removeEventListener(SINGLE_ATTACH_EVENT, toSingle);
      window.removeEventListener(COMPARE_ATTACH_EVENT, toPair);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tabBtn = (t: { id: Tab; label: string }) => (
    <button
      key={t.id}
      type="button"
      onClick={() => open(t.id)}
      aria-current={tab === t.id ? 'page' : undefined}
      className={cn(
        'relative h-full whitespace-nowrap px-3 text-[13.5px] transition-colors',
        tab === t.id
          ? 'font-semibold text-ink after:absolute after:inset-x-3 after:bottom-0 after:h-[2px] after:rounded-full after:bg-ink'
          : 'text-muted hover:text-ink',
      )}
    >
      {t.label}
    </button>
  );

  return (
    <div className="flex min-h-screen flex-col lg:h-screen">
      <header className="flex h-12 shrink-0 items-center gap-5 border-b border-line bg-surface px-4">
        <Link href="/" className="shrink-0 text-[15px] font-bold tracking-[-0.2px] text-ink" title="기존 화면으로">TestX</Link>
        <nav aria-label="주 메뉴" className="flex h-full min-w-0 items-stretch overflow-x-auto">
          {RUN_TABS.map(tabBtn)}
          <span aria-hidden className="mx-2 my-4 w-px bg-line" />
          {DATA_TABS.map(tabBtn)}
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-3">
          <StatusBadges />
          <Link href="/" className="text-xs text-muted hover:text-ink">기존 화면</Link>
        </div>
      </header>
      <main className="min-h-0 flex-1">
        {opened.has('single') && (
          <div className={cn('h-full', tab !== 'single' && 'hidden')}><SingleWorkbench active={tab === 'single'} /></div>
        )}
        {opened.has('pair') && (
          <div className={cn('h-full', tab !== 'pair' && 'hidden')}><PairWorkbench active={tab === 'pair'} /></div>
        )}
        {tab === 'datasets' && <DatasetsWorkbench />}
        {tab === 'records' && <RecordsWorkbench />}
        {tab === 'prompt' && <PromptWorkbench />}
        {tab === 'settings' && <SettingsWorkbench />}
      </main>
    </div>
  );
}
