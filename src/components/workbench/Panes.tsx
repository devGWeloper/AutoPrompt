'use client';

// 워크벤치의 공통 틀. 모든 탭이 같은 뼈대를 쓴다:
//
//   ┌ 칸 제목 (48px) ┬ 칸 제목 ────────────┬ 칸 제목 ┐
//   │ 흰 칸          │ 회색 바탕 (본문)      │ 흰 칸    │
//   └────────────────┴──────────────────────┴─────────┘
//   상태줄 (선택)
//
// 고른 줄은 어디서나 같은 모양이다 — 왼쪽 2px 파란 선과 옅은 파랑 바탕. 칸마다
// 다른 방식으로 '선택' 을 칠하면 지금 무엇을 보고 있는지를 칸마다 새로 읽어야 한다.

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

/** 칸 안의 작은 이름표. 대문자로 바꾸지 않는다(.eyebrow 와 다르다). */
export const LABEL = 'text-[12px] font-semibold text-muted';

/** 목록에서 고를 수 있는 한 줄. */
export function rowCls(on: boolean): string {
  return cn(
    'relative w-full text-left transition-colors',
    on
      ? 'bg-accent-soft text-ink before:absolute before:inset-y-0 before:left-0 before:w-[2px] before:bg-accent'
      : 'text-body hover:bg-surface-2',
  );
}

/** 옆 칸 너비 — 숫자는 px, 문자열은 CSS 길이('50%' 같은). 끌어 바꾼 뒤엔 px 로 남는다. */
type Width = number | string;
const SIDE_MIN = 220;
const CENTER_MIN = 320;
const css = (w: Width) => (typeof w === 'number' ? `${w}px` : w);

function readSaved(key: string | undefined): { left?: number; right?: number } {
  if (!key) return {};
  try { return JSON.parse(localStorage.getItem(`wb.panes.${key}`) ?? '{}') ?? {}; } catch { return {}; }
}

/** 왼쪽 칸 너비는 모든 탭이 하나를 같이 쓴다 — 한 곳에서 끌면 다른 탭도 같은 너비.
 *  아직 없으면 예전에 Pair Run 에서 끌어 둔 너비를 이어받는다. */
const LEFT_KEY = 'wb.panes.left';
function readLeft(): number | undefined {
  try {
    const v = Number(localStorage.getItem(LEFT_KEY));
    if (v > 0) return v;
    // 한 번만 옮겨 온다 — 옮긴 뒤 Pair Run 쪽 값은 지워 두 번 눌러 되돌린 너비가 다시 살아나지 않게.
    const { left, ...rest } = readSaved('pair');
    if (!left) return undefined;
    localStorage.setItem(LEFT_KEY, String(left));
    localStorage.setItem('wb.panes.pair', JSON.stringify(rest));
    return left;
  } catch { return undefined; }
}
function saveLeft(w: number | undefined) {
  try {
    if (w === undefined) localStorage.removeItem(LEFT_KEY);
    else localStorage.setItem(LEFT_KEY, String(w));
  } catch { /* 저장 못 해도 너비는 바뀐다 */ }
}

/** 칸 경계의 손잡이 — 끌면 너비가 바뀌고, 두 번 누르면 처음 너비로. 데스크톱에서만. */
function Grip({ side, onDrag, onReset }: { side: 'left' | 'right'; onDrag: (clientX: number) => void; onReset: () => void }) {
  const [dragging, setDragging] = useState(false);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      title="끌어서 너비 조절 · 두 번 눌러 처음 너비"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
      }}
      onPointerMove={(e) => { if (dragging) onDrag(e.clientX); }}
      onPointerUp={(e) => {
        e.currentTarget.releasePointerCapture(e.pointerId);
        setDragging(false);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      }}
      onDoubleClick={onReset}
      className={cn(
        'absolute inset-y-0 z-20 hidden w-[7px] cursor-col-resize lg:block',
        'after:absolute after:inset-y-0 after:left-[3px] after:w-px after:transition-colors hover:after:bg-accent',
        dragging && 'after:bg-accent',
        side === 'left' ? '-right-[4px]' : '-left-[4px]',
      )}
    />
  );
}

