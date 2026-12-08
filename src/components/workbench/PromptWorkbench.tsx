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
import { Chevron, ErrBox, fmtDt } from '@/components/ragas/shared';
import { EditorTab, HistoryTab, NewNodeModal, NewVersionModal } from '@/components/prompts/PromptParts';
import { COUNT_PILL, MetaList, PaneBody, PaneEmpty, PaneFooter, PaneHeader, PaneSection, Panes, TREE_CHILDREN, treeGroupCls, treeHeadCls, treeItemCls } from './Panes';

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
      <PaneBody className="py-2">
        {nodes.map((n) => {
          const on = n.node_nm === nodeNm;
          return (
            <div key={n.node_nm} className={treeGroupCls(on)}>
              <button type="button" onClick={() => setNodeNm(n.node_nm)} className={cn(treeHeadCls(on), 'items-center')}>
                <Chevron open={on} />
                <span className={cn('min-w-0 flex-1 truncate font-mono text-[13.5px] text-ink', on ? 'font-semibold' : 'font-medium')}>{n.node_nm}</span>
                {n.latest_version_no != null && <span className={COUNT_PILL}>v{n.latest_version_no}</span>}
              </button>
              {on && (
                <div className={TREE_CHILDREN}>
                  {versions.map((v) => {
                    const sel = detail?.prompt_id === v.prompt_id;
                    return (
                      <button key={v.prompt_id} type="button" onClick={() => void openVersion(v.prompt_id)} className={cn(treeItemCls(sel), 'items-start py-1.5')}>
                        <span className="w-9 shrink-0 font-mono text-[12px] font-semibold tabular-nums">v{v.version_no}</span>
                        <span className="min-w-0 flex-1">
                          <span className={cn('block truncate', !v.change_summary && 'text-muted-soft')}>{v.change_summary || '메모 없음'}</span>
                          <span className={cn('block text-[11px] font-normal tabular-nums', sel ? 'text-accent-deep/70' : 'text-muted-soft')}>{fmtDt(v.created_dt)} · {v.created_by}</span>
                        </span>
                      </button>
                    );
                  })}
                  {versions.length === 0 && <p className="px-2 py-1.5 text-xs text-muted-soft">버전이 없습니다</p>}
                  <button type="button" onClick={() => setNewVersion(true)} className={cn(treeItemCls(false), '!text-muted hover:!text-ink')}>
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden className="shrink-0 opacity-80"><path d="M8 3.5v9M3.5 8h9" /></svg>
                    새 버전
                  </button>
                </div>
              )}
            </div>
          );
        })}
        {flow && nodes.length === 0 && <PaneEmpty action={<Button size="sm" onClick={() => setNewNode(true)}>새 노드</Button>}>아직 노드가 없습니다</PaneEmpty>}
      </PaneBody>
    </>
  );

  const center = detail ? (
    <>
      <PaneHeader
        title={<span className="flex items-baseline gap-2"><span className="font-mono">{detail.node_nm}</span><span className={COUNT_PILL}>v{detail.version_no}</span></span>}
        count={detail.change_summary ?? undefined}
        actions={<Tabs items={[{ id: 'editor', label: '본문' }, { id: 'history', label: '이력' }]} value={tab} onChange={setTab} />}
      />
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
      {nodeNm ? (
        <PaneEmpty action={<Button size="sm" onClick={() => setNewVersion(true)}>새 버전</Button>}>아직 버전이 없습니다</PaneEmpty>
      ) : (
        <PaneEmpty icon="pick">왼쪽에서 노드를 고르세요</PaneEmpty>
      )}
    </>
  );

  const right = (
    <>
      <PaneHeader title="버전 정보" />
      <PaneBody>
        {detail && (
          <>
            <PaneSection label="버전">
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-[15px] font-semibold text-ink">{detail.node_nm}</span>
                <span className={COUNT_PILL}>v{detail.version_no}</span>
              </div>
              {detail.change_summary && <div className="text-[13px] leading-snug text-body">{detail.change_summary}</div>}
              {detail.change_reason && <p className="text-xs leading-snug text-muted">{detail.change_reason}</p>}
            </PaneSection>
            <PaneSection label="설정">
              <MetaList rows={[['모델', detail.model_nm ? <span key="m" className="font-mono text-xs">{detail.model_nm}</span> : '—']]} />
            </PaneSection>
            <PaneSection label="기록">
              <MetaList
                rows={[
                  ['작성', <span key="c" className="tabular-nums">{fmtDt(detail.created_dt)}</span>],
                  ['작성자', detail.created_by],
                  ['수정', detail.updated_dt ? <span key="u" className="tabular-nums">{fmtDt(detail.updated_dt)}</span> : null],
                ]}
              />
            </PaneSection>
          </>
        )}
        {nodeNm && (
          <PaneSection label="삭제">
            <div className="flex flex-wrap gap-2">
              {detail && <DeleteButton label={`v${detail.version_no} 삭제`} onConfirm={() => void delVersion(detail.prompt_id)} />}
              <DeleteButton label="노드 삭제 (전체 버전)" onConfirm={() => void delNode(nodeNm)} />
            </div>
          </PaneSection>
        )}
      </PaneBody>
      {nodeNm && (
        <PaneFooter>
          <Button size="sm" className="!w-full" onClick={() => setNewVersion(true)}>
            {detail ? `v${detail.version_no} 에서 새 버전` : '새 버전'}
          </Button>
        </PaneFooter>
      )}
    </>
  );

  return (
    <>
      <Panes left={left} center={center} right={right} leftW={384} rightW={364} storageKey="prompt" />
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
