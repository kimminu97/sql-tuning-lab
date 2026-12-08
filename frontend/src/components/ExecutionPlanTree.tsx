import { useState } from 'react';
import { SchemaPlanEvidence } from '../schema/SchemaPlanEvidence';
import type { PlanOperator, QueryPlan } from '../api/executionPlanApi';
import { cardinalityHoldCodes, cardinalityHoldLabels } from '../planDiagnostics';

export const missing = '미기록';
const treePageSize = 50;

export function operatorName(op: PlanOperator) {
  return op.category === '기타' ? op.physicalOp ?? missing : op.category;
}

export function showsCardinalityReview(op: PlanOperator) {
  return op.reviewCardinality && !op.cardinalityHoldReason;
}

export type OperatorReview = { marked?: string; onMark: (operatorKey: string) => void };

export function OperatorDetails({ op, review }: { op: PlanOperator; review?: OperatorReview }) {
  const [showWorkers, setShowWorkers] = useState(false);
  const reason = cardinalityHoldCodes.find(code => code === op.cardinalityHoldReason);
  const ratio = op.actualToEstimatedRatio?.toLocaleString('ko-KR', { maximumSignificantDigits: 4 });
  return (
    <>
      <dl>
        <dt>물리 / 논리 연산</dt><dd>{op.physicalOp ?? missing} / {op.logicalOp ?? missing}</dd>
        <dt>예상 행/회</dt><dd>{op.estimateRows ?? missing}</dd>
        <dt>행 목표 미적용 예상 행/회</dt><dd>{op.estimateRowsWithoutRowGoal ?? missing}</dd>
        <dt>실제 행 합계</dt><dd>{op.actualRows ?? missing}</dd>
        <dt>작업자 실행 횟수 합계</dt><dd>{op.actualExecutions ?? missing}</dd>
        <dt>추정 하위 트리 비용</dt><dd>{op.estimatedTotalSubtreeCost ?? missing}</dd>
        <dt>작업자 카운터 수</dt><dd>{op.counterCount}</dd>
        <dt>실제 읽은 행 합계</dt><dd>{op.actualRowsRead ?? missing}</dd>
        <dt>스캔 종료 횟수 합계</dt><dd>{op.actualEndOfScans ?? missing}</dd>
        <dt>실제 평균 행/회</dt><dd>{op.actualRowsPerExecution ?? '비교 보류'}</dd>
        <dt>실제 평균 / 예상</dt><dd>{ratio == null ? '비교 보류' : ratio + '배' + (reason ? ' · 참고값' : '')}</dd>
        {op.comparisonLimitation && <><dt>비교 보류 이유</dt><dd>{op.comparisonLimitation}</dd></>}
        {reason && !op.comparisonLimitation && <><dt>PLAN003 비교 보류 이유</dt><dd>{cardinalityHoldLabels[reason]}</dd></>}
        {op.warningKinds && <><dt>연산자 XML 경고</dt><dd>{op.warningKinds.join(', ') || '없음'}</dd></>}
        {!!op.planDiagnosticRules?.length && <><dt>계획 진단</dt><dd>{op.planDiagnosticRules.join(' · ')}</dd></>}
      </dl>
      <SchemaPlanEvidence op={op} />
      {review && op.operatorKey && <div className="plan-link-actions">
        <button type="button" aria-pressed={review.marked === op.operatorKey}
          onClick={() => review.onMark(op.operatorKey!)}>검토 연산자로 지정</button>
      </div>}
      {!!op.workerCounters?.length && (
        <details onToggle={event => setShowWorkers(event.currentTarget.open)}>
          <summary>작업자별 카운터</summary>
          {showWorkers && <div className="plan-table-scroll" tabIndex={0} aria-label="작업자 카운터 표">
            <table>
              <thead><tr><th>Thread</th><th>BrickId</th><th>실제 행</th><th>실행 횟수</th><th>읽은 행</th><th>스캔 종료</th><th>실제 스캔</th></tr></thead>
              <tbody>{op.workerCounters.map((worker, index) => <tr key={index}>
                <td>{worker.thread ?? missing}</td><td>{worker.brickId ?? missing}</td>
                <td>{worker.actualRows ?? missing}</td><td>{worker.actualExecutions ?? missing}</td>
                <td>{worker.actualRowsRead ?? missing}</td><td>{worker.actualEndOfScans ?? missing}</td>
                <td>{worker.actualScans ?? missing}</td>
              </tr>)}</tbody>
            </table>
          </div>}
        </details>
      )}
    </>
  );
}

export function ExecutionPlanTree({ plan, operators, review }: {
  plan: QueryPlan; operators: Map<string, PlanOperator>; review?: OperatorReview;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState(plan.rootOperatorKeys[0]);
  const [limit, setLimit] = useState(treePageSize);
  const visible: { key: string; op: PlanOperator }[] = [];
  const pending = [...plan.rootOperatorKeys].reverse();
  while (pending.length > 0 && visible.length < limit) {
    const key = pending.pop()!;
    const op = operators.get(key);
    if (!op) continue;
    visible.push({ key, op });
    if (expanded.has(key)) {
      const children = op.childOperatorKeys ?? [];
      for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
    }
  }

  function toggle(key: string) {
    const next = new Set(expanded);
    if (next.delete(key)) {
      for (let ancestor = operators.get(selected)?.parentOperatorKey; ancestor;
        ancestor = operators.get(ancestor)?.parentOperatorKey) {
        if (ancestor === key) {
          setSelected(key);
          break;
        }
      }
    } else {
      next.add(key);
    }
    setExpanded(next);
  }

  const activeOp = operators.get(selected);
  return (
    <>
      <ul className="plan-tree" aria-label="연산자 계층">
        {visible.map(({ key, op }) => {
          const depth = op.depth ?? 0;
          const branch = !!op.childOperatorKeys?.length;
          const open = expanded.has(key);
          const label = `${operatorName(op)} · NodeId ${op.nodeId ?? missing}`;
          return (
            <li key={key} aria-level={depth + 1} style={{ marginInlineStart: `${Math.min(depth, 5) * 0.65}rem` }}>
              {branch && <button type="button" aria-label={`${label} 하위 연산자 ${open ? '접기' : '펼치기'}`}
                aria-expanded={open} onClick={() => toggle(key)}>{open ? '−' : '+'}</button>}
              <button type="button" className="plan-tree-node" aria-pressed={selected === key} onClick={() => setSelected(key)}>
                <strong>{label}</strong>
                <span>{depth === 0 ? '루트' : `깊이 ${depth}`} · 예상 {op.estimateRows ?? missing} · 실제 {op.actualRows ?? missing}
                  {!!op.warningKinds?.length && ` · 경고 ${op.warningKinds.length}개`}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {pending.length > 0 && <div className="plan-pages">
        <button type="button" onClick={() => setLimit(limit + treePageSize)}>연산자 더 보기</button>
      </div>}
      {activeOp && <section className="plan-selected" aria-label="선택 연산자">
        <h4>{operatorName(activeOp)} · NodeId {activeOp.nodeId ?? missing}</h4>
        <p>{activeOp.parentOperatorKey ? `부모 NodeId ${operators.get(activeOp.parentOperatorKey)?.nodeId ?? missing}` : '루트 연산자'}
          {' · '}깊이 {activeOp.depth ?? 0} · 형제 순서 {activeOp.siblingOrder ?? 1}</p>
        {showsCardinalityReview(activeOp) && <p>행 수 차이 검토</p>}
        <OperatorDetails key={activeOp.operatorKey} op={activeOp} review={review} />
      </section>}
    </>
  );
}
