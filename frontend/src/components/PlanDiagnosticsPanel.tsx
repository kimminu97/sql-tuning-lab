import { useMemo, useState } from 'react';
import type { PlanDiagnostic, PlanDiagnosticRule, PlanOperator, PlanResult } from '../api/executionPlanApi';
import { advancedPlanRuleIds, cardinalityHoldLabels, legacyPlanRuleIds, planEvidenceLabel, planRuleIds, spillFields, spillKinds, summarizePlanDiagnostics } from '../planDiagnostics';
import { missing } from './ExecutionPlanTree';
import { AdvancedPlanDetails } from './AdvancedPlanDetails';

const pageSize = 30;
const runtime = { present: '있음', absent: '없음', unknown: '확인 불가' };
const counterLabels: Record<string, string> = {
  SpillLevel: 'SpillLevel', SpilledThreadCount: 'SpilledThreadCount (작업자 수)',
  GrantedMemoryKb: 'GrantedMemoryKb (KB)', UsedMemoryKb: 'UsedMemoryKb (KB)',
  WritesToTempDb: 'WritesToTempDb (XML 카운터)', ReadsFromTempDb: 'ReadsFromTempDb (XML 카운터)',
};

export function PlanDiagnosticsPanel({ result, onNavigate }: {
  result: PlanResult; onNavigate: (diagnostic: PlanDiagnostic) => void;
}) {
  const [page, setPage] = useState(0);
  const [rule, setRule] = useState<PlanDiagnosticRule | ''>('');
  const summary = useMemo(() => summarizePlanDiagnostics(result.statements), [result]);
  const all = useMemo(() => result.statements.flatMap(statement => {
    const plans = new Map(statement.queryPlans?.map(plan => [plan.planKey, plan.planIndex]));
    const nodes = new Map(statement.operators.map(op => [op.operatorKey, op]));
    return (statement.diagnostics ?? []).map(diagnostic => ({
      diagnostic,
      operator: diagnostic.operatorKey ? nodes.get(diagnostic.operatorKey) : undefined,
      location: '배치 ' + statement.batch + ' · 문장 ' + (statement.statementIndex ?? statement.id) +
        (diagnostic.planKey ? ' · QueryPlan ' + (plans.get(diagnostic.planKey) ?? missing) : '') +
        (diagnostic.operatorKey ? ' · NodeId ' + (nodes.get(diagnostic.operatorKey)?.nodeId ?? missing) : ''),
    }));
  }), [result]);
  const entries = useMemo(() => rule ? all.filter(item => item.diagnostic.ruleId === rule) : all, [all, rule]);
  const start = page * pageSize;
  return <section className="plan-diagnostics" aria-label="계획 진단">
    <h3>계획 진단</h3>
    {summary.available ? <>
      <p>{legacyPlanRuleIds.map(rule => rule + ' ' + summary.count[rule] + '건').join(' · ')}</p>
      <p>{advancedPlanRuleIds.map(rule => rule + ' ' + summary.count[rule] + '건').join(' · ')}</p>
      <p>명시적 XML 경고 진단 {summary.warningCount}건 · 정보성 근거 {summary.infoCount}건 · 행 수 검토 신호 {summary.reviewCount}건 · 신규·형식 판단 보류 {summary.holdCount}건</p>
      <p>0건은 해당 파일의 지원 구조에서 기록을 찾지 못했다는 뜻입니다.</p>
      <p>전체 파일 · 지원되는 Showplan 요소 · 런타임 정보 {runtime[result.planInformation.runtimeStatus]} · 행 수 비교 보류 {summary.held}개</p>
      {summary.count.PLAN002 === 0 && <p>기록된 Spill 경고 없음</p>}
      {summary.held > 0 && <details>
        <summary>행 수 비교 보류 사유</summary>
        <ul>{summary.holds.map(([reason, count]) => <li key={reason}>{cardinalityHoldLabels[reason]} · {count}개</li>)}</ul>
      </details>}
      {!!all.length && <label>계획 진단 규칙 <select value={rule} onChange={event => {
        setRule(event.target.value as typeof rule);
        setPage(0);
      }}>
        <option value="">전체 규칙</option>
        {planRuleIds.map(id => <option key={id} value={id}>{id}</option>)}
      </select></label>}
      {entries.length === 0 ? <p>지원 범위에서 기록된 진단 없음</p> :
        <ol className="plan-diagnostic-list">{entries.slice(start, start + pageSize).map(({ diagnostic, location, operator }) =>
          <li key={diagnostic.diagnosticId}>
            <button type="button" className="plan-diagnostic-link" onClick={() => onNavigate(diagnostic)}>
              <strong>{diagnostic.ruleId} · {diagnostic.ruleName}</strong><span>{location} ↗</span>
            </button>
            <p>{planEvidenceLabel(diagnostic)} · 성능 영향 미측정</p>
            <DiagnosticDetails diagnostic={diagnostic} operator={operator} />
          </li>)}</ol>}
      {entries.length > pageSize && <div className="plan-pages">
        <button type="button" aria-disabled={page === 0} onClick={() => { if (page) setPage(page - 1); }}>이전 계획 진단</button>
        <span role="status">{start + 1}–{Math.min(entries.length, start + pageSize)} / {entries.length}</span>
        <button type="button" aria-disabled={start + pageSize >= entries.length}
          onClick={() => { if (start + pageSize < entries.length) setPage(page + 1); }}>다음 계획 진단</button>
      </div>}
    </> : <p>계획 진단 정보 없음</p>}
  </section>;
}

function DiagnosticDetails({ diagnostic, operator }: { diagnostic: PlanDiagnostic; operator?: PlanOperator }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>근거 및 검토 절차</summary>
    {open && <>
    <p>{diagnostic.description}</p>
    {diagnostic.scalarSource && <p>{diagnostic.scalarSource === 'convert-attribute'
      ? 'ScalarOperator / Convert @Implicit' : 'ScalarOperator @ScalarString'}</p>}
    {diagnostic.spillRecords?.map((record, index) => {
      const kind = spillKinds.find(value => value === record.kind);
      return kind && <div key={index}>
        <strong>{kind}</strong>
        <dl>{spillFields[kind].map(field => <div key={field}>
          <dt>{counterLabels[field]}</dt><dd>{record.counters[field] ?? missing}</dd>
        </div>)}</dl>
      </div>;
    })}
    {diagnostic.cardinality && <dl>
      <dt>추정 행/회</dt><dd>{diagnostic.cardinality.estimatedRowsPerExecution}</dd>
      <dt>실제 행 합계</dt><dd>{diagnostic.cardinality.actualRows}</dd>
      <dt>실제 평균 행/회</dt><dd>{diagnostic.cardinality.actualRowsPerExecution}</dd>
      <dt>실제 평균 / 추정</dt><dd>{diagnostic.cardinality.actualToEstimatedRatio.toLocaleString('ko-KR', { maximumSignificantDigits: 4 })}배</dd>
    </dl>}
    {diagnostic.evidenceScope && <AdvancedPlanDetails item={diagnostic} operator={operator} />}
    <ul>{[...diagnostic.verificationSteps, ...diagnostic.limitations].map(text => <li key={text}>{text}</li>)}</ul>
    </>}
  </details>;
}
