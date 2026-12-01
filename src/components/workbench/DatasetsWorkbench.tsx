'use client';

// Datasets 를 워크벤치 배치로: 데이터셋 · 폴더 | 케이스 목록 | 고른 케이스 편집.
// 무엇을 만들고 고치고 옮기는지는 기존 화면과 같은 훅(useDatasetsWorkspace)이 한다.

import { Fragment } from 'react';
import { Button } from '@/components/ui/Button';
import { Input, Select, Textarea } from '@/components/ui/Field';
import { cn } from '@/lib/cn';
import CaseImportModal from '@/components/ragas/CaseImportModal';
import { EMPTY } from '@/components/ragas/caseFields';
import {
  DEL_FOLDER_TITLE, DeleteButton, FieldsEditor, IconBtn, IconDelete, PickBox, UndoToast, strayTitle,
  useDatasetsWorkspace,
} from '@/components/ragas/DatasetsPanel';
import { ErrBox, folderLabel, oneLine, PencilIcon, UNFILED } from '@/components/ragas/shared';
import { PaneBody, PaneEmpty, PaneHeader, Panes, rowCls } from './Panes';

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
      <PaneBody className="py-1.5">
        {w.creating && (
          <div className="mx-2 mb-1.5 space-y-1.5 rounded-md border border-line bg-surface-2 p-2.5">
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
              <div key={d.dataset_id} className="mx-2 my-1 space-y-1.5 rounded-md border border-line bg-surface-2 p-2.5">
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
            <Fragment key={d.dataset_id}>
              <div className="group relative">
                <button type="button" onClick={() => { setSelDataset(d.dataset_id); setFolder(null); }} title={on ? '전체 케이스' : undefined} className={cn(rowCls(on && folder === null), 'flex items-start gap-2 px-4 py-2')}>
                  <span className="min-w-0 flex-1">
                    <span className={cn('block truncate text-sm', on ? 'font-semibold text-ink' : 'text-ink')}>{d.dataset_nm}</span>
                    {!!(d.description ?? '').trim() && (
                      <span className="mt-0.5 block truncate text-[11.5px] text-muted" title={d.description ?? undefined}>{d.description}</span>
                    )}
                  </span>
                  <span className="mt-0.5 shrink-0 text-xs tabular-nums text-muted-soft group-hover:invisible">{d.case_count ?? '—'}</span>
                </button>
                <span className="absolute right-2 top-1.5 hidden items-center gap-0.5 group-focus-within:flex group-hover:flex">
                  <IconBtn title="이름 · 목적 수정" onClick={() => { w.setRenameId(d.dataset_id); w.setRenameVal(d.dataset_nm); w.setDescVal(d.description ?? ''); }}>
                    <PencilIcon />
                  </IconBtn>
                  <IconDelete title="데이터셋 삭제" onConfirm={() => w.delDataset(d.dataset_id)} />
                </span>
              </div>

              {/* 열린 데이터셋 하나만 폴더를 편다 — 두 나무를 한꺼번에 보는 일이 없다. */}
              {on && (
                <div className="pb-1.5">
                  {cats.map((c) =>
                    w.folderEditId != null && w.folderEditId === c.type_id ? (
                      <div key={c.type_cd} className="py-1 pl-8 pr-2">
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
                        <button
                          type="button"
                          onClick={() => setFolder(c.type_cd)}
                          title={strayTitle(c)}
                          className={cn(rowCls(folder === c.type_cd), 'flex items-center gap-2 py-1.5 pl-8 pr-4 text-[13px]')}
                        >
                          <span className="min-w-0 flex-1 truncate">{folderLabel(c.type_cd)}</span>
                          <span className={cn('shrink-0 text-xs tabular-nums text-muted-soft', c.type_id !== null && 'group-hover:invisible')}>
                            {c.case_count}
                          </span>
                        </button>
                        {c.type_id !== null && (
                          <span className="absolute right-2 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 group-focus-within:flex group-hover:flex">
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
                    <button type="button" onClick={() => w.setNewFolder('')} className="w-full py-1.5 pl-8 pr-4 text-left text-[13px] text-muted-soft transition-colors hover:bg-surface-2 hover:text-ink">
                      폴더 추가
                    </button>
                  ) : (
                    <div className="py-1 pl-8 pr-2">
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
            </Fragment>
          );
        })}
        {datasets.length === 0 && !w.creating && <PaneEmpty>새로 만들기로 첫 데이터셋을 만드세요</PaneEmpty>}
      </PaneBody>
    </>
  );

  // ---- 가운데: 케이스 목록 ------------------------------------------------------
  const center = selected == null ? (
    <PaneEmpty>왼쪽에서 데이터셋을 고르세요</PaneEmpty>
  ) : (
    <>
      <PaneHeader
        className="bg-surface"
        title={<>{selected.dataset_nm}{folder !== null && <span className="font-normal text-muted"> / {folderLabel(folder)}</span>}</>}
        count={`${inFolder.length}건`}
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
          <PaneEmpty>불러오는 중…</PaneEmpty>
        ) : rows.length === 0 ? (
          <PaneEmpty>{cases.length === 0 ? '올리기나 케이스 추가로 케이스를 넣으세요' : '검색 결과가 없습니다'}</PaneEmpty>
        ) : (
          <div className="bg-surface">
            {groups.map(({ cat, items }) => {
              const ids = items.map((i) => i.c.case_id);
              const nPicked = ids.filter((id) => picked.has(id)).length;
              return (
                <Fragment key={cat}>
                  {folder === null && (
                    <div className="group/case sticky top-0 z-[1] flex items-center gap-2.5 border-b border-line bg-surface-2 px-4 py-1.5">
                      <span className={cn('flex transition-opacity', pickReveal)}>
                        <PickBox
                          label={`${folderLabel(cat)} 전체 선택`}
                          checked={nPicked === ids.length}
                          indeterminate={nPicked > 0 && nPicked < ids.length}
                          onChange={() => togglePick(ids, nPicked < ids.length)}
                        />
                      </span>
                      <span className="text-xs font-semibold text-ink">{folderLabel(cat)}</span>
                      <span className="text-[11px] tabular-nums text-muted-soft">{items.length}</span>
                    </div>
                  )}
                  {items.map(({ c, p, n }) => {
                    const on = editId === c.case_id;
                    const checked = picked.has(c.case_id);
                    const gt = (p.groundTruth ?? c.expected_output ?? '').trim();
                    return (
                      <div key={c.case_id} className={cn(rowCls(on), 'group/case flex items-start border-b border-line', checked && !on && 'bg-surface-2')}>
                        <label className={cn('flex shrink-0 cursor-pointer py-3 pl-4 pr-1 transition-opacity', pickReveal)}>
                          <PickBox label="선택" checked={checked} onChange={() => togglePick([c.case_id], !checked)} />
                        </label>
                        <button
                          type="button"
                          onClick={() => { setAdding(false); if (editId !== c.case_id) w.openEdit(c); }}
                          className="grid min-w-0 flex-1 grid-cols-[24px_minmax(0,1fr)_minmax(0,0.8fr)] items-start gap-x-3 py-2.5 pl-2 pr-4 text-left"
                        >
                          <span className="pt-px text-[11.5px] tabular-nums text-muted-soft">{n}</span>
                          <span className="min-w-0 truncate text-sm text-ink">
                            {p.question || <span className="text-muted">(질문 없음)</span>}
                          </span>
                          <span className="min-w-0 truncate pt-0.5 font-mono text-xs text-muted">
                            {gt ? oneLine(gt) : <span className="font-sans text-muted-soft">정답 없음</span>}
                          </span>
                          {!!c.eval_criteria?.trim() && (
                            <span className="col-span-2 col-start-2 mt-1 min-w-0 truncate text-[12px] text-muted">
                              {oneLine(c.eval_criteria)}
                            </span>
                          )}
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
  const right = adding ? (
    <>
      <PaneHeader title="케이스 추가" actions={<Button variant="secondary" size="sm" onClick={() => { setDraft(EMPTY); setAdding(false); }}>닫기</Button>} />
      <PaneBody className="space-y-4 px-4 py-4">
        <FieldsEditor value={draft} onChange={setDraft} autoFocus categories={folderNames} />
        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <Button variant="secondary" size="sm" onClick={() => { setDraft(EMPTY); setAdding(false); }}>취소</Button>
          <Button size="sm" disabled={!draft.question.trim() || busy} onClick={w.addCase}>추가</Button>
        </div>
      </PaneBody>
    </>
  ) : editRow ? (
    <>
      <PaneHeader title={<>케이스 <span className="tabular-nums text-muted">#{editRow.n}</span></>} actions={<Button variant="secondary" size="sm" onClick={() => setEditId(null)}>닫기</Button>} />
      <PaneBody className="space-y-4 px-4 py-4">
        <FieldsEditor value={edit} onChange={setEdit} categories={folderNames} />
        <div className="flex items-center gap-2 border-t border-line pt-3">
          <Button variant="secondary" size="sm" onClick={() => w.duplicate(editRow.c)} title="이 케이스를 새 케이스 칸에 복사합니다">복제</Button>
          <DeleteButton label="삭제" onConfirm={() => w.delCase(editRow.c.case_id)} />
          <Button size="sm" className="ml-auto" disabled={!edit.question.trim() || busy} onClick={() => w.saveCase(editRow.c.case_id)}>저장</Button>
        </div>
      </PaneBody>
    </>
  ) : (
    <>
      <PaneHeader title="케이스" />
      <PaneEmpty>{selected ? '목록에서 케이스를 고르면 여기서 고칩니다' : ' '}</PaneEmpty>
    </>
  );

  return (
    <>
      <Panes left={left} center={center} right={right} leftW={280} rightW="50%" storageKey="datasets" />
      <UndoToast toast={w.toast} busy={busy} setToast={w.setToast} setToastHover={w.setToastHover} />
      {w.importing && selected && (
        <CaseImportModal datasetId={selected.dataset_id} datasetName={selected.dataset_nm} onClose={() => w.setImporting(false)} onSaved={w.onImported} />
      )}
    </>
  );
}

