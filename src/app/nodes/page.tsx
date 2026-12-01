'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import AppShell from '@/components/ui/AppShell';
import PageHeader from '@/components/ui/PageHeader';
import Modal from '@/components/ui/Modal';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { SHELL } from '@/lib/layout';
import type { FlowCurrent, FlowNode } from '@/lib/types';
import { NewNodeModal } from '@/components/prompts/PromptParts';

export default function NodesPage() {
  const router = useRouter();
  const [flow, setFlow] = useState<FlowCurrent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<FlowNode | null>(null);
  const [busy, setBusy] = useState(false);

  const loadFlow = useCallback(async () => {
    try {
      setFlow(await api.get<FlowCurrent>('/flow/current'));
    } catch (e) {
      setError(e instanceof ApiError ? JSON.stringify(e.detail) : String(e));
    }
  }, []);

  useEffect(() => {
    loadFlow();
  }, [loadFlow]);

  function openNode(node: FlowNode) {
    router.push(`/nodes/${encodeURIComponent(node.node_nm)}/prompts`);
  }

  async function doDelete() {
    if (!confirmDelete) return;
    setBusy(true);
    try {
      await api.del(`/nodes/${encodeURIComponent(confirmDelete.node_nm)}`);
      setConfirmDelete(null);
      await loadFlow();
    } catch (e) {
      setError(e instanceof ApiError ? JSON.stringify(e.detail) : String(e));
    } finally {
      setBusy(false);
    }
  }

  const nodes = flow?.nodes ?? [];

  return (
    <AppShell section="prompts">
      <div className="flex h-full flex-col">
        <div className={cn(SHELL, 'px-8 py-7')}>
          {error && (
            <div className="mb-4 rounded-sm border border-bad-line bg-bad-soft px-4 py-3 text-sm text-bad">{error}</div>
          )}
          <PageHeader
            title={<>Prompt <span className="text-muted-soft">{nodes.length}</span></>}
            right={<Button onClick={() => setShowNew(true)}>+ 노드</Button>}
          />
          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {nodes.map((n) => (
              <li key={n.node_nm} className="group relative">
                <button
                  onClick={() => openNode(n)}
                  className="flex w-full flex-col rounded-md border border-line bg-surface p-6 text-left transition-all hover:border-accent hover:shadow-lift"
                >
                  <div className="flex items-center gap-2 pr-28">
                    <span className="truncate text-display-xs text-ink">{n.node_nm}</span>
                  </div>
                  <p className="mt-1.5 truncate font-mono text-caption-mono text-muted">{n.latest_model_nm ?? '—'}</p>
                </button>
                <div className="absolute right-3 top-3 flex items-center gap-1.5">
                  <Badge tone="accent">v{n.latest_version_no ?? '—'}</Badge>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmDelete(n);
                    }}
                    title="Delete node"
                    className="rounded-sm border border-line bg-surface px-2 py-1 text-[11px] font-medium text-muted transition-colors hover:border-bad-line hover:bg-bad-soft hover:text-bad"
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
            {flow && nodes.length === 0 && <li className="text-body-sm text-muted-soft">—</li>}
          </ul>
        </div>
      </div>

      {showNew && (
        <NewNodeModal
          existing={nodes.map((n) => n.node_nm)}
          onClose={() => setShowNew(false)}
          onCreated={(nodeNm) => router.push(`/nodes/${encodeURIComponent(nodeNm)}/prompts`)}
        />
      )}

      <Modal
        open={!!confirmDelete}
        title="Delete node"
        onClose={() => setConfirmDelete(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmDelete(null)}>Cancel</Button>
            <Button variant="danger" onClick={doDelete} disabled={busy}>Delete</Button>
          </>
        }
      >
        <p className="text-body-md text-ink">
          <span className="font-mono">{confirmDelete?.node_nm}</span> · 전체 버전 삭제
        </p>
      </Modal>
    </AppShell>
  );
}

