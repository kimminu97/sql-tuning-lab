import type { PlanOperator, PlanStatement } from '../api/executionPlanApi';

export interface ComparisonRow {
  label: string;
  before: string | number | null;
  after: string | number | null;
  change?: string;
}

export const structuralTypes = [
  'Table Scan', 'Clustered Index Scan', 'Index Scan', 'Index Seek', 'Clustered Index Seek',
  'Key Lookup', 'Sort', 'Hash Match', 'Nested Loops', 'Merge Join',
];

function signed(value: number | bigint) {
  return value > 0 ? `+${value}` : String(value);
}

function countRows(before: readonly (string | null)[], after: readonly (string | null)[]): ComparisonRow[] {
  const count = (values: readonly (string | null)[]) => {
    const counts = new Map<string | null, number>();
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
    return counts;
  };
  const left = count(before);
  const right = count(after);
  return [...new Set([...left.keys(), ...right.keys()])]
    .sort((a, b) => (a ?? '').localeCompare(b ?? ''))
    .map(key => {
      const a = left.get(key) ?? 0;
      const b = right.get(key) ?? 0;
      return { label: key ?? '유형 미기록', before: a, after: b, change: signed(b - a) };
    });
}

function numericRow(label: string, before: number | null, after: number | null): ComparisonRow {
  return { label, before, after,
    change: before == null || after == null ? '비교 보류' : signed(Number((after - before).toPrecision(10))) };
}

export function statementMetrics(before: PlanStatement, after: PlanStatement) {
  const stats = (statement: PlanStatement) =>
    statement.operators.some(op => op.counterCount > 0) || statement.queryPlans?.some(p => p.timeStats?.cpuTimeMs != null ||
      p.timeStats?.elapsedTimeMs != null) ? '런타임 정보 있음' : '런타임 정보 없음';
  return {
    overview: [
      { label: '문장 유형', before: before.statementType, after: after.statementType },
      { label: 'StatementId', before: before.xmlStatementId, after: after.xmlStatementId },
      { label: 'QueryPlan 수', before: before.queryPlans?.length ?? null,
        after: after.queryPlans?.length ?? null },
      numericRow('전체 RelOp 수', before.operators.length, after.operators.length),
      numericRow('문장 추정 비용', before.estimatedCost, after.estimatedCost),
      { label: '런타임', before: stats(before), after: stats(after) },
      numericRow('XML 경고 수', before.warnings.length, after.warnings.length),
      numericRow('Missing Index 항목 수', before.missingIndexes.length, after.missingIndexes.length),
    ] satisfies ComparisonRow[],
    structure: structuralTypes.map(name => numericRow(name === 'Key Lookup' ? 'Key Lookup 관련' : name,
      before.operators.filter(op => op.category === name).length,
      after.operators.filter(op => op.category === name).length)),
    physical: countRows(before.operators.map(op => op.physicalOp), after.operators.map(op => op.physicalOp)),
    logical: countRows(before.operators.map(op => op.logicalOp), after.operators.map(op => op.logicalOp)),
    warnings: countRows(before.warnings.map(warning => warning.kind), after.warnings.map(warning => warning.kind)),
  };
}

function runtimeBasis(before: PlanOperator, after: PlanOperator): string | null {
  if (before.counterCount === 0 && after.counterCount === 0) return '양쪽 런타임 정보 없음';
  if (before.counterCount === 0 || after.counterCount === 0) return '한쪽 런타임 정보 없음';
  const single = (op: PlanOperator) =>
    op.counterCount === 1 && op.workerCounters?.length === 1 &&
    op.workerCounters[0].thread === 0 && op.workerCounters[0].brickId == null;
  if (!single(before) || !single(after)) return '병렬·분산·교환 또는 단일 직렬 카운터 확인 불가';
  if (before.actualExecutions !== '1' || after.actualExecutions !== '1') return '실행 횟수가 각 1회인 경우에만 차이 표시';
  if (before.cardinalityHoldReason === 'missing-end-scans' || after.cardinalityHoldReason === 'missing-end-scans')
    return '스캔 종료 횟수 미기록';
  if (before.actualRowsPerExecution == null || after.actualRowsPerExecution == null)
    return before.comparisonLimitation ?? after.comparisonLimitation ?? '단일 직렬 카운터 확인 불가';
  if (!before.physicalOp || !before.logicalOp || before.physicalOp !== after.physicalOp ||
    before.logicalOp !== after.logicalOp ||
    before.workerCounters?.[0]?.executionMode !== after.workerCounters?.[0]?.executionMode)
    return '물리·논리 연산 유형 또는 실행 모드가 다름';
  return before.comparisonLimitation ?? after.comparisonLimitation ?? null;
}

export function operatorMetrics(before: PlanOperator, after: PlanOperator) {
  const basis = runtimeBasis(before, after);
  const actual = (label: string, a: string | null, b: string | null): ComparisonRow => ({
    label, before: a, after: b,
    change: a == null || b == null
      ? (a == null && b == null ? '비교 보류 · 양쪽 미기록' : '비교 보류 · 한쪽 미기록')
      : basis ? '비교 보류' : signed(BigInt(b) - BigInt(a)),
  });
  const worker = (op: PlanOperator) => op.counterCount === 1 ? op.workerCounters?.[0] : undefined;
  const left = worker(before);
  const right = worker(after);
  return {
    basis,
    rows: [
      { label: 'NodeId', before: before.nodeId, after: after.nodeId },
      { label: 'PhysicalOp', before: before.physicalOp, after: after.physicalOp },
      { label: 'LogicalOp', before: before.logicalOp, after: after.logicalOp },
      { label: '작업자 카운터 수', before: before.counterCount, after: after.counterCount },
      numericRow('추정 하위 트리 비용', before.estimatedTotalSubtreeCost, after.estimatedTotalSubtreeCost),
      numericRow('예상 행/회', before.estimateRows, after.estimateRows),
      actual('실제 행 합계', before.actualRows, after.actualRows),
      actual('작업자 실행 횟수 합계', before.actualExecutions, after.actualExecutions),
      actual('실제 읽은 행 합계', before.actualRowsRead, after.actualRowsRead),
      actual('스캔 종료 횟수 합계', before.actualEndOfScans ?? null, after.actualEndOfScans ?? null),
      { label: '단일 작업자 CPU (ms)', before: left?.cpuTimeMs ?? null, after: right?.cpuTimeMs ?? null, change: '비교 보류 · 수집 조건 미확인' },
      { label: '단일 작업자 경과 시간 (ms)', before: left?.elapsedTimeMs ?? null, after: right?.elapsedTimeMs ?? null, change: '비교 보류 · 수집 조건 미확인' },
    ] satisfies ComparisonRow[],
  };
}
