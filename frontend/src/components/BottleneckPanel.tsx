import { useLayoutEffect, useRef, useState } from 'react';
import type { PlanStatement, QueryPlan } from '../api/executionPlanApi';
import { analyzeBottlenecks, bottleneckLimitation, candidateGuidance, candidateHoldText, holdLabels, metricDefinitions,
  metrics, metricValue, reviewGroups, reviewLimit, timeBasisLabels, type BottleneckAnalysis, type BottleneckCandidate,
  type Hold, type Metric } from '../bottleneckAnalysis';
import { planEvidenceLabel } from '../planDiagnostics';

type Props = {
  statement: PlanStatement;
  plan?: QueryPlan;
  linkedSql?: PlanDiagnosticLink;
  openIndex?: (operatorKey: string) => void;
  requested?: object;
  navigate: (operatorKey?: string, planKey?: string) => void;
};
export type PlanDiagnosticLink = { kind: 'automatic' | 'manual'; counts: { rule: string; count: number }[] }[];
const pageSize = 30;
const rankingPageSize = 10;

export function BottleneckPanel({ statement, plan, linkedSql, navigate, openIndex, requested }: Props) {
  const [open, setOpen] = useState(false);
  const heading = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (requested) { setOpen(true); heading.current?.focus(); }
  }, [requested]);
  return <details open={open} className="report-group bottleneck-panel" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary ref={heading} tabIndex={0}>병목 후보 분석</summary>
    {open && <BottleneckReview key={plan?.planKey ?? 'statement'} statement={statement} plan={plan}
      linkedSql={linkedSql} navigate={navigate} openIndex={openIndex} />}
  </details>;
}

function CandidateDetails({ candidate }: { candidate: BottleneckCandidate }) {
  const op = candidate.op;
  const workers = op?.workerCounters ?? [];
  const [workerPage, setWorkerPage] = useState(0);
  const lookup = candidate.diagnostics.find(diagnostic => diagnostic.lookup)?.lookup;
  return <>
    {candidate.diagnostics.length > 0 && <ul>{candidate.diagnostics.map(item => <li key={item.diagnosticId}>
      <strong>{item.ruleId}</strong> · {planEvidenceLabel(item)} · {item.evidenceType === 'xml-warning' ? '명시적 경고' : '검토 근거'}
    </li>)}</ul>}
    {op && <ul>
      {metrics.map(metric => {
        const observation = candidate.observations?.[metric];
        const hold = candidateHoldText(candidate, metric);
        return <li key={metric}>{metricDefinitions[metric].label} · {metricDefinitions[metric].source}
          {observation?.value !== undefined ? ' · ' + metricValue(observation.value) + ' ' + metricDefinitions[metric].unit : ''}
          {observation?.timeBasis ? ' · ' + timeBasisLabels[observation.timeBasis] : ''}
          {hold ? ' · 비교 보류 · ' + hold : ''}</li>;
      })}
      {op.estimateCpu != null && <li>옵티마이저 추정 CPU 비용 {op.estimateCpu}</li>}
      {op.estimateIo != null && <li>옵티마이저 추정 IO 비용 {op.estimateIo}</li>}
      {candidate.returnedPercent !== undefined && <li>읽은 행 대비 반환 비율 {candidate.returnedPercent}% (계산)</li>}
      {candidate.rowsPerExecution !== undefined && <li>실행당 평균 반환 행 {candidate.rowsPerExecution}행/회 (계산)</li>}
      {candidate.logicalReadsPerExecution !== undefined && <li>실행당 평균 논리적 읽기 {candidate.logicalReadsPerExecution}페이지/회 (계산)</li>}
      {lookup?.parentNestedLoopsKey && <li>XML 트리에서 Nested Loops의 직접 하위 입력으로 기록됨</li>}
    </ul>}
    {workers.length > 0 && <details>
      <summary>작업자 원본 카운터 ({workers.length})</summary>
      <ul>{workers.slice(workerPage * 20, (workerPage + 1) * 20).map((worker, index) => <li key={index}>
        <strong>Thread {worker.thread ?? '미기록'}</strong>{worker.brickId != null && ` · BrickId ${worker.brickId}`}
        <div>모드 {worker.executionMode ?? '미기록'} · CPU {worker.cpuTimeMs ?? '미기록'} ms · 경과 {worker.elapsedTimeMs ?? '미기록'} ms</div>
        <div>논리 {worker.actualLogicalReads ?? '미기록'} · 물리 {worker.actualPhysicalReads ?? '미기록'} · 미리 읽기 {worker.actualReadAheads ?? '미기록'} 페이지</div>
        <div>읽은 행 {worker.actualRowsRead ?? '미기록'} · 반환 행 {worker.actualRows ?? '미기록'} · 실행 {worker.actualExecutions ?? '미기록'} 회</div>
        <div>재바인드 {worker.actualRebinds ?? '미기록'} · 되감기 {worker.actualRewinds ?? '미기록'} · 스캔 종료 {worker.actualEndOfScans ?? '미기록'} 회</div>
        <div>실제 스캔 {worker.actualScans ?? '미기록'} 회</div>
      </li>)}</ul>
      {workers.length > 20 && <div className="plan-pages">
        <button type="button" disabled={workerPage === 0} onClick={() => setWorkerPage(workerPage - 1)}>이전 작업자</button>
        <button type="button" disabled={(workerPage + 1) * 20 >= workers.length}
          onClick={() => setWorkerPage(workerPage + 1)}>다음 작업자</button>
      </div>}
    </details>}
    <h5>검증 방법과 의미 변경 위험</h5>
    <ul>{candidateGuidance(candidate).map(text => <li key={text}>{text}</li>)}</ul>
    {candidate.diagnostics.some(item => item.limitations.length) && <ul>
      {[...new Set(candidate.diagnostics.flatMap(item => item.limitations))].map(text => <li key={text}>{text}</li>)}
    </ul>}
  </>;
}

