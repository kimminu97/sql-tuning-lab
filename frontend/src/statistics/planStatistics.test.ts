import { expect, it } from 'vitest';
import type { PlanOperator, PlanStatement, QueryPlan } from '../api/executionPlanApi';
import { emptyMeasurements } from '../report/measurements';
import { correlationBlocks } from '../report/planStatisticsReport';
import { toHtml, toMarkdown } from '../report/reportExport';
import { correlate, linkStatus, makeLink, planEvidence, type LinkEvidence, type RunReference, type StatisticsEvidence } from './planStatistics';
import { lobMetrics, maxRuns, summarizeSamples, summarizeWithLob, type LobMetric, type MeasurementRun, type MetricSummary } from './ssmsMeasurements';
import { parseStatistics } from './ssmsParser';

const sqlScope = {};
const planForm: LinkEvidence = { kind: 'actual', capturedAt: '2026-01-01T08:15', note: 'CORRELATION_PRIVATE_NOTE_<img>',
  includeOperator: false, sameRun: true };
const named = (key: string, category = 'Index Scan', extras: Partial<PlanOperator> = {}): PlanOperator => ({
  operatorKey: key, statementId: 1, nodeId: 0, physicalOp: category, logicalOp: category, category, estimateRows: 4,
  estimatedTotalSubtreeCost: 0.5, counterCount: 0, actualRows: null, actualExecutions: null,
  actualRowsRead: null, actualRowsPerExecution: null, actualToEstimatedRatio: null, reviewCardinality: false, ...extras,
});
const query = (key = 'query:1', keys = ['operator:1'], planIndex = 1): QueryPlan => ({
  planKey: key, planIndex, operatorKeys: keys, rootOperatorKeys: keys.slice(0, 1), operationType: null, queryVariantId: null,
});
const statement = (key = 'statement:1', cost = 3, operators = [named('operator:1')]): PlanStatement => ({
  id: 1, batch: 1, xmlStatementId: 1, statementKey: key, statementIndex: 1, elementType: 'StmtSimple',
  statementType: 'SELECT', hasStatementText: true, estimatedCost: cost, warnings: [], missingIndexes: [], operators,
});
const fileA = {};
const fileB = {};
const left = planEvidence(fileA, statement(), query())!;
const right = planEvidence(fileB, statement('statement:1', 1, [named('operator:1', 'Index Seek')]), query())!;
const run = (id = 1): RunReference => ({ id, timeLine: 2, ioLines: [6, 10], revision: {} });
const emptyLob = Object.fromEntries(lobMetrics.map(key => [key, summarizeSamples([])])) as Record<LobMetric, MetricSummary>;

function metrics(input: number[][]) {
  const [elapsed, cpu, logical, physical] = input.map(summarizeSamples);
  return { elapsed, cpu, logical, physical };
}

function data(a = [[40], [16], [20], [0]], b = [[20], [12], [30], [2]]): StatisticsEvidence {
  return { summary: { source: 'ssms-selected', targetConfirmed: true, conditions: emptyMeasurements.conditions,
    sides: { before: { runs: [], metrics: metrics(a) }, after: { runs: [], metrics: metrics(b) } } },
  runs: { before: [run()], after: [run()] }, lob: { before: emptyLob, after: emptyLob } };
}

function compare(evidence: StatisticsEvidence) {
  const plans = { before: left, after: right };
  const links = { before: makeLink(left, evidence.runs.before, sqlScope, planForm),
    after: makeLink(right, evidence.runs.after, sqlScope, { ...planForm, sameRun: false }) };
  return correlate(plans, evidence, links, sqlScope);
}

it('tracks before and after links separately even when file-local identifiers collide', () => {
  const evidence = data();
  const model = compare(evidence);
  expect(model.status).toEqual({ before: 'same-run', after: 'related' });
  expect(linkStatus(model.links.before, right, evidence.runs.before, sqlScope)).toBe('stale');
  expect(linkStatus(model.links.after, right, evidence.runs.after, sqlScope)).toBe('related');
  expect(linkStatus(model.links.before, left, evidence.runs.before, {})).toBe('stale');
  expect(linkStatus(null, left, [], sqlScope)).toBe('insufficient');
  expect(linkStatus(null, left, evidence.runs.before, sqlScope)).toBe('unlinked');
});

