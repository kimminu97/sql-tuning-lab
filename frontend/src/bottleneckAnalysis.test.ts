import { describe, expect, it } from 'vitest';
import type { PlanDiagnostic, PlanOperator, PlanStatement, QueryPlan } from './api/executionPlanApi';
import { analyzeBottlenecks, bottleneckPolicyVersion, metrics } from './bottleneckAnalysis';
import { compareBottlenecks } from './bottleneckComparison';
import { captureSnapshot, withBottleneckSnapshot } from './project/analysisSnapshot';

type Worker = NonNullable<PlanOperator['workerCounters']>[number];
function worker(values: Partial<Worker> = {}): Worker {
  return { thread: 0, brickId: null, actualExecutions: '1', actualRows: '1000', actualRowsRead: '1000000',
    actualEndOfScans: '1', cpuTimeMs: '0', elapsedTimeMs: '10', executionMode: 'Row',
    actualLogicalReads: '80000', actualPhysicalReads: '0', actualReadAheads: '40', ...values };
}
function op(node: number, values: Partial<Worker> = {}, overrides: Partial<PlanOperator> = {}): PlanOperator {
  const record = worker(values);
  return { statementId: 1, nodeId: node, physicalOp: 'Index Seek', logicalOp: 'Index Seek', category: 'Index Seek',
    estimateRows: 100, estimatedTotalSubtreeCost: 0.1, counterCount: 1, actualRows: record.actualRows,
    actualExecutions: record.actualExecutions, actualRowsRead: record.actualRowsRead, actualRowsPerExecution: 1000,
    actualToEstimatedRatio: 10, reviewCardinality: true, operatorKey: 'o' + node, planKey: 'p1', statementKey: 's1',
    serialRuntime: true, workerCounters: [record], ...overrides };
}
function setup(operators: PlanOperator[], flags: Partial<QueryPlan> = {}, diagnostics: PlanDiagnostic[] = []) {
  const plan: QueryPlan = { planKey: 'p1', planIndex: 1, operationType: null, queryVariantId: null,
    rootOperatorKeys: [operators[0].operatorKey!], operatorKeys: operators.map(item => item.operatorKey!),
    degreeOfParallelism: 1, exclusiveProfileTimeActive: true, completedRuntimeEvidence: true,
    timeStats: { cpuTimeMs: '7', elapsedTimeMs: '5' }, ...flags };
  const statement: PlanStatement = { id: 1, batch: 1, statementKey: 's1', xmlStatementId: null, elementType: 'StmtSimple',
    statementType: 'SELECT', hasStatementText: true, estimatedCost: 0.5, queryPlans: [plan],
    operators, warnings: [], missingIndexes: [], diagnostics };
  return { statement, plan, analysis: analyzeBottlenecks(statement, plan) };
}
const rows = (data: ReturnType<typeof setup>, metric: typeof metrics[number]) =>
  data.analysis.rankings[metric].rows.map(row => [row.candidate.op?.nodeId, row.value, row.rank]);

function diagnostic(id: string, ruleId: PlanDiagnostic['ruleId'], evidenceType: PlanDiagnostic['evidenceType'],
  scope: { operatorKey: string | null; planKey: string | null } = { operatorKey: 'o1', planKey: 'p1' }): PlanDiagnostic {
  return { diagnosticId: id, ruleId, evidenceType, ruleName: ruleId, category: 'conversion',
    evidenceStatus: 'recorded', description: '', verificationSteps: [], limitations: [], statementKey: 's1',
    isPerformanceMeasured: false, ...scope };
}

