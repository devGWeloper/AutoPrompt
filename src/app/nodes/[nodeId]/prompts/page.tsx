'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import AppShell from '@/components/ui/AppShell';
import Modal from '@/components/ui/Modal';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Tabs } from '@/components/ui/Tabs';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { SHELL } from '@/lib/layout';
import type { PromptVersionDetail, PromptVersionSummary } from '@/lib/types';
import { EditorTab, HistoryTab, NewVersionModal } from '@/components/prompts/PromptParts';

type Tab = 'editor' | 'history';

export default function NodePromptsPage() {
  // The dynamic segment is the NODE_NM string (folder name is a Next.js artifact;
  // see `[nodeId]` — kept until a clean dev-server-down rename).
  const params = useParams<{ nodeId: string }>();
  const nodeNm = decodeURIComponent(params.nodeId);
  const router = useRouter();

  const [versions, setVersions] = useState<PromptVersionSummary[]>([]);
  const [detail, setDetail] = useState<PromptVersionDetail | null>(null);
  const [tab, setTab] = useState<Tab>('editor');
  const [error, setError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<PromptVersionSummary | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(
    async (selectId?: number) => {
      try {
        const rows = await api.get<PromptVersionSummary[]>(`/nodes/${encodeURIComponent(nodeNm)}/prompts`);
        setVersions(rows);
        const pick = selectId ?? rows[0]?.prompt_id;
        if (pick) setDetail(await api.get<PromptVersionDetail>(`/prompts/${pick}`));
        else setDetail(null);
      } catch (e) {
        setError(e instanceof ApiError ? JSON.stringify(e.detail) : String(e));
      }
    },
    [nodeNm],
  );

  useEffect(() => {
    reload();
  }, [reload]);

  async function selectVersion(id: number) {
    setDetail(await api.get<PromptVersionDetail>(`/prompts/${id}`));
    setTab('editor');
  }

  async function doDelete() {
    if (!confirmDelete) return;
    setBusy(true);
    try {
      await api.del(`/prompts/${confirmDelete.prompt_id}`);
      const deletedId = confirmDelete.prompt_id;
      setConfirmDelete(null);
      // If the open detail was the deleted one, let reload() pick a fallback.
      await reload(detail?.prompt_id === deletedId ? undefined : detail?.prompt_id);
    } catch (e) {
      setError(e instanceof ApiError ? JSON.stringify(e.detail) : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell section="prompts">
    <div className="flex h-full flex-col">

      {/* Breadcrumb strip: the way back sits top-left, where the eye starts and
          directly above the version list — not buried beside the status pills. */}
      <div className="border-b border-line bg-surface">
        <div className={cn(SHELL, 'flex h-11 items-center gap-1.5 px-8')}>
          <button
            onClick={() => router.push('/nodes')}
            className="-ml-2 inline-flex items-center gap-1 rounded-sm px-2 py-1 text-[13px] font-medium text-muted transition-colors hover:bg-surface-3 hover:text-ink"
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" aria-hidden>
              <path d="M15 6 L9 12 L15 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Prompt nodes
          </button>
          <span className="text-line-strong">/</span>
          <span className="truncate text-[13px] font-semibold text-ink">{nodeNm}</span>
        </div>
      </div>

      {error && (
        <div className="mx-8 mt-4 rounded-sm border border-bad-line bg-bad-soft px-4 py-3 text-sm text-bad">
          {error}
        </div>
      )}

      <div className={cn(SHELL, 'flex flex-1 overflow-hidden')}>
        {/* version list */}
        <aside className="w-72 overflow-auto border-r border-line bg-surface p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="eyebrow">Versions</h2>
            <Button size="sm" onClick={() => setShowNew(true)}>+ New version</Button>
          </div>
          <ul className="space-y-1.5">
            {versions.map((v) => (
              <li key={v.prompt_id} className="group/ver relative">
                <button
                  onClick={() => selectVersion(v.prompt_id)}
                  className={
                    'w-full rounded-md border px-3 py-2.5 text-left transition-colors ' +
                    (detail?.prompt_id === v.prompt_id
                      ? 'border-accent bg-accent-soft'
                      : 'border-line hover:bg-surface-2')
                  }
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-sm font-medium text-ink">v{v.version_no}</span>
                  </div>
                  {v.model_nm && (
                    <div className="mt-1 truncate text-[11px] text-muted">{v.model_nm}</div>
                  )}
                  {v.change_summary && (
                    <div className="mt-1 truncate text-xs text-muted">{v.change_summary}</div>
                  )}
                  <div className="mt-1 text-[11px] text-muted">{v.created_dt}</div>
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setConfirmDelete(v);
                  }}
                  title="Delete this version"
                  className="absolute right-2 top-2 rounded-sm border border-line bg-surface px-2 py-1 text-[11px] font-medium text-muted transition-colors hover:border-bad-line hover:bg-bad-soft hover:text-bad"
                >
                  Delete
                </button>
              </li>
            ))}
            {versions.length === 0 && (
              <li className="px-1 py-2 text-sm text-muted-soft">—</li>
            )}
          </ul>
        </aside>

        {/* detail */}
        <main className="flex flex-1 flex-col overflow-hidden">
          {detail ? (
            <>
              <div className="flex items-center justify-between gap-3 border-b border-line bg-surface px-6 py-4">
                <div className="min-w-0">
                  {/* The node name now lives in the breadcrumb above, so the
                      header only carries which version is open. */}
                  <div className="flex items-center gap-2">
                    <h1 className="font-mono text-display-xs text-ink">v{detail.version_no}</h1>
                    {detail.model_nm && <Badge tone="neutral">{detail.model_nm}</Badge>}
                  </div>
                  {detail.change_summary && (
                    <p className="mt-0.5 truncate text-xs text-muted">{detail.change_summary}</p>
                  )}
                </div>
              </div>

              <div className="px-6 pt-5">
                <Tabs
                  items={[
                    { id: 'editor', label: 'Content' },
                    { id: 'history', label: 'History' },
                  ]}
                  value={tab}
                  onChange={setTab}
                />
              </div>

              <div className="flex-1 overflow-auto p-6">
                {tab === 'editor' && (
                  <EditorTab detail={detail} onSaved={() => reload(detail.prompt_id)} />
                )}
                {tab === 'history' && <HistoryTab nodeNm={nodeNm} />}
              </div>
            </>
          ) : (
            <div className="p-8 text-sm text-muted-soft">—</div>
          )}
        </main>
      </div>

      {showNew && (
        <NewVersionModal
          nodeNm={nodeNm}
          base={detail}
          onClose={() => setShowNew(false)}
          onCreated={async (id) => {
            setShowNew(false);
            await reload(id);
          }}
        />
      )}

      <Modal
        open={!!confirmDelete}
        title="Delete version"
        onClose={() => setConfirmDelete(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmDelete(null)}>Cancel</Button>
            <Button variant="danger" onClick={doDelete} disabled={busy}>Delete</Button>
          </>
        }
      >
        <p className="text-body-md text-ink">
          <span className="font-mono">v{confirmDelete?.version_no}</span> 삭제
        </p>
      </Modal>
    </div>
    </AppShell>
  );
}