it.each([
  { label: 'statement', plan: { ...left, statementKey: 'statement:2' } },
  { label: 'query plan', plan: { ...left, planKey: 'query:2' } },
  { label: 'file session', plan: { ...left, file: {} } },
  { label: 'missing result', plan: null },
])('holds linked evidence after a change of $label', ({ plan }) => {
  const evidence = data();
  const model = compare(evidence);
  expect(linkStatus(model.links.before, plan, evidence.runs.before, sqlScope)).toBe('stale');
  expect(linkStatus({ ...model.links.before!, stale: true }, left, evidence.runs.before, sqlScope)).toBe('stale');
});

it('invalidates only changed run revisions and requires one confirmed run for a same-execution claim', () => {
  const evidence = data();
  const model = compare(evidence);
  for (const changed of [[], [run()], [...evidence.runs.before, run(2)]])
    expect(linkStatus(model.links.before, left, changed, sqlScope)).toBe('stale');
  expect(makeLink(left, [run(), run(2)], sqlScope, planForm)?.evidence.sameRun).toBe(false);
  expect(makeLink(left, [run()], sqlScope, { ...planForm, kind: 'estimated' })?.evidence.sameRun).toBe(false);
  expect(makeLink({ ...left, planKey: null }, [run()], sqlScope, planForm)).toBeNull();
});

it('separately tracks an optional operator without matching it by NodeId', () => {
  const a = named('operator:1');
  const b = named('operator:2');
  const s = statement('statement:1', 2, [a, b]);
  const q = query('query:1', [a.operatorKey!, b.operatorKey!]);
  const picked = planEvidence(fileA, s, q, a)!;
  const changed = planEvidence(fileA, s, q, b)!;
  const runs = [run()];
  expect(picked.operator?.nodeId).toBe(changed.operator?.nodeId);
  expect(linkStatus(makeLink(picked, runs, sqlScope, planForm), changed, runs, sqlScope)).toBe('same-run');
  expect(linkStatus(makeLink(picked, runs, sqlScope, { ...planForm, includeOperator: true }), changed, runs, sqlScope)).toBe('stale');
});

it('does not link an operator from a replaced plan which reused the same key', () => {
  const current = named('operator:1', 'Index Seek', { actualRows: '32' });
  const old = { ...current, actualRows: '9007199254740993' };
  const s = statement('statement:1', 2, [current]);
  expect(planEvidence(fileA, s, query(), old)?.operator).toBeNull();
  expect(planEvidence(fileA, s, query(), current)?.operator?.actualRows).toBe('32');
});

it('finds time-versus-reads and independent cross-source observations only where both links are valid', () => {
  expect(compare(data()).observations).toEqual([expect.stringContaining('경과시간은 감소했고 논리적 읽기는 증가했습니다')]);
  const evidence = data([[10], [30], [40], [0]], [[20], [12], [20], [2]]);
  const model = compare(evidence);
  expect(model.observations).toEqual([
    expect.stringContaining('논리적 읽기는 감소했고'), expect.stringContaining('CPU 사용시간은 감소했고'),
    expect.stringContaining('추정 비용은 감소했고'),
  ]);
  expect(model.rows.find(row => row.key === 'physical')).toMatchObject({ delta: 2, decreaseRate: null, rate: '보류 · 전 값 0' });
  expect(correlate(model.plans, evidence, { ...model.links, before: null }, sqlScope).observations).toHaveLength(2);
});

it('flags exactly unchanged metrics with changed structure and preserves fractional signs', () => {
  const unchanged = compare(data([[10], [12], [40], [0]], [[10], [12], [40], [0]]));
  expect(unchanged.observations).toEqual([expect.stringContaining('경과시간과 논리적 읽기 중앙값은 같았습니다')]);
  const fractional = compare(data([[0, 1], [0], [2], []], [[0], [0], [3], []]));
  expect(fractional.rows[0].delta).toBe(-0.5);
  expect(fractional.observations).toHaveLength(1);
  expect(fractional.rows.find(row => row.key === 'physical')?.held).toContain('미기록');
});

it.each(['scope', 'method', 'missing'] as const)('suppresses comparison for %s but retains independently observed data', condition => {
  const evidence = data();
  if (condition === 'scope') evidence.summary.targetConfirmed = false;
  if (condition === 'method') evidence.summary.conditions = { ...evidence.summary.conditions, method: 'different' };
  if (condition === 'missing') evidence.summary.sides.after.metrics = metrics([[], [], [], []]);
  const model = compare(evidence);
  expect(model.rows[0].before?.median).toBe(40);
  expect(model.rows.every(row => row.delta === null)).toBe(true);
  expect(model.observations).toEqual([]);
});