function candidateLabel(candidate: BottleneckCandidate, plan?: QueryPlan) {
  const op = candidate.op;
  if (!op) return plan ? `QueryPlan ${plan.planIndex} 범위` : 'Statement 범위';
  const name = op.category !== '기타' ? op.category : op.physicalOp ?? '연산자';
  return `${name} · NodeId ${op.nodeId ?? '미기록'}`;
}

function CandidateList({ analysis, navigate, openIndex }: {
  analysis: BottleneckAnalysis; navigate: Props['navigate']; openIndex?: Props['openIndex'];
}) {
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState<string>();
  const start = page * pageSize;
  const { candidates, plan } = analysis;
  return <>
    <h4>검토 후보 {candidates.length}개</h4>
    {candidates.length === 0 && <p>이 범위에 표시할 검토 후보가 없습니다.</p>}
    {candidates.slice(start, start + pageSize).map(candidate => {
      const label = candidateLabel(candidate, plan);
      return <article className="plan-diagnostic" key={candidate.key}>
        <p><strong>{label}</strong> · {reviewGroups[candidate.group]}</p>
        <p>{candidate.diagnostics.length}개 PLAN 근거
          {candidate.topMetrics.length > 0 && ' · 상위 기록 ' + candidate.topMetrics.map(metric => metricDefinitions[metric].label).join(', ')}</p>
        <div className="plan-pages">
          <button type="button" aria-expanded={expanded === candidate.key}
            onClick={() => setExpanded(expanded === candidate.key ? undefined : candidate.key)}>후보 근거 보기</button>
          <button type="button" onClick={() => navigate(candidate.op?.operatorKey, plan?.planKey)}>
            {candidate.op ? '연산자 상세로 이동' : '분석 범위로 이동'}
          </button>
          {openIndex && candidate.op?.indexAccess && candidate.op.operatorKey &&
            <button type="button" onClick={() => openIndex(candidate.op!.operatorKey!)}>인덱스 검토로 이동</button>}
        </div>
        {expanded === candidate.key && <CandidateDetails candidate={candidate} />}
      </article>;
    })}
    {candidates.length > pageSize && <div className="plan-pages">
      <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>이전 후보</button>
      <span aria-live="polite">{start + 1}–{Math.min(start + pageSize, candidates.length)} / {candidates.length}</span>
      <button type="button" disabled={start + pageSize >= candidates.length} onClick={() => setPage(page + 1)}>다음 후보</button>
    </div>}
  </>;
}

