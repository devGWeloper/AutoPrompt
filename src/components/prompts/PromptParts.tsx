'use client';

// 프롬프트 노드 · 버전 화면의 조각들. /nodes 페이지와 워크벤치가 같이 쓴다
// (Next 의 page 파일은 기본 내보내기 말고는 내보낼 수 없어 여기로 옮겼다).

import { useEffect, useMemo, useState, type ChangeEventHandler } from 'react';
import Modal from '@/components/ui/Modal';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input, Textarea } from '@/components/ui/Field';
import { ModelSelect } from '@/components/ui/ModelSelect';
import { api, ApiError } from '@/lib/api';
import type { AuditLog, PromptVersionDetail } from '@/lib/types';

export function EditorTab({
  detail,
  onSaved,
}: {
  detail: PromptVersionDetail;
  onSaved: () => void;
}) {
  const [system, setSystem] = useState(detail.system_prompt ?? '');
  const [user, setUser] = useState(detail.user_prompt ?? '');
  const [model, setModel] = useState(detail.model_nm ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setSystem(detail.system_prompt ?? '');
    setUser(detail.user_prompt ?? '');
    setModel(detail.model_nm ?? '');
    setErr(null);
  }, [detail.prompt_id, detail.system_prompt, detail.user_prompt, detail.model_nm]);

  const dirty =
    system !== (detail.system_prompt ?? '') ||
    user !== (detail.user_prompt ?? '') ||
    model !== (detail.model_nm ?? '');

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      await api.put(`/prompts/${detail.prompt_id}`, {
        system_prompt: system,
        user_prompt: user,
        model_nm: model.trim() || null,
      });
      onSaved();
    } catch (e) {
      setErr(e instanceof ApiError ? JSON.stringify(e.detail) : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {err && <div className="rounded-sm border border-bad-line bg-bad-soft px-3 py-2 text-sm text-bad">{err}</div>}
      <div>
        <div className="mb-1.5">
          <span className="text-sm font-medium text-ink">Model</span>
        </div>
        <ModelSelect value={model} onChange={setModel} className="w-full" />
      </div>
      <PromptField
        label="System prompt"
        value={system}
        onChange={(e) => setSystem(e.target.value)}
        rows={10}
      />
      <PromptField
        label="User prompt"
        value={user}
        onChange={(e) => setUser(e.target.value)}
        rows={8}
        placeholder={'{{name}}'}
      />
      <div className="flex justify-end">
        <Button onClick={save} disabled={!dirty || busy}>{busy ? 'Saving…' : 'Save prompt'}</Button>
      </div>
    </div>
  );
}

function PromptField({
  label,
  value,
  onChange,
  rows,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: ChangeEventHandler<HTMLTextAreaElement>;
  rows: number;
  placeholder?: string;
}) {
  return (
    <div>
      <div className="mb-1.5">
        <span className="text-sm font-medium text-ink">{label}</span>
      </div>
      <Textarea
        value={value}
        onChange={onChange}
        rows={rows}
        placeholder={placeholder}
        className="w-full font-mono text-sm leading-relaxed"
      />
    </div>
  );
}

const ACTION_META: Record<string, { label: string; tone: 'neutral' | 'accent' | 'ok' | 'bad' }> = {
  CREATE: { label: 'Create', tone: 'accent' },
  UPDATE: { label: 'Update', tone: 'neutral' },
  ACTIVATE: { label: 'Activate', tone: 'ok' },
  DELETE: { label: 'Delete', tone: 'bad' },
};

function parseJson(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown): string => (v == null ? '' : String(v));

const TEXT_FIELDS = ['system_prompt', 'user_prompt'];
const FIELD_LABEL: Record<string, string> = {
  system_prompt: 'System prompt',
  user_prompt: 'User prompt',
  model_nm: 'Model',
  version_no: 'Version',
  change_summary: 'Change summary',
  change_reason: 'Change reason',
  active_version_no: 'Active version',
  summary: 'Summary',
};

