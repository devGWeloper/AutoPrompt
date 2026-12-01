'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/cn';
import { readActiveRun } from '@/lib/activeRun';
import { COMPARE_ATTACH_EVENT, SINGLE_ATTACH_EVENT } from '@/lib/rerun';
import { PairWorkbench, SingleWorkbench } from '@/components/workbench/Workbench';

type Mode = 'single' | 'pair';

// 위 메뉴: Single / Pair 는 이 화면 안에서 오가고, 나머지는 기존 화면으로 나간다.
const LINKS = [
  { label: 'Datasets', href: '/?section=datasets' },
  { label: 'Records', href: '/?section=records' },
  { label: 'Prompt', href: '/nodes' },
  { label: 'Settings', href: '/settings' },
];

// 두 실행 화면은 떠나도 내리지 않고 숨긴다 — 내리면 흘러들던 결과와 스트림이
// 같이 사라지고, 끊긴 스트림은 서버가 취소로 읽는다 (기존 화면과 같은 규칙).
export default function WorkbenchPage() {
  const [mode, setMode] = useState<Mode>('single');
  const [opened, setOpened] = useState<Set<Mode>>(() => new Set<Mode>(['single']));
  const open = (m: Mode) => {
    setMode(m);
    setOpened((cur) => (cur.has(m) ? cur : new Set(cur).add(m)));
  };

  useEffect(() => {
    // 새로 고침 전에 비교가 돌던 탭이면 Pair 를 띄워야 그 실행에 다시 붙는다.
    if (readActiveRun('compare')) open('pair');
    // 재실행은 어디서 눌렀든 그 종류의 화면에서 흐른다.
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

  const tab = (on: boolean) =>
    cn(
      'whitespace-nowrap rounded-[6px] px-2.5 py-1 text-[13px] transition-colors',
      on ? 'bg-surface-3 font-semibold text-ink' : 'text-muted hover:text-ink',
    );

  return (
    <div className="flex h-screen flex-col">
      <header className="flex h-11 shrink-0 items-center gap-4 border-b border-line bg-surface px-4">
        <Link href="/" className="text-[15px] font-bold text-ink">TestX</Link>
        <nav aria-label="주 메뉴" className="flex min-w-0 gap-0.5 overflow-x-auto">
          <button type="button" className={tab(mode === 'single')} aria-current={mode === 'single' ? 'page' : undefined} onClick={() => open('single')}>
            Single Run
          </button>
          <button type="button" className={tab(mode === 'pair')} aria-current={mode === 'pair' ? 'page' : undefined} onClick={() => open('pair')}>
            Pair Run
          </button>
          <span aria-hidden className="mx-1.5 my-1.5 w-px bg-line" />
          {LINKS.map((l) => (
            <Link key={l.href} href={l.href} className={tab(false)}>{l.label}</Link>
          ))}
        </nav>
        <Link href="/" className="ml-auto shrink-0 text-xs text-muted hover:text-ink">기존 화면</Link>
      </header>
      <main className="min-h-0 flex-1">
        {opened.has('single') && (
          <div className={cn('h-full', mode !== 'single' && 'hidden')}><SingleWorkbench active={mode === 'single'} /></div>
        )}
        {opened.has('pair') && (
          <div className={cn('h-full', mode !== 'pair' && 'hidden')}><PairWorkbench active={mode === 'pair'} /></div>
        )}
      </main>
    </div>
  );
}
