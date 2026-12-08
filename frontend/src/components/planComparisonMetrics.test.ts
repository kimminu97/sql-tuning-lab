import { expect, test } from 'vitest';
import type { PlanOperator, PlanStatement } from '../api/executionPlanApi';
import { operatorMetrics, statementMetrics } from './planComparisonMetrics';

const operator: PlanOperator = {
  statementId: 1, nodeId: 0, operatorKey: 'b1/s1/p1/o1', planKey: 'b1/s1/p1',
  physicalOp: 'Index Seek', logicalOp: 'Index Seek', category: 'Index Seek',
  estimateRows: 2, estimatedTotalSubtreeCost: 0.3, counterCount: 1,
  actualRows: '0', actualRowsRead: '15', actualExecutions: '1', actualEndOfScans: '1',
  actualRowsPerExecution: 0, actualToEstimatedRatio: 0, reviewCardinality: true,
  comparisonLimitation: null,
  workerCounters: [{ thread: 0, brickId: null, actualRows: '0', actualExecutions: '1', actualRowsRead: '15',
    actualEndOfScans: '1', executionMode: 'Row', cpuTimeMs: '1', elapsedTimeMs: '2' }],
};
const statement: PlanStatement = {
  id: 1, batch: 1, xmlStatementId: null, elementType: 'StmtSimple', statementType: 'SELECT',
  estimatedCost: null, hasStatementText: true, operators: [], warnings: [], missingIndexes: [], queryPlans: [],
};
function op(category: string, logicalOp = category, physicalOp = category) {
  return { ...operator, category, physicalOp, logicalOp };
}

test('compares independent operator counts, joins, warnings and optional statement costs', () => {
  const before = { ...statement, operators: [op('Index Scan'), op('Hash Match', 'Inner Join'), op('Sort'),
    op('Key Lookup', 'Key Lookup', 'Clustered Index Seek')], xmlStatementId: 12, estimatedCost: 0.75,
  warnings: [{ kind: 'NoJoinPredicate', nodeId: 0 }],
  missingIndexes: [{ database: null, schema: null, table: 'Sample', estimatedImpact: 20, equality: [], inequality: [], include: [] }] };
  const after = { ...statement, operators: [op('Index Seek'), op('Merge Join', 'Inner Join'), op('Index Seek'),
    op('Index Seek')], estimatedCost: 0.25 };
  const result = statementMetrics(before, after);
  expect(result.overview).toEqual(expect.arrayContaining([
    { label: 'StatementId', before: 12, after: null },
    { label: '전체 RelOp 수', before: 4, after: 4, change: '0' },
    { label: '문장 추정 비용', before: 0.75, after: 0.25, change: '-0.5' },
    { label: 'Missing Index 항목 수', before: 1, after: 0, change: '-1' },
  ]));
  expect(result.structure).toEqual(expect.arrayContaining([
    { label: 'Index Scan', before: 1, after: 0, change: '-1' },
    { label: 'Index Seek', before: 0, after: 3, change: '+3' },
    { label: 'Key Lookup 관련', before: 1, after: 0, change: '-1' },
    { label: 'Sort', before: 1, after: 0, change: '-1' },
    { label: 'Hash Match', before: 1, after: 0, change: '-1' },
    { label: 'Merge Join', before: 0, after: 1, change: '+1' },
  ]));
  expect(statementMetrics(after, before).structure.find(row => row.label === 'Sort')?.change).toBe('+1');
  expect(result.logical).toContainEqual({ label: 'Inner Join', before: 1, after: 1, change: '0' });
  expect(result.physical).toContainEqual({ label: 'Clustered Index Seek', before: 1, after: 0, change: '-1' });
  expect(result.warnings).toEqual([{ label: 'NoJoinPredicate', before: 1, after: 0, change: '-1' }]);
});

test('keeps a zero-operator plan distinct from unknown costs and counters', () => {
  const result = statementMetrics(statement, statement);
  expect(result.overview).toContainEqual({ label: '전체 RelOp 수', before: 0, after: 0, change: '0' });
  expect(result.overview).toContainEqual({ label: '문장 추정 비용', before: null, after: null, change: '비교 보류' });
  expect(result.physical).toEqual([]);
});

test('keeps zero and full precision for a comparable counter and does not subtract CPU times', () => {
  const larger = { ...operator, actualRows: '18446744073709551615', actualRowsRead: null, estimatedTotalSubtreeCost: 0.2 };
  const { basis, rows } = operatorMetrics(operator, larger);
  expect(basis).toBeNull();
  expect(rows).toContainEqual({ label: '실제 행 합계', before: '0', after: '18446744073709551615',
    change: '+18446744073709551615' });
  expect(rows).toContainEqual({ label: '실제 읽은 행 합계', before: '15', after: null, change: '비교 보류 · 한쪽 미기록' });
  expect(rows).toContainEqual({ label: '단일 작업자 CPU (ms)', before: '1', after: '1', change: '비교 보류 · 수집 조건 미확인' });
  expect(rows).toContainEqual({ label: '추정 하위 트리 비용', before: 0.3, after: 0.2, change: '-0.1' });
});

test.each([
  ['parallel', { ...operator, counterCount: 2 }, '병렬'],
  ['repeated', { ...operator, actualExecutions: '2' }, '실행 횟수'],
  ['zero executions', { ...operator, actualExecutions: '0', actualRowsPerExecution: null }, '실행 횟수'],
  ['other operation', { ...operator, physicalOp: 'Index Scan' }, '유형'],
  ['different mode', { ...operator, workerCounters: [{ ...operator.workerCounters![0], executionMode: 'Batch' as const }] }, '실행 모드'],
  ['missing', { ...operator, counterCount: 0, actualRows: null }, '한쪽 런타임 정보 없음'],
  ['parser holds', { ...operator, comparisonLimitation: '재바인드 또는 되감기가 있는 실행' }, '재바인드'],
] satisfies [string, PlanOperator, string][])('holds deltas for %s while showing available values', (_name, after, reason) => {
  const result = operatorMetrics(operator, after);
  expect(result.basis).toContain(reason);
  expect(result.rows.find(row => row.label === '실제 행 합계')).toMatchObject({
    before: '0', after: after.actualRows, change: expect.stringContaining('비교 보류'),
  });
});

test('labels both unavailable sides without substituting zero', () => {
  const estimated = { ...operator, counterCount: 0, actualRows: null };
  const result = operatorMetrics(estimated, estimated);
  expect(result.basis).toBe('양쪽 런타임 정보 없음');
  expect(result.rows.find(row => row.label === '실제 행 합계')).toMatchObject({
    before: null, after: null, change: '비교 보류 · 양쪽 미기록',
  });
});

test('holds differences when the legacy preview ratio has no scan completion evidence', () => {
  const partial = { ...operator, actualEndOfScans: null, cardinalityHoldReason: 'missing-end-scans',
    workerCounters: [{ ...operator.workerCounters![0], actualEndOfScans: null }] };
  const result = operatorMetrics(operator, partial);
  expect(result.basis).toContain('스캔 종료');
  expect(result.rows.find(row => row.label === '실제 행 합계')).toMatchObject({
    before: '0', after: '0', change: '비교 보류',
  });
});