function AuditDetail({ log }: { log: AuditLog }) {
  const before = parseJson(log.before_value);
  const after = parseJson(log.after_value);
  const keys = Array.from(
    new Set([...(before ? Object.keys(before) : []), ...(after ? Object.keys(after) : [])]),
  ).filter((k) => !['prompt_id', 'node_nm', 'active_prompt_id'].includes(k));

  if (!keys.length) {
    if (!log.before_value && !log.after_value) return null;
    return (
      <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-sm bg-surface-2 p-2 text-xs text-muted">
        {log.after_value ?? log.before_value}
      </pre>
    );
  }

  return (
    <dl className="mt-2 space-y-2">
      {keys.map((k) => {
        const b = str(before?.[k]);
        const a = str(after?.[k]);
        if (!b && !a) return null;
        const label = FIELD_LABEL[k] ?? k;
        if (TEXT_FIELDS.includes(k)) {
          const changed = b !== a;
          return (
            <div key={k}>
              <dt className="eyebrow">{label}</dt>
              <dd className="mt-0.5 grid gap-1">
                {changed && b && (
                  <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded-sm border border-bad-line bg-bad-soft p-2 text-xs text-bad">
                    − {b}
                  </pre>
                )}
                <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded-sm border border-ok-line bg-ok-soft p-2 text-xs text-ok">
                  {changed && b ? '+ ' : ''}{a || '(empty)'}
                </pre>
              </dd>
            </div>
          );
        }
        return (
          <div key={k} className="flex gap-2 text-xs">
            <dt className="font-medium text-muted">{label}:</dt>
            <dd className="text-ink">{b && a && b !== a ? `${b} → ${a}` : a || b}</dd>
          </div>
        );
      })}
    </dl>
  );
}

export function HistoryTab({ nodeNm }: { nodeNm: string }) {
  const [logs, setLogs] = useState<AuditLog[] | null>(null);
  useEffect(() => {
    api
      .get<AuditLog[]>(`/nodes/${encodeURIComponent(nodeNm)}/audit-logs?limit=100`)
      .then(setLogs)
      .catch(() => setLogs([]));
  }, [nodeNm]);
  if (logs === null) return <div className="text-sm text-muted-soft">…</div>;
  if (!logs.length) return <div className="text-sm text-muted-soft">—</div>;
  return (
    <ul className="space-y-2.5">
      {logs.map((l) => {
        const meta = ACTION_META[l.action] ?? { label: l.action, tone: 'neutral' as const };
        return (
          <li key={l.log_id} className="rounded-sm border border-line bg-surface p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={meta.tone}>{meta.label}</Badge>
              <span className="text-xs font-medium text-ink">{l.created_by}</span>
              <span className="font-mono text-xs text-muted">{l.target_table}#{l.target_id}</span>
              <span className="ml-auto text-xs text-muted">{l.created_dt}</span>
            </div>
            <AuditDetail log={l} />
          </li>
        );
      })}
    </ul>
  );
}