function BottleneckReview({ statement, plan, navigate, linkedSql, openIndex }: Props) {
  const [metric, setMetric] = useState<Metric>('logical');
  const [page, setPage] = useState(0);
  const analysis = analyzeBottlenecks(statement, plan);
  const statementAnalysis = analyzeBottlenecks(statement);
  const ranking = analysis.rankings[metric];
  const definition = metricDefinitions[metric];
  const start = page * rankingPageSize;
  return <>
    <p>배치 {statement.batch} · 문장 {statement.id}{plan && ` · QueryPlan ${plan.planIndex}`} · 연산자 {analysis.operators}개
      {' · 명시적 PLAN 경고 '}{analysis.warningCount}개</p>
    <p>{bottleneckLimitation}</p>
    {linkedSql?.length ? <div>
      <h4>연결된 SQL 문장의 정적 진단</h4>
      {linkedSql.map((link, i) => <p key={i}>{link.kind === 'manual' ? '사용자 연결' : '자동 연결'} · {
        link.counts.map(({ rule, count }) => `${rule} ${count}개`).join(', ') || '진단 0개'}</p>)}
      <p>SQL 진단의 범위는 문장입니다. 개별 연산자와 원인 관계를 확인하려면 추가 근거가 필요합니다.</p>
    </div> : null}
    {plan && <>
      {plan.timeStats && <p>QueryTimeStats · 계획 CPU {plan.timeStats.cpuTimeMs ?? '미기록'} ms · 계획 경과 {plan.timeStats.elapsedTimeMs ?? '미기록'} ms</p>}
      {statement.estimatedCost != null && <p>옵티마이저 문장 추정 비용 {statement.estimatedCost}</p>}
      <h4>지표별 검토 순위</h4>
      <label>검토 지표 <select value={metric} onChange={event => {
        setMetric(event.target.value as Metric);
        setPage(0);
      }}>{metrics.map(key => <option key={key} value={key}>{metricDefinitions[key].label}</option>)}</select></label>
      <p aria-live="polite">{definition.source} · {definition.unit} · 비교 가능 {ranking.rows.length}개 ·
        {' '}보류 {analysis.operators - ranking.rows.length}개</p>
      {ranking.timeBasis && <p>{timeBasisLabels[ranking.timeBasis]} · 직렬 단일 작업자</p>}
      {ranking.rows.length === 1 && <p>비교 가능한 연산자가 하나여서 상대 순위 해석이 제한됩니다.</p>}
      <ul>{Object.entries(ranking.holds).map(([reason, count]) => <li key={reason}>{holdLabels[reason as Hold]} · {count}개</li>)}</ul>
      {ranking.rows.length > 0 && <div className="plan-table-scroll" role="region" tabIndex={0} aria-label="병목 후보 순위 표">
        <table><thead><tr><th>순위</th><th>연산자</th><th>기록값 ({definition.unit})</th></tr></thead>
          <tbody>{ranking.rows.slice(start, start + rankingPageSize).map(row => <tr key={row.candidate.key}>
            <td>{row.rank}</td><td><button type="button" onClick={() => navigate(row.candidate.key, plan.planKey)}>
              {candidateLabel(row.candidate)}</button></td><td>{metricValue(row.value)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {ranking.rows.length > rankingPageSize && <div className="plan-pages">
        <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>이전 순위</button>
        <span aria-live="polite">{start + 1}–{Math.min(start + rankingPageSize, ranking.rows.length)} / {ranking.rows.length}</span>
        <button type="button" disabled={start + rankingPageSize >= ranking.rows.length} onClick={() => setPage(page + 1)}>다음 순위</button>
      </div>}
      <p>런타임 상위 근거는 양수 기록 {reviewLimit}위 이내이며 동점을 포함합니다. 추정 비용은 옵티마이저 기록입니다.</p>
    </>}
    <CandidateList analysis={analysis} navigate={navigate} openIndex={openIndex} />
    {plan && statementAnalysis.candidates.length > 0 && <section aria-label="문장 범위 병목 검토">
      <CandidateList analysis={statementAnalysis} navigate={navigate} />
    </section>}
  </>;
}
