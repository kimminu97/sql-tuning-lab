import { useMemo, useState } from 'react';
import type { PlanDiagnostic, PlanResult } from '../api/executionPlanApi';
import { cardinalityHoldLabels, planEvidenceLabel, planRuleIds, spillFields, spillKinds, summarizePlanDiagnostics } from '../planDiagnostics';
import { missing } from './ExecutionPlanTree';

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
  const summary = useMemo(() => summarizePlanDiagnostics(result.statements), [result]);
  const entries = useMemo(() => result.statements.flatMap(statement => {
    const plans = new Map(statement.queryPlans?.map(plan => [plan.planKey, plan.planIndex]));
    const nodes = new Map(statement.operators.map(op => [op.operatorKey, op.nodeId]));
    return (statement.diagnostics ?? []).map(diagnostic => ({
      diagnostic,
      location: '배치 ' + statement.batch + ' · 문장 ' + (statement.statementIndex ?? statement.id) +
        (diagnostic.planKey ? ' · QueryPlan ' + (plans.get(diagnostic.planKey) ?? missing) : '') +
        (diagnostic.operatorKey ? ' · NodeId ' + (nodes.get(diagnostic.operatorKey) ?? missing) : ''),
    }));
  }), [result]);
  const start = page * pageSize;
  return <section className="plan-diagnostics" aria-label="계획 진단">
    <h3>계획 진단</h3>
    {summary.available ? <>
      <p>{planRuleIds.map(rule => rule + ' ' + summary.count[rule] + '건').join(' · ')}</p>
      <p>전체 파일 · 지원되는 Showplan 요소 · 런타임 정보 {runtime[result.planInformation.runtimeStatus]} · 행 수 비교 보류 {summary.held}개</p>
      {summary.count.PLAN002 === 0 && <p>기록된 Spill 경고 없음</p>}
      {summary.held > 0 && <details>
        <summary>행 수 비교 보류 사유</summary>
        <ul>{summary.holds.map(([reason, count]) => <li key={reason}>{cardinalityHoldLabels[reason]} · {count}개</li>)}</ul>
      </details>}
      {entries.length === 0 ? <p>지원 범위에서 기록된 진단 없음</p> :
        <ol className="plan-diagnostic-list">{entries.slice(start, start + pageSize).map(({ diagnostic, location }) =>
          <li key={diagnostic.diagnosticId}>
            <button type="button" className="plan-diagnostic-link" onClick={() => onNavigate(diagnostic)}>
              <strong>{diagnostic.ruleId} · {diagnostic.ruleName}</strong><span>{location} ↗</span>
            </button>
            <p>{planEvidenceLabel(diagnostic)} · 성능 영향 미측정</p>
            <details>
              <summary>근거 및 검토 절차</summary>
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
              <ul>{[...diagnostic.verificationSteps, ...diagnostic.limitations].map(text => <li key={text}>{text}</li>)}</ul>
            </details>
          </li>)}</ol>}
      {entries.length > pageSize && <div className="plan-pages">
        <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>이전 계획 진단</button>
        <span>{start + 1}–{Math.min(entries.length, start + pageSize)} / {entries.length}</span>
        <button type="button" disabled={start + pageSize >= entries.length} onClick={() => setPage(page + 1)}>다음 계획 진단</button>
      </div>}
    </> : <p>계획 진단 정보 없음</p>}
  </section>;
}