it('preserves number ranges, uneven sample counts and explicit exclusion cautions', () => {
  const onlyBefore = [[1, 2, 200, 300], [10], [5], [0]];
  const evidence = data(onlyBefore, [[2], [10], [5], [0]]);
  evidence.summary.sides.before.runs = [
    { id: 1, state: 'excluded', timeLine: null, ioCount: 0 }, { id: 2, state: 'pending', timeLine: null, ioCount: 0 },
  ];
  const model = compare(evidence);
  expect(model.rows[0].before).toEqual({ n: 4, median: 101, min: 1, max: 300 });
  for (const word of ['한 번뿐', '2배 이상', '중앙값보다 큰', '제외한 회차', '집계에서 보류', '확인되지 않은 측정 조건'])
    expect(model.limitations.join('\n')).toContain(word);
});

it('counts only the selected query, preserves worker missing versus recorded zero, and never totals runtime across nodes', () => {
  const a = named('operator:1', 'Nested Loops', { logicalOp: 'Inner Join', counterCount: 2, actualRows: '0', actualExecutions: '6',
    workerCounters: [{ thread: 1, brickId: null, actualRows: null, actualExecutions: '2', actualRowsRead: null, actualEndOfScans: null }] });
  const b = named('operator:2', 'Index Scan', { counterCount: 1, actualRows: '20', actualExecutions: '4' });
  const s = statement('statement:1', 3, [a, b]);
  const q = { ...query(), timeStats: { cpuTimeMs: '0', elapsedTimeMs: null } };
  const actual = planEvidence(fileA, s, q, a)!;
  const estimated = planEvidence(fileB, s, query('query:2', ['operator:3'], 2), a)!;
  expect(actual).toMatchObject({ relOps: 2, runtime: true, cpu: '0', elapsed: null, operator: { actualRows: '0', executions: '6', workers: 2 } });
  expect(actual.structure.find(row => row.label === 'Inner Join')?.count).toBe(1);
  expect(actual.structure.find(row => row.label === 'Index Scan')?.count).toBe(0);
  expect(estimated).toMatchObject({ plan: 2, cpu: null, runtime: false, operator: null });
  const model = correlate({ before: actual, after: estimated }, null, { before: null, after: null }, sqlScope);
  expect(model.observations).toEqual([]);
  const block = correlationBlocks(model).find(item => item.kind === 'table' && item.caption.startsWith('Showplan XML'));
  expect(block).toMatchObject({ rows: expect.arrayContaining([['검토 연산자 실제 행 카운터', '0', '미기록', '—']]) });
});

it('uses 24 samples with independent LOB completeness and keeps selection exclusions reversible', () => {
  const runs = Array.from({ length: maxRuns }, (_, i): MeasurementRun => ({
    id: i + 1, parsed: parseStatistics('SQL Server Execution Times: CPU time = 1 ms, elapsed time = ' + (i + 1) + ' ms.\n' +
      "Table 'Repeated'. logical reads 4, lob logical reads " + i + ".\nTable 'Repeated'. logical reads 3, lob logical reads 1."),
    timeLine: 1, ioLines: new Set([2, 3]), confirmed: true, excluded: i === 23,
  }));
  expect(summarizeWithLob(runs).summary.metrics.elapsed).toEqual({ n: 23, median: 12, min: 1, max: 23 });
  runs[23].excluded = false;
  const complete = summarizeWithLob(runs);
  expect(complete.summary.metrics.elapsed).toEqual({ n: 24, median: 12.5, min: 1, max: 24 });
  expect(complete.lob.lobLogical).toEqual({ n: 24, median: 12.5, min: 1, max: 24 });
  expect(complete.lob.lobPhysical).toEqual({ n: 0, median: null, min: null, max: null });
});

it('shares sanitized report blocks across both formats and omits session keys, notes and run input', () => {
  const blocks = correlationBlocks(compare(data()));
  const doc = { title: '합성 보고서', authoredAt: '2026-01-01T00:00:00Z', sections: [{ title: '통합 분석', blocks }] };
  for (const output of [toHtml(doc), toMarkdown(doc).replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))]) {
    for (const text of ['Showplan XML', 'STATISTICS TIME', 'STATISTICS IO', '같은 실행에서 수집했다고 사용자 확인', '범위 0',
      '경과시간은 감소했고 논리적 읽기는 증가했습니다']) expect(output).toContain(text);
    expect(output).not.toMatch(/CORRELATION_PRIVATE|operator:1|statement:1|query:1|<img/);
  }
});
