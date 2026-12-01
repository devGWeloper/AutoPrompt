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
    if (saved.left) setLw(saved.left);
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
    setLw(w); save({ left: w });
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
          <Grip side="left" onDrag={dragLeft} onReset={() => { setLw(leftW); save({ left: undefined }); }} />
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
    <div className={cn('flex min-h-[48px] shrink-0 items-center gap-2 border-b border-line px-4', className)}>
      <h2 className="min-w-0 truncate text-[14px] font-semibold text-ink">{title}</h2>
      {count != null && <span className="shrink-0 text-xs tabular-nums text-muted-soft">{count}</span>}
      {actions && <div className="ml-auto flex shrink-0 items-center gap-1.5">{actions}</div>}
    </div>
  );
}

/** 칸 본문 — 스크롤은 칸마다 따로. 데스크톱에서만 칸 안에 가두고, 좁은 화면은 페이지가 흐른다. */
export function PaneBody({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('min-h-0 flex-1 lg:overflow-auto', className)}>{children}</div>;
}

/** 빈 칸 — 무엇을 하면 채워지는지만 한 줄로. */
export function PaneEmpty({ children }: { children: ReactNode }) {
  return <div className="flex h-full min-h-[160px] items-center justify-center px-6 text-center text-sm text-muted">{children}</div>;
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