describe('Showplan review rankings', () => {
  it('sorts counters independently with exact UInt64 values, stable ties, and real zero', () => {
    const data = setup([op(1, { actualLogicalReads: '18446744073709551615', actualPhysicalReads: '3' }),
      op(2, { actualLogicalReads: '18446744073709551614', actualPhysicalReads: '0', actualReadAheads: '45' }),
      op(3, { actualLogicalReads: '18446744073709551615', actualPhysicalReads: undefined }),
      op(4, { actualLogicalReads: '0', actualReadAheads: '0', actualPhysicalReads: '8' })]);
    expect(rows(data, 'logical')).toEqual([[1, 18446744073709551615n, 1], [3, 18446744073709551615n, 1],
      [2, 18446744073709551614n, 3], [4, 0n, 4]]);
    expect(rows(data, 'physical')).toEqual([[4, 8n, 1], [1, 3n, 2], [2, 0n, 3]]);
    expect(rows(data, 'readAhead')).toEqual([[2, 45n, 1], [1, 40n, 2], [3, 40n, 2], [4, 0n, 4]]);
    expect(data.analysis.rankings.physical.holds).toEqual({ 'missing-values': 1 });
  });
  it.each([
    [true, 'exclusive-row'], [false, 'inclusive-row'],
  ] as const)('interprets flag %s within the QueryPlan and never adds parent/child times', (bit, meaning) => {
    const data = setup([op(1, { cpuTimeMs: '11', elapsedTimeMs: '15' }),
      op(2, { cpuTimeMs: '10', elapsedTimeMs: '12' }, { parentOperatorKey: 'o1' }),
      op(3, { cpuTimeMs: '0', elapsedTimeMs: undefined })], { exclusiveProfileTimeActive: bit });
    expect(rows(data, 'cpu')).toEqual([[1, 11n, 1], [2, 10n, 2], [3, 0n, 3]]);
    expect(rows(data, 'elapsed')).toEqual([[1, 15n, 1], [2, 12n, 2]]);
    expect(data.analysis.rankings.cpu.timeBasis).toBe(meaning);
    expect(data.analysis.plan?.timeStats?.cpuTimeMs).toBe('7');
  });
  it('retains unranked raw time when flag or mode evidence is insufficient', () => {
    const data = setup([op(1, { cpuTimeMs: '18446744073709551615' })], { exclusiveProfileTimeActive: undefined });
    expect(rows(data, 'cpu')).toEqual([]);
    expect(data.analysis.byOperator.get('o1')?.observations?.cpu).toEqual({
      value: 18446744073709551615n, hold: 'time-semantics',
    });
    expect(setup([op(1, { executionMode: undefined })]).analysis.rankings.cpu.holds).toEqual({ 'execution-mode': 1 });
    expect(setup([op(1, { executionMode: 'Batch' })], { exclusiveProfileTimeActive: false })
      .analysis.rankings.cpu.holds).toEqual({ 'time-semantics': 1 });
  });
  it('keeps mixed modes, estimated, incomplete and parallel plans out of runtime ranks', () => {
    const mixed = setup([op(1), op(2, { executionMode: 'Batch' })]);
    expect(mixed.analysis.rankings.cpu.holds).toEqual({ 'mixed-time-basis': 2 });
    expect(mixed.analysis.rankings.logical.rows).toHaveLength(2);
    const missing = setup([op(1, {}, { counterCount: 0, workerCounters: [] })]);
    expect(missing.analysis.rankings.cpu.holds).toEqual({ 'runtime-absent': 1 });
    expect(missing.analysis.rankings.estimate.rows).toHaveLength(1);
    expect(setup([op(1)], { completedRuntimeEvidence: false }).analysis.rankings.elapsed.holds)
      .toEqual({ 'plan-completion': 1 });
    expect(setup([op(1, { actualEndOfScans: '0' })]).analysis.rankings.elapsed.holds)
      .toEqual({ 'operator-completion': 1 });
    expect(setup([op(1, {}, { serialRuntime: false, counterCount: 2, workerCounters: [worker(), worker({ thread: 1 })] })])
      .analysis.rankings.logical.holds).toEqual({ 'worker-scope': 1 });
    expect(setup([op(1)], { degreeOfParallelism: 4 }).analysis.rankings.cpu.holds).toEqual({ 'worker-scope': 1 });
  });
  it('calculates row deltas, rounded percentages and per-execution means without multiplying cumulative counts', () => {
    const data = setup([op(1, { actualExecutions: '40', actualEndOfScans: '40', actualRows: '1000',
      actualLogicalReads: '144600' }), op(2, { actualRowsRead: '18446744073709551615', actualRows: '1' }),
    op(3, { actualRows: '1', actualRowsRead: '32' })]);
    expect(rows(data, 'rowGap')).toEqual([[2, 18446744073709551614n, 1], [1, 999000n, 2], [3, 31n, 3]]);
    expect(data.analysis.byOperator.get('o1')).toMatchObject({ returnedPercent: '0.1',
      rowsPerExecution: '25', logicalReadsPerExecution: '3615' });
    expect(data.analysis.byOperator.get('o3')?.returnedPercent).toBe('3.13');
    expect(rows(data, 'executions')[0]).toEqual([1, 40n, 1]);
    expect(rows(data, 'logical')[0]).toEqual([1, 144600n, 1]);
  });
  it.each([
    [{ actualRowsRead: '0' }, 'zero-read'],
    [{ actualRowsRead: '999' }, 'reversed-rows'],
    [{ actualRowsRead: null }, 'missing-values'],
    [{ actualRows: null }, 'missing-values'],
    [{ actualRowsRead: '-3' }, 'missing-values'],
    [{ actualRowsRead: '18446744073709551616' }, 'missing-values'],
  ] as const)('holds row arithmetic for %o', (values, reason) => {
    const data = setup([op(1, values)]);
    expect(data.analysis.rankings.rowGap.holds).toEqual({ [reason]: 1 });
    expect(data.analysis.byOperator.get('o1')?.returnedPercent).toBeUndefined();
  });
  it('keeps zero executions, repeated non-Lookups, and unsupported row-gap operators distinct', () => {
    const data = setup([op(1, { actualExecutions: '0', actualRows: '0', actualEndOfScans: '0' }, { category: 'RID Lookup' }),
      op(2, { actualExecutions: '2', actualEndOfScans: '2' }, { category: 'Nested Loops' }),
      op(3, { actualExecutions: null })]);
    expect(rows(data, 'executions')).toEqual([[2, 2n, 1], [1, 0n, 2]]);
    expect(data.analysis.byOperator.get('o1')?.rowsPerExecution).toBeUndefined();
    expect(data.analysis.byOperator.get('o2')?.rowsPerExecution).toBe('500');
    expect(data.analysis.rankings.rowGap.holds).toEqual({
      'zero-executions': 1, 'unsupported-operator': 1, 'missing-values': 1,
    });
  });
});

