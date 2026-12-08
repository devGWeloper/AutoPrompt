'use client';

// Datasets 를 워크벤치 배치로: 데이터셋 · 폴더 | 케이스 목록 | 고른 케이스 편집.
// 무엇을 만들고 고치고 옮기는지는 기존 화면과 같은 훅(useDatasetsWorkspace)이 한다.

import { Fragment, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { Input, Select, Textarea } from '@/components/ui/Field';
import { cn } from '@/lib/cn';
import CaseImportModal from '@/components/ragas/CaseImportModal';
import { EMPTY, type Fields } from '@/components/ragas/caseFields';
import {
  DEL_FOLDER_TITLE, DeleteButton, IconBtn, IconDelete, PickBox, UndoToast, strayTitle,
  useDatasetsWorkspace,
} from '@/components/ragas/DatasetsPanel';
import { Chevron, ErrBox, folderLabel, oneLine, PencilIcon, UNFILED } from '@/components/ragas/shared';
import { COUNT_PILL, PaneBody, PaneEmpty, PaneFooter, PaneHeader, Panes, rowCls } from './Panes';

export default function DatasetsWorkbench() {
  const w = useDatasetsWorkspace();
  const {
    datasets, selDataset, setSelDataset, cats, folder, setFolder, cases, loading, selected, busy, error,
    rows, groups, inFolder, noGt, noPurpose, pickedRows, pickedWithPurpose, allPicked, selecting, pickReveal,
    picked, setPicked, togglePick, folderNames, editId, setEditId, edit, setEdit, adding, setAdding, draft, setDraft,
  } = w;

  // 오른쪽 칸에 펼친 케이스의 번호 — 목록에 보이는 번호와 같아야 짝이 맞는다.
  const editRow = groups.flatMap((g) => g.items).find((i) => i.c.case_id === editId) ?? null;

  const startCreate = () => { w.setCreating((v) => !v); w.setNewName(''); w.setNewDesc(''); };
  const cancelCreate = () => { w.setCreating(false); w.setNewName(''); w.setNewDesc(''); };
  const openAdd = () => {
    if (folder !== null && folder !== UNFILED && !draft.category) setDraft((d) => ({ ...d, category: folder }));
    setAdding(true);
    setEditId(null);
  };

  // ---- 왼쪽: 데이터셋 · 폴더 ----------------------------------------------
  const left = (
    <>
      <PaneHeader
        title="데이터셋"
        count={datasets.length}
        actions={<Button variant="secondary" size="sm" onClick={startCreate}>{w.creating ? '취소' : '새로 만들기'}</Button>}
      />
      <PaneBody className="px-2 py-2">
        {w.creating && (
          <div className="mb-1.5 space-y-1.5 rounded-md border border-line bg-surface-2 p-2.5">
            <Input
              autoFocus
              value={w.newName}
              onChange={(e) => w.setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') w.createDataset(); if (e.key === 'Escape') cancelCreate(); }}
              placeholder="이름"
              className="h-8 w-full text-sm"
            />
            <Textarea
              value={w.newDesc}
              onChange={(e) => w.setNewDesc(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') cancelCreate(); }}
              rows={2}
              placeholder="어떤 목적의 테스트인가 — 비워 두면 케이스를 넣을 때 LLM 이 채웁니다"
              className="w-full text-xs"
            />
            <div className="flex justify-end gap-1">
              <Button variant="secondary" size="sm" onClick={cancelCreate}>취소</Button>
              <Button variant="secondary" size="sm" disabled={busy || !w.newName.trim()} onClick={w.createDataset}>만들기</Button>
            </div>
          </div>
        )}

        {datasets.map((d) => {
          const on = selDataset === d.dataset_id;
          if (w.renameId === d.dataset_id) {
            return (
              <div key={d.dataset_id} className="my-1 space-y-1.5 rounded-md border border-line bg-surface-2 p-2.5">
                <Input
                  autoFocus
                  value={w.renameVal}
                  onChange={(e) => w.setRenameVal(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') w.saveDataset(d.dataset_id); if (e.key === 'Escape') w.setRenameId(null); }}
                  placeholder="이름"
                  className="h-8 w-full text-sm"
                />
                <Textarea
                  value={w.descVal}
                  onChange={(e) => w.setDescVal(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Escape') w.setRenameId(null); }}
                  rows={3}
                  placeholder="어떤 목적의 테스트인가"
                  className="w-full text-xs"
                />
                <div className="flex items-center gap-1">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy || w.suggesting}
                    onClick={() => w.suggestPurpose(d.dataset_id)}
                    title="케이스를 LLM 에게 보여 주고 목적 한 줄을 받아 위 칸을 채웁니다 — 저장은 따로 눌러야 합니다"
                  >
                    {w.suggesting ? '요약 중…' : 'LLM 요약'}
                  </Button>
                  <span className="flex-1" />
                  <Button variant="secondary" size="sm" onClick={() => w.setRenameId(null)}>취소</Button>
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => w.saveDataset(d.dataset_id)}>저장</Button>
                </div>
              </div>
            );
          }
          return (
            <div key={d.dataset_id} className={cn(on && 'pb-1.5')}>
              <div className="group relative">
                <button
                  type="button"
                  onClick={() => { setSelDataset(d.dataset_id); setFolder(null); }}
                  className={cn(DS_ROW, 'min-h-9 py-2', !on && 'hover:bg-surface-3')}
                >
                  <Chevron open={on} />
                  <span className={cn('truncate text-[14px] text-ink', on ? 'font-semibold' : 'font-medium')}>{d.dataset_nm}</span>
                  <span className={cn(DS_COUNT, 'group-hover:invisible')}>{d.case_count ?? '—'}</span>
                  {on && !!(d.description ?? '').trim() && (
                    <span className="col-span-2 col-start-2 mt-0.5 line-clamp-2 text-[12px] leading-snug text-muted" title={d.description ?? undefined}>
                      {d.description}
                    </span>
                  )}
                </button>
                <span className="absolute right-1.5 top-1.5 hidden items-center gap-0.5 group-focus-within:flex group-hover:flex">
                  <IconBtn title="이름 · 목적 수정" onClick={() => { w.setRenameId(d.dataset_id); w.setRenameVal(d.dataset_nm); w.setDescVal(d.description ?? ''); }}>
                    <PencilIcon />
                  </IconBtn>
                  <IconDelete title="데이터셋 삭제" onConfirm={() => w.delDataset(d.dataset_id)} />
                </span>
              </div>

              {/* 열린 데이터셋 하나만 폴더를 편다. 폴더 아이콘은 위 이름의 첫 글자에 맞춘다. */}
              {on && (
                <div className="ml-6 space-y-px">
                  <button type="button" onClick={() => setFolder(null)} className={folderRowCls(folder === null)}>
                    <AllIcon />
                    <span className="truncate">전체</span>
                    <span className={DS_COUNT}>{d.case_count ?? ''}</span>
                  </button>
                  {cats.map((c) =>
                    w.folderEditId != null && w.folderEditId === c.type_id ? (
                      <div key={c.type_cd} className="py-0.5">
                        <Input
                          autoFocus
                          value={w.folderVal}
                          onChange={(e) => w.setFolderVal(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') w.cancelFolder.current = true;
                            if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
                          }}
                          onBlur={() => {
                            if (w.cancelFolder.current) { w.cancelFolder.current = false; w.setFolderEditId(null); return; }
                            w.renameFolder(c.type_id!);
                          }}
                          className="h-8 w-full text-sm"
                        />
                      </div>
                    ) : (
                      <div key={c.type_cd} className="group relative">
                        <button type="button" onClick={() => setFolder(c.type_cd)} title={strayTitle(c)} className={folderRowCls(folder === c.type_cd)}>
                          <FolderIcon />
                          <span className="truncate">{folderLabel(c.type_cd)}</span>
                          <span className={cn(DS_COUNT, c.type_id !== null && 'group-hover:invisible')}>{c.case_count}</span>
                        </button>
                        {c.type_id !== null && (
                          <span className="absolute right-1.5 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 group-focus-within:flex group-hover:flex">
                            <IconBtn title="폴더 이름 변경" onClick={() => { w.setFolderEditId(c.type_id!); w.setFolderVal(c.type_cd); }}>
                              <PencilIcon />
                            </IconBtn>
                            <IconDelete title={DEL_FOLDER_TITLE} onConfirm={() => w.delFolder(c.type_id!)} />
                          </span>
                        )}
                      </div>
                    ),
                  )}
                  {w.newFolder === null ? (
                    <button type="button" onClick={() => w.setNewFolder('')} className={cn(folderRowCls(false), '!text-muted hover:!text-ink')}>
                      <PlusIcon />
                      <span>폴더 추가</span>
                    </button>
                  ) : (
                    <div className="py-0.5">
                      <Input
                        autoFocus
                        value={w.newFolder}
                        onChange={(e) => w.setNewFolder(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') w.addFolder(); if (e.key === 'Escape') w.setNewFolder(null); }}
                        onBlur={() => w.setNewFolder(null)}
                        placeholder="이름 입력 후 Enter"
                        className="h-8 w-full text-sm"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {datasets.length === 0 && !w.creating && <PaneEmpty action={<Button size="sm" onClick={startCreate}>새로 만들기</Button>}>아직 데이터셋이 없습니다</PaneEmpty>}
      </PaneBody>
    </>
  );

  // ---- 가운데: 케이스 목록 ------------------------------------------------------
  const center = selected == null ? (
    <PaneEmpty icon="pick">왼쪽에서 데이터셋을 고르세요</PaneEmpty>
  ) : (
    <>
      <PaneHeader
        className="bg-surface"
        title={<>{selected.dataset_nm}{folder !== null && <span className="font-normal text-muted"> / {folderLabel(folder)}</span>}</>}
        count={inFolder.length}
        actions={
          <>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => w.setImporting(true)}>올리기</Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={inFolder.length === 0}
              onClick={() => w.downloadCases(inFolder, folder === null ? null : folderLabel(folder))}
            >
              내려받기
            </Button>
            <Button size="sm" onClick={openAdd}>케이스 추가</Button>
          </>
        }
      />
      {/* 목적 · 검색 줄. 고른 것이 있으면 같은 자리가 고른 것에 대한 동작으로 바뀐다 —
          위에 띠를 하나 더 끼우면 첫 체크 순간 목록이 한 줄 밀린다. */}
      <div className="shrink-0 space-y-2 border-b border-line bg-surface px-4 py-2.5">
        {!!(selected.description ?? '').trim() && (
          <p className="text-[12.5px] leading-snug text-muted">{selected.description}</p>
        )}
        {selecting ? (
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex h-8 cursor-pointer items-center gap-2.5 text-xs text-muted">
              <PickBox
                label="전체 선택"
                checked={allPicked}
                indeterminate={!allPicked}
                onChange={() => setPicked(allPicked ? new Set() : new Set(rows.map((r) => r.c.case_id)))}
              />
              <span><span className="font-semibold tabular-nums text-ink">{pickedRows.length}</span> / {rows.length}건 선택</span>
            </label>
            <span className="ml-auto flex flex-wrap items-center gap-1.5">
              <Select value="" disabled={busy} onChange={(e) => { if (e.target.value) w.movePicked(e.target.value); }} className="h-8 w-32 text-xs">
                <option value="" disabled>폴더 이동</option>
                {folderNames.map((f) => <option key={f} value={f}>{f}</option>)}
                <option value={UNFILED}>폴더 없음</option>
              </Select>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => w.fillPurposes(pickedRows.map((r) => r.c.case_id))} title="고른 데이터의 목적을 다시 짓습니다 — 이미 적힌 것도 덮습니다">
                목적 채우기
              </Button>
              {pickedWithPurpose.length > 0 && (
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => w.clearPurposes(pickedWithPurpose)} title="고른 데이터의 목적을 지웁니다">
                  목적 지우기 <span className="tabular-nums text-muted">{pickedWithPurpose.length}</span>
                </Button>
              )}
              <Button variant="secondary" size="sm" onClick={() => w.downloadCases(pickedRows.map((r) => r.c), `선택${pickedRows.length}건`)}>내려받기</Button>
              <DeleteButton label={`${pickedRows.length}건 삭제`} onConfirm={w.delPicked} />
              <Button variant="secondary" size="sm" onClick={() => setPicked(new Set())}>해제</Button>
            </span>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Input value={w.query} onChange={(e) => w.setQuery(e.target.value)} placeholder="질문 · 정답 · 목적 검색" className="h-8 w-56 text-xs" />
            {noGt > 0 && <span className="rounded-sm bg-surface-3 px-1.5 py-px text-[11.5px] text-muted">정답 없음 {noGt}</span>}
            {inFolder.length > 0 && (
              <Button
                variant="secondary"
                size="sm"
                className="ml-auto"
                disabled={busy}
                onClick={() => w.fillPurposes(inFolder.map((c) => c.case_id))}
                title={`${inFolder.length}건의 목적을 다시 짓습니다` + (noPurpose > 0 ? ` (지금 비어 있는 것 ${noPurpose}건)` : '') + ' — 이미 적힌 목적도 덮습니다. 되돌리기로 되돌릴 수 있습니다'}
              >
                목적 채우기 <span className="tabular-nums text-muted">{inFolder.length}</span>
              </Button>
            )}
          </div>
        )}
      </div>
      <PaneBody>
        {error && <div className="p-4"><ErrBox msg={error} /></div>}
        {loading ? (
          <PaneEmpty icon="none">불러오는 중…</PaneEmpty>
        ) : rows.length === 0 ? (
          cases.length === 0 ? (
          <PaneEmpty
            action={
              <span className="flex gap-2">
                <Button size="sm" onClick={openAdd}>케이스 추가</Button>
                <Button variant="secondary" size="sm" onClick={() => w.setImporting(true)}>올리기</Button>
              </span>
            }
          >
            아직 케이스가 없습니다
          </PaneEmpty>
        ) : (
          <PaneEmpty icon="search">검색 결과가 없습니다</PaneEmpty>
        )
        ) : (
          <div className="bg-surface">
            {groups.map(({ cat, items }) => {
              const ids = items.map((i) => i.c.case_id);
              const nPicked = ids.filter((id) => picked.has(id)).length;
              return (
                <Fragment key={cat}>
                  {folder === null && (
                    <div className="group/case sticky top-0 z-[1] flex h-9 items-center gap-2.5 border-b border-line bg-surface-2/95 px-4 backdrop-blur-sm">
                      <span className={cn('flex transition-opacity', pickReveal)}>
                        <PickBox
                          label={`${folderLabel(cat)} 전체 선택`}
                          checked={nPicked === ids.length}
                          indeterminate={nPicked > 0 && nPicked < ids.length}
                          onChange={() => togglePick(ids, nPicked < ids.length)}
                        />
                      </span>
                      <span className="text-[12.5px] font-semibold text-ink">{folderLabel(cat)}</span>
                      <span className={COUNT_PILL}>{items.length}</span>
                    </div>
                  )}
                  {items.map(({ c, p, n }) => {
                    const on = editId === c.case_id;
                    const checked = picked.has(c.case_id);
                    const gt = (p.groundTruth ?? c.expected_output ?? '').trim();
                    return (
                      <div key={c.case_id} className={cn(rowCls(on), 'group/case flex items-start border-b border-line', checked && !on && 'bg-surface-2')}>
                        <label className={cn('flex shrink-0 cursor-pointer pb-3 pl-4 pr-1 pt-[15px] transition-opacity', pickReveal)}>
                          <PickBox label="선택" checked={checked} onChange={() => togglePick([c.case_id], !checked)} />
                        </label>
                        <button
                          type="button"
                          onClick={() => { setAdding(false); if (editId !== c.case_id) w.openEdit(c); }}
                          className="grid min-w-0 flex-1 grid-cols-[28px_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1.5 py-3 pl-1.5 pr-4 text-left"
                        >
                          <span className="text-[11.5px] tabular-nums text-muted-soft">{n}</span>
                          <span className={cn('line-clamp-2 min-w-0 text-[14px] leading-snug', on ? 'font-semibold text-ink' : 'font-medium text-ink')}>
                            {p.question || <span className="font-normal text-muted">(질문 없음)</span>}
                          </span>
                          <span className="col-start-2 grid min-w-0 grid-cols-[30px_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1 text-[12px]">
                            <span className="text-muted-soft">정답</span>
                            {gt ? (
                              <span className="min-w-0 truncate font-mono text-[11.5px] text-body">{oneLine(gt)}</span>
                            ) : (
                              <span className="text-warn">없음</span>
                            )}
                            {!!c.eval_criteria?.trim() && (
                              <>
                                <span className="text-muted-soft">목적</span>
                                <span className="min-w-0 truncate text-muted">{oneLine(c.eval_criteria)}</span>
                              </>
                            )}
                          </span>
                        </button>
                      </div>
                    );
                  })}
                </Fragment>
              );
            })}
          </div>
        )}
      </PaneBody>
    </>
  );

  // ---- 오른쪽: 고른 케이스 / 새 케이스 ------------------------------------------
  const closeAdd = () => { setDraft(EMPTY); setAdding(false); };
  const right = adding ? (
    <>
      <PaneHeader title="케이스 추가" count={folder !== null && folder !== UNFILED ? folderLabel(folder) : undefined} />
      <PaneBody>
        <CaseForm value={draft} onChange={setDraft} autoFocus categories={folderNames} />
      </PaneBody>
      <PaneFooter className="px-5">
        <Button size="sm" disabled={!draft.question.trim() || busy} onClick={w.addCase}>추가</Button>
        <Button variant="secondary" size="sm" onClick={closeAdd}>취소</Button>
      </PaneFooter>
    </>
  ) : editRow ? (
    <>
      <PaneHeader
        title={<>케이스 <span className="tabular-nums text-muted">#{editRow.n}</span></>}
        count={editRow.c.case_type ? folderLabel(editRow.c.case_type) : undefined}
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => w.duplicate(editRow.c)} title="이 케이스를 새 케이스 칸에 복사합니다">복제</Button>
            <DeleteButton label="삭제" onConfirm={() => w.delCase(editRow.c.case_id)} />
          </>
        }
      />
      <PaneBody>
        <CaseForm value={edit} onChange={setEdit} categories={folderNames} />
      </PaneBody>
      <PaneFooter className="px-5">
        <Button size="sm" disabled={!edit.question.trim() || busy} onClick={() => w.saveCase(editRow.c.case_id)}>저장</Button>
        <Button variant="secondary" size="sm" onClick={() => setEditId(null)}>닫기</Button>
      </PaneFooter>
    </>
  ) : (
    <>
      <PaneHeader title="케이스" />
      {selected && <PaneEmpty icon="pick">목록에서 케이스를 고르세요</PaneEmpty>}
    </>
  );

  return (
    <>
      <Panes left={left} center={center} right={right} leftW={384} rightW="minmax(0,1fr)" storageKey="datasets" />
      <UndoToast toast={w.toast} busy={busy} setToast={w.setToast} setToastHover={w.setToastHover} />
      {w.importing && selected && (
        <CaseImportModal datasetId={selected.dataset_id} datasetName={selected.dataset_nm} onClose={() => w.setImporting(false)} onSaved={w.onImported} />
      )}
    </>
  );
}

// ---- 왼쪽 나무의 조각 ---------------------------------------------------------

/** 데이터셋 · 폴더 줄이 함께 쓰는 세 칸: 아이콘(16) · 이름 · 건수. 건수는 모두 같은 오른쪽 끝에 선다. */
const DS_ROW = 'grid w-full grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-2 rounded-[6px] px-2 text-left transition-colors';
const DS_COUNT = 'text-right text-xs tabular-nums text-muted-soft';
function folderRowCls(on: boolean): string {
  return cn(DS_ROW, 'min-h-8 py-1 text-[13px]', on ? 'bg-accent-soft font-semibold text-accent-deep' : 'text-body hover:bg-surface-3 hover:text-ink');
}

const ico = { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true, className: 'shrink-0 opacity-80' };

function AllIcon() {
  return <svg {...ico}><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" /><rect x="9" y="2.5" width="4.5" height="4.5" rx="1" /><rect x="2.5" y="9" width="4.5" height="4.5" rx="1" /><rect x="9" y="9" width="4.5" height="4.5" rx="1" /></svg>;
}
function FolderIcon() {
  return <svg {...ico}><path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.4 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" /></svg>;
}
function PlusIcon() {
  return <svg {...ico}><path d="M8 3.5v9M3.5 8h9" /></svg>;
}

// ---- 오른쪽 칸의 케이스 폼 -------------------------------------------------------

/** 폼의 한 묶음 — 이름표와 그 아래 입력칸들. 묶음 사이는 선 하나로 가른다. */
function FormGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3 border-b border-line px-5 py-4 last:border-b-0">
      <h3 className="text-[13px] font-semibold text-ink">{title}</h3>
      {children}
    </section>
  );
}

function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="flex items-baseline gap-2 text-[12px] font-medium text-muted">
        {label}
        {hint && <span className="ml-auto text-[11.5px] font-normal text-muted-soft">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

/** 기존 화면의 FieldsEditor 와 같은 값(Fields)을 고친다 — 넓어진 칸에 맞춰 묶음별로 세웠을 뿐이다. */
function CaseForm({ value, onChange, autoFocus, categories }: { value: Fields; onChange: (f: Fields) => void; autoFocus?: boolean; categories: string[] }) {
  const set = (patch: Partial<Fields>) => onChange({ ...value, ...patch });
  const ctxN = value.contexts.split('\n').filter((l) => l.trim()).length;
  return (
    <>
      <FormGroup title="입력">
        <Field label={<>질문 <span className="text-bad">*</span></>}>
          <Textarea autoFocus={autoFocus} value={value.question} onChange={(e) => set({ question: e.target.value })} rows={3} placeholder="평가할 질문" className="w-full text-sm leading-relaxed" />
        </Field>
        <Field label="Contexts" hint={ctxN > 0 ? `${ctxN}줄` : '한 줄에 하나'}>
          <Textarea value={value.contexts} onChange={(e) => set({ contexts: e.target.value })} rows={3} placeholder={'Context 1\nContext 2'} className="w-full text-sm" />
        </Field>
      </FormGroup>
      <FormGroup title="정답">
        <Textarea value={value.groundTruth} onChange={(e) => set({ groundTruth: e.target.value })} rows={8} placeholder="기대 답변" aria-label="정답" className="w-full font-mono text-xs leading-relaxed" />
      </FormGroup>
      <FormGroup title="분류">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_180px]">
          <Field label="목적">
            <Input value={value.criteria} onChange={(e) => set({ criteria: e.target.value })} placeholder="이 케이스로 무엇을 확인하나" className="h-9 w-full text-sm" />
          </Field>
          <Field label="폴더">
            <Select value={value.category} onChange={(e) => set({ category: e.target.value })} className="h-9 !w-full text-sm">
              <option value="">폴더 없음</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
              {value.category !== '' && !categories.includes(value.category) && (
                <option value={value.category}>{value.category} (목록에 없음)</option>
              )}
            </Select>
          </Field>
        </div>
      </FormGroup>
    </>
  );
}
