'use client';

// Prompt 를 워크벤치 배치로: 노드 · 버전 | 프롬프트 본문 · 이력 | 버전 정보.
// 고치는 칸 · 이력 · 새 버전 · 새 노드는 /nodes 화면과 같은 조각(PromptParts)이다.

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Tabs } from '@/components/ui/Tabs';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import type { FlowCurrent, PromptVersionDetail, PromptVersionSummary } from '@/lib/types';
import { DeleteButton } from '@/components/ragas/DatasetsPanel';
import { ErrBox, fmtDt } from '@/components/ragas/shared';
import { EditorTab, HistoryTab, NewNodeModal, NewVersionModal } from '@/components/prompts/PromptParts';
import { MetaList, PaneBody, PaneEmpty, PaneHeader, Panes, rowCls } from './Panes';

const errOf = (e: unknown) => (e instanceof ApiError ? JSON.stringify(e.detail) : String(e));

export default function PromptWorkbench() {
  const [flow, setFlow] = useState<FlowCurrent | null>(null);
  const [nodeNm, setNodeNm] = useState<string | null>(null);
  const [versions, setVersions] = useState<PromptVersionSummary[]>([]);
  const [detail, setDetail] = useState<PromptVersionDetail | null>(null);
  const [tab, setTab] = useState<'editor' | 'history'>('editor');
  const [error, setError] = useState<string | null>(null);
  const [newNode, setNewNode] = useState(false);
  const [newVersion, setNewVersion] = useState(false);

  const loadFlow = useCallback(async () => {
    try { setFlow(await api.get<FlowCurrent>('/flow/current')); } catch (e) { setError(errOf(e)); }
  }, []);
  useEffect(() => { void loadFlow(); }, [loadFlow]);

  /** 노드의 버전 목록을 읽고 하나를 연다 — 고른 것이 없으면 최신(목록 맨 위). */
  const loadNode = useCallback(async (nm: string, selectId?: number) => {
    try {
      const rows = await api.get<PromptVersionSummary[]>(`/nodes/${encodeURIComponent(nm)}/prompts`);
      setVersions(rows);
      const pick = selectId ?? rows[0]?.prompt_id;
      setDetail(pick ? await api.get<PromptVersionDetail>(`/prompts/${pick}`) : null);
    } catch (e) { setError(errOf(e)); }
  }, []);

  const nodes = flow?.nodes ?? [];
  // 처음엔 첫 노드를 연다.
  useEffect(() => { if (nodeNm == null && nodes[0]) setNodeNm(nodes[0].node_nm); }, [nodeNm, nodes]);
  useEffect(() => {
    if (nodeNm == null) { setVersions([]); setDetail(null); return; }
    setTab('editor');
    void loadNode(nodeNm);
  }, [nodeNm, loadNode]);

  async function openVersion(id: number) {
    try { setDetail(await api.get<PromptVersionDetail>(`/prompts/${id}`)); setTab('editor'); } catch (e) { setError(errOf(e)); }
  }
  async function delVersion(id: number) {
    try {
      await api.del(`/prompts/${id}`);
      if (nodeNm) await loadNode(nodeNm, detail?.prompt_id === id ? undefined : detail?.prompt_id);
      await loadFlow();
    } catch (e) { setError(errOf(e)); }
  }
  async function delNode(nm: string) {
    try {
      await api.del(`/nodes/${encodeURIComponent(nm)}`);
      setNodeNm(null);
      await loadFlow();
    } catch (e) { setError(errOf(e)); }
  }

  const left = (
    <>
      <PaneHeader title="노드" count={nodes.length} actions={<Button variant="secondary" size="sm" onClick={() => setNewNode(true)}>새 노드</Button>} />
      <PaneBody className="py-1.5">
        {nodes.map((n) => {
          const on = n.node_nm === nodeNm;
          return (
            <div key={n.node_nm}>
              <button type="button" onClick={() => setNodeNm(n.node_nm)} className={cn(rowCls(false), 'flex items-center gap-2 px-4 py-2')}>
                <span className={cn('min-w-0 flex-1 truncate font-mono text-[13px]', on ? 'font-semibold text-ink' : 'text-ink')}>{n.node_nm}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-soft">v{n.latest_version_no ?? '—'}</span>
              </button>
              {on && (
                <div className="pb-1.5">
                  {versions.map((v) => (
                    <button
                      key={v.prompt_id}
                      type="button"
                      onClick={() => void openVersion(v.prompt_id)}
                      className={cn(rowCls(detail?.prompt_id === v.prompt_id), 'grid grid-cols-[40px_minmax(0,1fr)_auto] items-baseline gap-2 py-1.5 pl-8 pr-4 text-[13px]')}
                    >
                      <span className="font-mono text-xs font-semibold tabular-nums">v{v.version_no}</span>
                      <span className="truncate text-muted">{v.change_summary ?? ''}</span>
                      <span className="text-[11px] tabular-nums text-muted-soft">{fmtDt(v.created_dt)}</span>
                    </button>
                  ))}
                  {versions.length === 0 && <p className="py-1.5 pl-8 text-xs text-muted-soft">버전이 없습니다</p>}
                </div>
              )}
            </div>
          );
        })}
        {flow && nodes.length === 0 && <PaneEmpty>새 노드로 첫 노드를 만드세요</PaneEmpty>}
      </PaneBody>
    </>
  );

  const center = detail ? (
    <>
      <PaneHeader
        className="bg-surface"
        title={<span className="font-mono">{detail.node_nm} <span className="text-muted">v{detail.version_no}</span></span>}
        count={detail.change_summary ?? undefined}
      />
      <div className="shrink-0 border-b border-line bg-surface px-6 pt-2">
        <Tabs items={[{ id: 'editor', label: '본문' }, { id: 'history', label: '이력' }]} value={tab} onChange={setTab} />
      </div>
      <PaneBody className="px-6 py-5">
        {error && <div className="mb-4"><ErrBox msg={error} /></div>}
        {tab === 'editor'
          ? <EditorTab detail={detail} onSaved={() => { if (nodeNm) void loadNode(nodeNm, detail.prompt_id); }} />
          : <HistoryTab nodeNm={detail.node_nm} />}
      </PaneBody>
    </>
  ) : (
    <>
      {error && <div className="p-4"><ErrBox msg={error} /></div>}
      <PaneEmpty>{nodeNm ? '새 버전으로 첫 버전을 만드세요' : '왼쪽에서 노드를 고르세요'}</PaneEmpty>
    </>
  );

  const right = (
    <>
      <PaneHeader title="버전" />
      <PaneBody className="space-y-5 px-4 py-4">
        {nodeNm && (
          <Button size="sm" className="w-full" onClick={() => setNewVersion(true)}>
            {detail ? `v${detail.version_no} 에서 새 버전` : '새 버전'}
          </Button>
        )}
        {detail && (
          <MetaList
            rows={[
              ['노드', <span key="n" className="font-mono">{detail.node_nm}</span>],
              ['버전', `v${detail.version_no}`],
              ['모델', detail.model_nm ? <span key="m" className="font-mono text-xs">{detail.model_nm}</span> : '—'],
              ['메모', detail.change_summary],
              ['이유', detail.change_reason],
              ['작성', <span key="c" className="tabular-nums">{fmtDt(detail.created_dt)} · {detail.created_by}</span>],
              ['수정', detail.updated_dt ? <span key="u" className="tabular-nums">{fmtDt(detail.updated_dt)}</span> : null],
            ]}
          />
        )}
        {nodeNm && (
          <div className="flex flex-wrap gap-2 border-t border-line pt-4">
            {detail && <DeleteButton label={`v${detail.version_no} 삭제`} onConfirm={() => void delVersion(detail.prompt_id)} />}
            <DeleteButton label="노드 삭제 (전체 버전)" onConfirm={() => void delNode(nodeNm)} />
          </div>
        )}
      </PaneBody>
    </>
  );

  return (
    <>
      <Panes left={left} center={center} right={right} leftW={280} rightW={300} storageKey="prompt" />
      {newNode && (
        <NewNodeModal
          existing={nodes.map((n) => n.node_nm)}
          onClose={() => setNewNode(false)}
          onCreated={(nm) => { setNewNode(false); void loadFlow(); setNodeNm(nm); }}
        />
      )}
      {newVersion && nodeNm && (
        <NewVersionModal
          nodeNm={nodeNm}
          base={detail}
          onClose={() => setNewVersion(false)}
          onCreated={async (id) => { setNewVersion(false); await loadNode(nodeNm, id); void loadFlow(); }}
        />
      )}
    </>
  );
}
