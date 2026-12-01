'use client';

// Settings 를 워크벤치 배치로: 항목 | 그 항목의 목록. 편집은 기존 화면과 같은 창으로
// 연다 — 항목마다 칸 수가 달라(헤더 여러 줄, 서버 아래 모델 줄) 옆 칸 하나에 맞추면
// 오히려 좁아진다. 목록은 카드 없이 칸 제목줄 모양으로 선다(SettingsBare).

import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { EndpointsSection, LlmSection, RolesSection, SettingsBare, useSettingsData } from '@/components/settings/SettingsSections';
import { COUNT_PILL, PaneBody, PaneHeader, Panes } from './Panes';

type Item = 'agent' | 'llm' | 'role';

const ico = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
const ICON: Record<Item, ReactNode> = {
  // 부르는 곳 — 플러그
  agent: <svg {...ico}><path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11.5v2" /></svg>,
  // 모델 — 칩
  llm: <svg {...ico}><rect x="4" y="4" width="8" height="8" rx="1.5" /><path d="M6.5 2v2M9.5 2v2M6.5 12v2M9.5 12v2M2 6.5h2M2 9.5h2M12 6.5h2M12 9.5h2" /></svg>,
  // 자리 이름 — 꼬리표
  role: <svg {...ico}><path d="M2.5 3.5v4l6 6 5-5-6-6h-4z" /><circle cx="5.5" cy="5.5" r="1" /></svg>,
};

export default function SettingsWorkbench() {
  const d = useSettingsData();
  const [item, setItem] = useState<Item>('agent');
  const items: { id: Item; label: string; count: number; hint: string }[] = [
    { id: 'agent', label: 'Agent', count: d.endpoints.length, hint: '실행이 부를 API' },
    { id: 'llm', label: 'LLM 서버 · 모델', count: d.models.length, hint: `서버 ${d.servers.length}곳` },
    { id: 'role', label: 'Role', count: d.roles.length, hint: '모델을 바꿔 끼울 자리' },
  ];

  const left = (
    <>
      <PaneHeader title="설정" />
      <PaneBody className="space-y-1 py-2">
        {items.map((it) => {
          const on = item === it.id;
          return (
            <button
              key={it.id}
              type="button"
              onClick={() => setItem(it.id)}
              aria-current={on ? 'page' : undefined}
              className={cn(
                'mx-2 flex w-[calc(100%-16px)] items-center gap-2.5 rounded-[8px] px-2.5 py-2.5 text-left transition-colors',
                on ? 'bg-accent-soft' : 'hover:bg-surface-2',
              )}
            >
              <span className={cn('grid h-8 w-8 shrink-0 place-items-center rounded-[7px]', on ? 'bg-surface text-accent shadow-seg' : 'bg-surface-3 text-muted')}>
                {ICON[it.id]}
              </span>
              <span className="min-w-0 flex-1">
                <span className={cn('block truncate text-[14px]', on ? 'font-semibold text-accent-deep' : 'font-medium text-ink')}>{it.label}</span>
                <span className="block truncate text-[12px] text-muted">{it.hint}</span>
              </span>
              <span className={COUNT_PILL}>{it.count}</span>
            </button>
          );
        })}
      </PaneBody>
    </>
  );

  const center = (
    <PaneBody>
      <SettingsBare.Provider value>
        {item === 'agent' && <EndpointsSection list={d.endpoints} setList={d.saveEndpoints} />}
        {item === 'llm' && <LlmSection servers={d.servers} setServers={d.saveServers} models={d.models} setModels={d.saveModels} />}
        {item === 'role' && <RolesSection roles={d.roles} setRoles={d.saveRoles} />}
      </SettingsBare.Provider>
    </PaneBody>
  );

  return <Panes left={left} center={center} leftW={260} storageKey="settings" />;
}
