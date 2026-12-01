'use client';

// Settings 를 워크벤치 배치로: 항목 | 그 항목의 목록. 편집은 기존 화면과 같은 창으로
// 연다 — 항목마다 칸 수가 달라(헤더 여러 줄, 서버 아래 모델 줄) 옆 칸 하나에 맞추면
// 오히려 좁아진다.

import { useState } from 'react';
import { cn } from '@/lib/cn';
import { EndpointsSection, LlmSection, RolesSection, useSettingsData } from '@/components/settings/SettingsSections';
import { PaneBody, PaneHeader, Panes, rowCls } from './Panes';

type Item = 'agent' | 'llm' | 'role';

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
      <PaneBody className="py-1.5">
        {items.map((it) => (
          <button key={it.id} type="button" onClick={() => setItem(it.id)} className={cn(rowCls(item === it.id), 'flex items-center gap-2 px-4 py-2.5')}>
            <span className="min-w-0 flex-1">
              <span className={cn('block text-sm', item === it.id ? 'font-semibold text-ink' : 'text-ink')}>{it.label}</span>
              <span className="block text-xs text-muted">{it.hint}</span>
            </span>
            <span className="shrink-0 text-xs tabular-nums text-muted-soft">{it.count}</span>
          </button>
        ))}
      </PaneBody>
    </>
  );

  const center = (
    <PaneBody className="px-6 py-5">
      <div className="max-w-5xl">
        {item === 'agent' && <EndpointsSection list={d.endpoints} setList={d.saveEndpoints} />}
        {item === 'llm' && <LlmSection servers={d.servers} setServers={d.saveServers} models={d.models} setModels={d.saveModels} />}
        {item === 'role' && <RolesSection roles={d.roles} setRoles={d.saveRoles} />}
      </div>
    </PaneBody>
  );

  return <Panes left={left} center={center} leftW={260} storageKey="settings" />;
}