export function Panes({
  left, center, right, footer, leftW = 296, rightW = 340, storageKey,
}: {
  left: ReactNode;
  center: ReactNode;
  right?: ReactNode;
  footer?: ReactNode;
  leftW?: Width;
  rightW?: Width;
  /** 주면 끌어 바꾼 너비를 이 브라우저에 남긴다(탭마다 따로). */
  storageKey?: string;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLElement>(null);
  const rightRef = useRef<HTMLElement>(null);
  const [lw, setLw] = useState<Width>(leftW);
  const [rw, setRw] = useState<Width>(rightW);

  // 저장된 너비는 그린 뒤에 읽는다 — 서버 렌더와 첫 그림이 어긋나지 않게.
  useEffect(() => {
    const saved = readSaved(storageKey);
    const left = readLeft();
    if (left) setLw(left);
    if (saved.right) setRw(saved.right);
  }, [storageKey]);

  const save = (patch: { left?: number; right?: number }) => {
    if (!storageKey) return;
    try {
      const k = `wb.panes.${storageKey}`;
      const next = { ...readSaved(storageKey), ...patch };
      if (patch.left === undefined && 'left' in patch) delete next.left;
      if (patch.right === undefined && 'right' in patch) delete next.right;
      localStorage.setItem(k, JSON.stringify(next));
    } catch { /* 저장 못 해도 너비는 바뀐다 */ }
  };

  // 한쪽을 넓혀도 가운데는 CENTER_MIN 아래로 줄지 않는다.
  const dragLeft = (x: number) => {
    const box = gridRef.current?.getBoundingClientRect();
    if (!box) return;
    const other = rightRef.current?.offsetWidth ?? 0;
    const w = Math.round(Math.min(Math.max(x - box.left, SIDE_MIN), box.width - other - CENTER_MIN));
    setLw(w); saveLeft(w);
  };
  const dragRight = (x: number) => {
    const box = gridRef.current?.getBoundingClientRect();
    if (!box) return;
    const other = leftRef.current?.offsetWidth ?? 0;
    const w = Math.round(Math.min(Math.max(box.right - x, SIDE_MIN), box.width - other - CENTER_MIN));
    setRw(w); save({ right: w });
  };

  const cols = right ? `${css(lw)} minmax(0,1fr) ${css(rw)}` : `${css(lw)} minmax(0,1fr)`;
  return (
    <div className="flex min-h-0 flex-col lg:h-full">
      <div
        ref={gridRef}
        className="grid min-h-0 flex-1 grid-cols-1 lg:[grid-template-columns:var(--cols)]"
        style={{ '--cols': cols } as CSSProperties}
      >
        <aside ref={leftRef} className="relative flex min-h-0 min-w-0 flex-col border-b border-line bg-surface lg:border-b-0 lg:border-r">
          {left}
          <Grip side="left" onDrag={dragLeft} onReset={() => { setLw(leftW); saveLeft(undefined); }} />
        </aside>
        <section className="flex min-h-0 min-w-0 flex-col">{center}</section>
        {right && (
          <aside ref={rightRef} className="relative flex min-h-0 min-w-0 flex-col border-t border-line bg-surface lg:border-l lg:border-t-0">
            <Grip side="right" onDrag={dragRight} onReset={() => { setRw(rightW); save({ right: undefined }); }} />
            {right}
          </aside>
        )}
      </div>
      {footer && (
        <footer className="flex h-[30px] shrink-0 items-center gap-3 overflow-hidden whitespace-nowrap border-t border-line bg-surface px-4 text-xs text-muted">
          {footer}
        </footer>
      )}
    </div>
  );
}

/** 칸 제목 줄: 이름 · 건수 · 그 칸의 동작. 세 칸이 같은 높이로 서서 한 줄로 읽힌다. */
export function PaneHeader({
  title, count, actions, className,
}: {
  title: ReactNode;
  count?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex min-h-[48px] shrink-0 items-center gap-2 border-b border-line bg-surface px-4', className)}>
      <h2 className="min-w-0 truncate text-[15px] font-bold tracking-[-0.2px] text-ink">{title}</h2>
      {count != null && (typeof count === 'number' ? (
        <span className="shrink-0 rounded-full bg-surface-3 px-1.5 py-px text-[11px] font-semibold tabular-nums text-muted">{count}</span>
      ) : (
        <span className="min-w-0 shrink truncate text-[12.5px] tabular-nums text-muted">{count}</span>
      ))}
      {actions && <div className="ml-auto flex shrink-0 items-center gap-1.5">{actions}</div>}
    </div>
  );
}

/** 칸 본문 — 스크롤은 칸마다 따로. 데스크톱에서만 칸 안에 가두고, 좁은 화면은 페이지가 흐른다. */
export function PaneBody({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('min-h-0 flex-1 lg:overflow-auto', className)}>{children}</div>;
}

const EMPTY_ICONS = {
  // 옆 칸에서 고르면 채워지는 칸
  pick: <path d="M10 4 6 8l4 4M6 8h7" />,
  pickRight: <path d="M6 4l4 4-4 4M10 8H3" />,
  // 아직 아무것도 없는 칸
  empty: <><path d="M2.5 9.5 4.4 4a1 1 0 0 1 .95-.7h5.3a1 1 0 0 1 .95.7l1.9 5.5" /><path d="M2.5 9.5V12a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V9.5h-3.2l-.8 1.5h-3l-.8-1.5z" /></>,
  // 찾았는데 없는 칸
  search: <><circle cx="7" cy="7" r="4" /><path d="m10 10 3 3" /></>,
} as const;

/** 빈 칸 — 아이콘 하나, 무엇을 하면 채워지는지 한 줄, 있으면 바로 그 동작. 'none' 은 불러오는 중처럼 잠깐 비는 칸. */
export function PaneEmpty({ children, icon = 'empty', action }: { children: ReactNode; icon?: keyof typeof EMPTY_ICONS | 'none'; action?: ReactNode }) {
  return (
    <div className="flex h-full min-h-[180px] flex-col items-center justify-center gap-3 px-6 text-center">
      {icon !== 'none' && (
        <span className="grid h-10 w-10 place-items-center rounded-full bg-surface-3 text-muted">
          <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            {EMPTY_ICONS[icon]}
          </svg>
        </span>
      )}
      <p className="text-[13px] text-muted">{children}</p>
      {action}
    </div>
  );
}

/** 오른쪽 칸의 '이 항목' 정보 — 이름표와 값 두 열. */
export function MetaList({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[72px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[13px]">
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="min-w-0 break-words text-ink">{v ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 옆 칸의 한 덩어리 — 이름표 하나와 그 내용. 덩어리 사이는 선 하나로 가른다. */
export function PaneSection({ label, children, className }: { label?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('space-y-2 border-b border-line px-4 py-3.5', className)}>
      {label && <div className={LABEL}>{label}</div>}
      {children}
    </section>
  );
}

/** 칸 아래에 붙어 있는 동작 줄 — 본문이 길어도 주 동작이 화면 밖으로 밀리지 않는다. */
export function PaneFooter({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex shrink-0 items-center gap-2 border-t border-line bg-surface px-4 py-3', className)}>{children}</div>;
}

/** 왼쪽 나무: 한 묶음(데이터셋 · 노드). 열린 묶음은 옅은 회색 카드로 감싸 아래 줄과 한 덩어리로 읽힌다. */
export function treeGroupCls(open: boolean): string {
  return cn('mx-2 mb-1 rounded-[8px] transition-colors', open && 'bg-surface-2 ring-1 ring-line');
}
/** 묶음의 머리 줄(펼침 화살표 · 이름 · 건수). */
export function treeHeadCls(open: boolean): string {
  return cn('flex w-full items-start gap-2 rounded-[8px] px-2.5 py-2.5 text-left transition-colors', !open && 'hover:bg-surface-2');
}
/** 열린 묶음 아래 줄들을 매다는 세로선. */
export const TREE_CHILDREN = 'mx-2.5 mb-2 ml-[17px] space-y-px border-l border-line pl-2';
/** 매달린 한 줄. 고른 줄은 파란 면. */
export function treeItemCls(on: boolean): string {
  return cn(
    'flex min-h-8 w-full items-center gap-2 rounded-[6px] px-2 py-1 text-left text-[13px] transition-colors',
    on ? 'bg-accent-soft font-semibold text-accent-deep' : 'text-body hover:bg-surface-3 hover:text-ink',
  );
}
/** 건수 알약. */
export const COUNT_PILL = 'shrink-0 rounded-full bg-surface-3 px-1.5 py-px text-[11px] font-medium tabular-nums text-muted';
