'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/cn';
import { readActiveRun } from '@/lib/activeRun';
import { COMPARE_ATTACH_EVENT, SINGLE_ATTACH_EVENT } from '@/lib/rerun';
import type { ReactNode } from 'react';
import { BrandMark, ICONS, StatusBadges } from '@/components/ui/AppShell';
import { PairWorkbench, SingleWorkbench } from '@/components/workbench/Workbench';
import DatasetsWorkbench from '@/components/workbench/DatasetsWorkbench';
import RecordsWorkbench from '@/components/workbench/RecordsWorkbench';
import PromptWorkbench from '@/components/workbench/PromptWorkbench';
import SettingsWorkbench from '@/components/workbench/SettingsWorkbench';

type Tab = 'single' | 'pair' | 'datasets' | 'records' | 'prompt' | 'settings';

// 실행 두 탭과 관리 네 탭 — 회색 홈 두 개로 묶고, 고른 탭만 흰 면으로 떠오른다.
type TabDef = { id: Tab; label: string; icon: ReactNode };
const RUN_TABS: TabDef[] = [
  { id: 'single', label: 'Single Run', icon: ICONS.single },
  { id: 'pair', label: 'Pair Run', icon: ICONS.compare },
];
const DATA_TABS: TabDef[] = [
  { id: 'datasets', label: 'Datasets', icon: ICONS.datasets },
  { id: 'records', label: 'Records', icon: ICONS.records },
  { id: 'prompt', label: 'Prompt', icon: ICONS.prompts },
  { id: 'settings', label: 'Settings', icon: ICONS.settings },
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

  const tabBtn = (t: TabDef) => {
    const on = tab === t.id;
    const icon = <span className={cn('shrink-0', on ? 'text-accent' : 'opacity-70')}>{t.icon}</span>;
    return (
      <button
        key={t.id}
        type="button"
        onClick={() => open(t.id)}
        aria-current={on ? 'page' : undefined}
        className={cn(
          'relative flex h-full items-center gap-1.5 whitespace-nowrap px-3.5 text-[13.5px] transition-colors',
          on
            ? 'font-semibold text-ink after:absolute after:inset-x-2 after:bottom-0 after:h-[3px] after:rounded-t-full after:bg-accent'
            : 'font-medium text-muted hover:text-ink',
        )}
      >
        {icon}
        {t.label}
      </button>
    );
  };

  const brand = (
    <Link href="/" className="flex shrink-0 items-center gap-2 text-[16px] font-bold tracking-[-0.2px]" title="기존 화면으로">
      <BrandMark />
      <span className="text-ink">
        Test<span className="bg-gradient-to-br from-accent to-chroma-purple bg-clip-text text-transparent">X</span>
      </span>
    </Link>
  );
  const tail = (
    <div className="ml-auto flex shrink-0 items-center gap-3">
      <StatusBadges />
      <span aria-hidden className="h-5 w-px bg-line" />
      <Link href="/" className="text-xs text-muted transition-colors hover:text-ink">기존 화면</Link>
    </div>
  );

  const screens = (
    <main className="min-h-0 min-w-0 flex-1">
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
  );

  return (
    <div className="flex min-h-screen flex-col lg:h-screen">
      <header className="relative z-10 flex h-14 shrink-0 items-center gap-6 border-b border-line bg-surface px-4">
        {brand}
        <nav aria-label="주 메뉴" className="flex h-full min-w-0 items-center overflow-x-auto">
          {RUN_TABS.map(tabBtn)}
          <span aria-hidden className="mx-2 h-5 w-px shrink-0 bg-line" />
          {DATA_TABS.map(tabBtn)}
        </nav>
        {tail}
      </header>
      {screens}
    </div>
  );
}