describe('scoped bottleneck evidence and exports', () => {
  it('groups PLAN001–006 by evidence identity and maintains statement/plan/operator boundaries', () => {
    const items = [diagnostic('1', 'PLAN001', 'xml-warning'), diagnostic('2', 'PLAN001', 'scalar-expression'),
      diagnostic('3', 'PLAN002', 'xml-warning'), diagnostic('4', 'PLAN003', 'runtime-cardinality'),
      diagnostic('5', 'PLAN004', 'xml-warning', { operatorKey: null, planKey: 'p1' }),
      diagnostic('6', 'PLAN005', 'lookup-operator'),
      diagnostic('7', 'PLAN006', 'statistics-usage', { operatorKey: null, planKey: 'p1' }),
      diagnostic('8', 'PLAN001', 'xml-warning', { operatorKey: null, planKey: null }),
      diagnostic('9', 'PLAN006', 'xml-warning', { operatorKey: null, planKey: 'p2' })];
    const data = setup([op(1), op(2, {}, { cardinalityHoldReason: 'nested-context' }),
      op(1, {}, { operatorKey: 'p2/o1', planKey: 'p2' })], {}, [...items, items[2]]);
    expect(data.analysis.byOperator.has('p2/o1')).toBe(false);
    expect(data.analysis.candidates[0]).toMatchObject({ key: 'p1', group: 'warning' });
    expect(data.analysis.byOperator.get('o1')?.diagnostics.map(item => item.ruleId))
      .toEqual(['PLAN001', 'PLAN001', 'PLAN002', 'PLAN003', 'PLAN005']);
    expect(data.analysis.warningCount).toBe(3);
    expect(data.analysis.rankings.cardinality.holds).toEqual({ 'cardinality-basis': 1 });
    expect(analyzeBottlenecks(data.statement).candidates[0].diagnostics.map(item => item.diagnosticId)).toEqual(['8']);
  });
  it('lets independent rank fall while actual reads increase on user-confirmed matching nodes only', () => {
    const a = op(1, { actualLogicalReads: '100' });
    const b = op(7, { actualLogicalReads: '120' });
    const left = setup([a, op(2, { actualLogicalReads: '50' })], {}, [diagnostic('spill', 'PLAN002', 'xml-warning')]);
    const right = setup([b, op(1, { actualLogicalReads: '240' })], { exclusiveProfileTimeActive: false });
    const pair = { before: a, after: b };
    const compare = (pairs: typeof pair[]) => compareBottlenecks(left.statement, left.plan, right.statement, right.plan, pair, pairs);
    expect(compare([]).rows).toEqual([]);
    expect(compare([{ before: a, after: right.statement.operators[1] }]).rows).toEqual([]);
    expect(compare([pair]).rows.find(row => row.metric === 'logical'))
      .toMatchObject({ before: '100', after: '120', rankBefore: 1, rankAfter: 2, delta: '+20' });
    expect(compare([pair]).rows.find(row => row.metric === 'cpu'))
      .toMatchObject({ delta: null, hold: '전후 시간 기록 의미 또는 모드가 다름' });
    expect(compare([pair]).noLongerRecorded).toEqual(['PLAN002 XML 경고']);
  });
  it('keeps estimated vs actual work held and captures only safe summary counts', () => {
    const a = op(1);
    const b = op(1, {}, { counterCount: 0, workerCounters: [] });
    const left = setup([a]);
    const right = setup([b]);
    const pair = { before: a, after: b };
    const result = compareBottlenecks(left.statement, left.plan, right.statement, right.plan, pair, [pair]);
    expect(result.rows.find(row => row.metric === 'logical')).toMatchObject({ after: null, delta: null });
    const uploaded = { planInformation: { build: null, version: null, runtimeStatus: 'present' as const },
      statements: [left.statement, right.statement], limitations: [] };
    const original = captureSnapshot(null, uploaded, null, '0.1.0', '2026-01-02T03:04:05.000Z')!;
    const snapshot = withBottleneckSnapshot(original, uploaded);
    expect(snapshot.plan?.bottlenecks).toMatchObject({ policy: bottleneckPolicyVersion, candidates: 2,
      coverage: { logical: { comparable: 1, held: 1 } } });
    expect(JSON.stringify(snapshot.plan?.bottlenecks)).not.toMatch(/operatorKey|o1|80000|p1/);
  });
});