export function NewVersionModal({
  nodeNm,
  base,
  onClose,
  onCreated,
}: {
  nodeNm: string;
  base: PromptVersionDetail | null;
  onClose: () => void;
  onCreated: (promptId: number) => void;
}) {
  const [system, setSystem] = useState(base?.system_prompt ?? '');
  const [user, setUser] = useState(base?.user_prompt ?? '');
  const [model, setModel] = useState(base?.model_nm ?? '');
  const [summary, setSummary] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const valid = useMemo(
    () => (system.trim() || user.trim()) && summary.trim() && reason.trim(),
    [system, user, summary, reason],
  );

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const created = await api.post<PromptVersionDetail>(`/nodes/${encodeURIComponent(nodeNm)}/prompts`, {
        system_prompt: system,
        user_prompt: user,
        model_nm: model.trim() || null,
        change_summary: summary,
        change_reason: reason,
      });
      onCreated(created.prompt_id);
    } catch (e) {
      setErr(e instanceof ApiError ? JSON.stringify(e.detail) : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title="New prompt version"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={!valid || busy}>Save</Button>
        </>
      }
    >
      {err && <div className="mb-3 rounded-sm border border-bad-line bg-bad-soft px-3 py-2 text-xs text-bad">{err}</div>}
      <label className="mb-3 block">
        <span className="text-sm font-medium text-ink">Model</span>
        <ModelSelect value={model} onChange={setModel} className="mt-1 w-full" />
      </label>
      <label className="mb-3 block">
        <span className="text-sm font-medium text-ink">System prompt</span>
        <Textarea value={system} onChange={(e) => setSystem(e.target.value)} rows={7} className="mt-1 w-full font-mono" />
      </label>
      <label className="mb-3 block">
        <span className="text-sm font-medium text-ink">
          User prompt
        </span>
        <Textarea value={user} onChange={(e) => setUser(e.target.value)} rows={6} placeholder={'{{name}}'} className="mt-1 w-full font-mono" />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className="text-sm font-medium text-ink">Change summary *</span>
          <Input value={summary} onChange={(e) => setSummary(e.target.value)} className="mt-1 w-full" />
        </label>
        <label className="block">
          <span className="text-sm font-medium text-ink">Change reason *</span>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 w-full" />
        </label>
      </div>
    </Modal>
  );
}


export function NewNodeModal({
  existing,
  onClose,
  onCreated,
}: {
  existing: string[];
  onClose: () => void;
  onCreated: (nodeNm: string) => void;
}) {
  const [nodeNm, setNodeNm] = useState('');
  const [system, setSystem] = useState('');
  const [user, setUser] = useState('');
  const [model, setModel] = useState('');
  const [summary, setSummary] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const duplicate = useMemo(
    () => existing.includes(nodeNm.trim()),
    [existing, nodeNm],
  );
  const valid = useMemo(
    () => nodeNm.trim() && !duplicate && (system.trim() || user.trim()) && summary.trim() && reason.trim(),
    [nodeNm, duplicate, system, user, summary, reason],
  );

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      await api.post<PromptVersionDetail>('/nodes', {
        node_nm: nodeNm.trim(),
        system_prompt: system,
        user_prompt: user,
        model_nm: model.trim() || null,
        change_summary: summary,
        change_reason: reason,
      });
      onCreated(nodeNm.trim());
    } catch (e) {
      setErr(e instanceof ApiError ? JSON.stringify(e.detail) : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title="New node"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={!valid || busy}>Create</Button>
        </>
      }
    >
      {err && <div className="mb-3 rounded-sm border border-bad-line bg-bad-soft px-3 py-2 text-xs text-bad">{err}</div>}
      <label className="mb-3 block">
        <span className="text-sm font-medium text-ink">Node name (NODE_NM) *</span>
        <Input value={nodeNm} onChange={(e) => setNodeNm(e.target.value)} placeholder="e.g. router" className="mt-1 w-full font-mono" />
        {duplicate && <span className="mt-1 block text-xs text-bad">This node name already exists.</span>}
      </label>
      <label className="mb-3 block">
        <span className="text-sm font-medium text-ink">Model</span>
        <ModelSelect value={model} onChange={setModel} className="mt-1 w-full" />
      </label>
      <label className="mb-3 block">
        <span className="text-sm font-medium text-ink">System prompt</span>
        <Textarea value={system} onChange={(e) => setSystem(e.target.value)} rows={7} className="mt-1 w-full font-mono" />
      </label>
      <label className="mb-3 block">
        <span className="text-sm font-medium text-ink">
          User prompt
        </span>
        <Textarea value={user} onChange={(e) => setUser(e.target.value)} rows={6} placeholder={'{{name}}'} className="mt-1 w-full font-mono" />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className="text-sm font-medium text-ink">Change summary *</span>
          <Input value={summary} onChange={(e) => setSummary(e.target.value)} className="mt-1 w-full" />
        </label>
        <label className="block">
          <span className="text-sm font-medium text-ink">Change reason *</span>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 w-full" />
        </label>
      </div>
    </Modal>
  );
}

