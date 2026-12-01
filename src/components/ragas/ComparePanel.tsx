'use client';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Select, Textarea } from '@/components/ui/Field';
import type { RagasRunDetail } from '@/lib/types';
import RerunButton from './RerunButton';
import { CompareSummaryDashboard } from './RunSummaryDashboard';
import LastRunPreview from './LastRunPreview';
import { CaseCompareTable, CompareVerdict } from './CompareTable';
import {
  CategorySelect,
  DatasetPurposeLine,
  DatasetSelect,
  EndpointSelect,
  EvalOptions,
  InlineDivider,
  InlineField,
  ScoreToggle,
  SegToggle,
  CancelRunButton,
  ErrBox,
  RUN_TERMINAL,
  RunDurationTag,
  PROMPT_TARGET_ENABLED,
  PendingHint,
  RunProgress,
  SidePair,
  StatusPill,
  VersionSelect,
} from './shared';
import { ModelPicker } from './ModelPicker';
import { PlayIcon } from './RunSetupToolbar';
import { manualDetail, useCompareRun } from './useCompareRun';

export default function ComparePanel() {
  const {
    datasets,
    nodes,
    nodeNm,
    setNodeNm,
    versions,
    verA,
    setVerA,
    verB,
    setVerB,
    datasetId,
    setDatasetId,
    caseType,
    setCaseType,
    folders,
    roles,
    modelsA,
    setModelsA,
    modelsB,
    setModelsB,
    metrics,
    setMetrics,
    scoreOn,
    setScoreOn,
    mode,
    setMode,
    endpoints,
    epA,
    setEpA,
    epB,
    setEpB,
    modelErr,
    source,
    setSource,
    message,
    setMessage,
    expected,
    setExpected,
    callStatus,
    ab,
    callError,
    status,
    detailA,
    detailB,
    picking,
    error,
    liveA,
    liveB,
    rerunning,
    total,
    runMetrics,
    cancelling,
    labA,
    labB,
    dispLabel,
    reloadPair,
    run,
    callAb,
    cancel,
    data,
    sameSides,
    canRun,
    canCall,
    wantsExpected,
  } = useCompareRun();


  return (
    <div className="space-y-5">
      {/* Single 과 같은 카드: 대상(무엇을 A/B 로 가를지)·Agent·입력·실행이 한 줄, 채점이
          다음 줄. 정확히 한 축만 갈린다 — 두 축을 동시에 다르게
          두는 복합 비교는 무엇 때문에 결과가 달라졌는지 알 수 없다. */}
      <Card className="px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <InlineField label="대상">
            <SegToggle
              value={mode}
              onChange={setMode}
              options={[
                { id: 'endpoint', label: 'Default', title: '프롬프트도 모델도 건드리지 않고, 두 Agent 를 지금 상태 그대로 호출합니다' },
                { id: 'model', label: 'Model', title: '같은 Agent 에서 role 별 모델만 A · B 로 바꿉니다' },
                { id: 'version', label: 'Prompt', title: '같은 노드의 두 프롬프트 버전을 차례로 활성화해 비교합니다', disabled: !PROMPT_TARGET_ENABLED },
              ]}
            />
          </InlineField>

          <InlineDivider />

          {mode === 'endpoint' ? (
            // 두 사이드가 각각 등록된 API 하나씩. 프롬프트·모델은 그대로 둔다.
            <>
              <InlineField label="A">
                <EndpointSelect endpoints={endpoints} value={epA} onChange={setEpA} />
              </InlineField>
              <InlineField label="B">
                <EndpointSelect endpoints={endpoints} value={epB} onChange={setEpB} />
              </InlineField>
            </>
          ) : (
            <InlineField label="Agent">
              <EndpointSelect endpoints={endpoints} value={epA} onChange={setEpA} />
              {mode === 'version' && (
                <>
                  <Select variant="chip" value={nodeNm ?? ''} onChange={(e) => setNodeNm(e.target.value)} className="w-40">
                    <option value="" disabled>노드</option>
                    {nodes.map((n) => (<option key={n.node_nm} value={n.node_nm}>{n.node_nm}</option>))}
                  </Select>
                  <VersionSelect versions={versions} value={verA} onChange={setVerA} className="w-28" placeholder="A" />
                  <VersionSelect versions={versions} value={verB} onChange={setVerB} className="w-28" placeholder="B" />
                </>
              )}
            </InlineField>
          )}
          {sameSides && mode !== 'model' && <span className="text-caption text-bad">A ≠ B</span>}

          <InlineDivider />

          <InlineField label="입력">
            <SegToggle
              value={source}
              onChange={setSource}
              options={[{ id: 'dataset', label: '데이터셋' }, { id: 'manual', label: '직접 입력' }]}
            />
            {source === 'dataset' && (
              <>
                <DatasetSelect variant="chip" datasets={datasets} value={datasetId} onChange={setDatasetId} />
                <CategorySelect cats={folders} value={caseType} onChange={setCaseType} />
              </>
            )}
          </InlineField>

          <InlineDivider />

          {/* 실행 버튼은 방금 고른 입력 바로 옆에 선다. */}
          <div className="flex shrink-0 items-center gap-2.5">
            {source === 'dataset' ? (
              <Button
                size="md"
                variant={status === 'running' ? 'secondary' : 'primary'}
                className="!h-[34px] whitespace-nowrap"
                disabled={status === 'running' ? cancelling : !canRun}
                onClick={status === 'running' ? cancel : run}
              >
                {status === 'running' ? (
                  cancelling ? '취소 중…' : '취소'
                ) : (
                  <>
                    <PlayIcon />
                    {data.count != null ? `${data.count}건 비교 실행` : '비교 실행'}
                  </>
                )}
              </Button>
            ) : (
              <Button size="md" variant="primary" className="!h-[34px] whitespace-nowrap" disabled={!canCall} onClick={callAb}>
                {callStatus === 'running' ? '호출 중…' : 'A · B 호출'}
              </Button>
            )}
            {modelErr && <span className="text-caption text-bad">{modelErr}</span>}
            <StatusPill status={source === 'dataset' ? status : callStatus} />
          </div>

          {source === 'dataset' && <DatasetPurposeLine datasets={datasets} datasetId={datasetId} />}
        </div>

        {/* 모델 대상일 때만 A · B role 표가 열린다. 같음 / 다른 role 수는 표 아래가 말한다. */}
        {mode === 'model' && (
          <div className="mt-2.5 border-t border-line pt-2.5">
            <ModelPicker
              roles={roles}
              columns={[
                { key: 'a', label: 'A', drafts: modelsA, onChange: setModelsA },
                { key: 'b', label: 'B', drafts: modelsB, onChange: setModelsB },
              ]}
            />
          </div>
        )}

        {/* 채점은 자기 줄을 쓴다 — 지표가 켜지고 꺼질 때마다 위 줄이 접혀서 실행
            버튼까지 밀려 내려가던 자리다. */}
        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line pt-2.5">
          <InlineField label="채점">
            <ScoreToggle on={scoreOn} onChange={setScoreOn} />
            {scoreOn && (
              <>
                <EvalOptions metrics={metrics} setMetrics={setMetrics} />
                {metrics.length === 0 && <span className="text-caption text-bad">하나 이상</span>}
              </>
            )}
          </InlineField>
        </div>

        {source === 'manual' && (
          <div className="mt-2.5 grid gap-2.5 border-t border-line pt-2.5 sm:grid-cols-2">
            <Textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={3}
              placeholder="메시지 * (A · B 공통)"
              className="w-full text-sm"
            />
            {wantsExpected && (
              <Textarea
                value={expected}
                onChange={(e) => setExpected(e.target.value)}
                rows={3}
                placeholder="기대 정답"
                className="w-full text-sm"
              />
            )}
          </div>
        )}
      </Card>

      {source === 'manual' ? (
        <>
          {callError && <ErrBox msg={callError} />}
          {callStatus === 'idle' && !callError && (
            <LastRunPreview kind="compare" />
          )}
          {callStatus === 'running' && (
            <Card className="px-6 py-12 text-center"><PendingHint label="A · B 순차 호출 중…" /></Card>
          )}
          {ab && callStatus !== 'running' && (
            <Card>
              <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3 text-xs text-muted">
                <h3 className="mr-1 text-sm font-semibold text-ink">Manual Comparison</h3>
                <SidePair a={dispLabel(labA)} b={dispLabel(labB)} />
              </div>
              <div className="p-4">
                <div className="overflow-hidden rounded-sm border border-line bg-surface">
                  <CaseCompareTable
                    detailA={manualDetail(ab.a, ab.question, ab.gt)}
                    detailB={manualDetail(ab.b, ab.question, ab.gt)}
                    labelA={dispLabel(labA)} labelB={dispLabel(labB)}
                    scored={scoreOn}
                    defaultAllOpen
                  />
                </div>
              </div>
            </Card>
          )}
        </>
      ) : (
        <>
      {error && <ErrBox msg={error} />}

      {status === 'idle' && !error && (
        <LastRunPreview kind="compare" />
      )}

      {/* Live A/B streaming while running: both versions' answers appear first, scores fill in. */}
      {status === 'running' && (
        <Card>
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3 text-xs text-muted">
            <h3 className="mr-1 text-sm font-semibold text-ink">Comparison</h3>
            <Badge tone="neutral" dot>RUNNING</Badge>
            <SidePair a={dispLabel(labA)} b={dispLabel(labB)} />
          </div>
          {/* One progress block per side — A and B run as two independent streams
              and routinely sit in different phases. */}
          <div className="grid gap-4 border-b border-line px-4 py-3 sm:grid-cols-2">
            <div>
              <p className="mb-1.5 eyebrow">A</p>
              <RunProgress rows={liveA} total={total} scoreOn={scoreOn} metrics={runMetrics} />
            </div>
            <div>
              <p className="mb-1.5 eyebrow">B</p>
              <RunProgress rows={liveB} total={total} scoreOn={scoreOn} metrics={runMetrics} />
            </div>
          </div>
          <div className="p-4">
            {liveA.length > 0 || liveB.length > 0
              ? <div className="overflow-hidden rounded-sm border border-line bg-surface">
                  <CaseCompareTable
                    detailA={{ results: liveA } as RagasRunDetail}
                    detailB={{ results: liveB } as RagasRunDetail}
                    labelA={dispLabel(labA)} labelB={dispLabel(labB)}
                    scored={scoreOn}
                    rerunning={rerunning ?? undefined}
                  />
                </div>
              : <div className="py-8 text-center"><PendingHint label="답변 생성 중…" /></div>}
          </div>
        </Card>
      )}

      {detailA && detailB && status !== 'running' && (
        <div className="space-y-4">
          <CompareSummaryDashboard
            detailA={detailA}
            detailB={detailB}
            labelA={dispLabel(labA)}
            labelB={dispLabel(labB)}
          />
          <Card>
            <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3 text-xs text-muted">
              <h3 className="mr-1 text-sm font-semibold text-ink">Comparison Detail</h3>
              {nodeNm && <span className="font-medium text-ink">{nodeNm}</span>}
              <SidePair a={dispLabel(labA)} b={dispLabel(labB)} />
              <span className="ml-auto flex items-center gap-2.5">
                <CompareVerdict detailA={detailA} detailB={detailB} />
                <RunDurationTag runs={[detailA, detailB]} />
                <span>Engine {detailA.engine ?? '—'}</span>
                {/* 둘 다 끝났을 때만 재실행 — 한쪽이라도 도는 중이면 취소만 선다. */}
                {RUN_TERMINAL.includes(detailA.status) && RUN_TERMINAL.includes(detailB.status) ? (
                  <RerunButton detail={detailA} detailB={detailB} picking={picking} />
                ) : (
                  <CancelRunButton
                    runs={[
                      { ragas_run_id: detailA.ragas_run_id, status: detailA.status },
                      { ragas_run_id: detailB.ragas_run_id, status: detailB.status },
                    ]}
                    onDone={reloadPair}
                  />
                )}
              </span>
            </div>
            <div className="p-4">
              <div className="overflow-hidden rounded-sm border border-line bg-surface">
                <CaseCompareTable detailA={detailA} detailB={detailB} labelA={dispLabel(labA)} labelB={dispLabel(labB)} picking={picking} />
              </div>
            </div>
          </Card>
        </div>
      )}
        </>
      )}
    </div>
  );
}
