import { expect, test } from 'vitest';
import type { PlanStatement, QueryPlan } from '../api/executionPlanApi';
import { conditionKeys, emptyMeasurements } from '../report/measurements';
import { correlationBlocks } from '../report/planStatisticsReport';
import { correlate, makeLink, planEvidence, type RunReference, type StatisticsEvidence } from './planStatistics';
import { parseStatistics } from './ssmsParser';
import { summarizeWithLob, type MeasurementRun } from './ssmsMeasurements';

const execution = (cpu: number, elapsed: number) => 'SQL Server Execution Times:\nCPU time = ' + cpu + ' ms, elapsed time = ' + elapsed + ' ms.';
const io = (logical: number) => "Table 'Sample'. Scan count 1, logical reads " + logical +
  ', physical reads 0, read-ahead reads 0, lob logical reads 2.';
const compile = 'SQL Server parse and compile time:\nCPU time = 88 ms, elapsed time = 90 ms.';
const confirmed = Object.fromEntries(conditionKeys.map(key => [key, 'confirmed'])) as typeof emptyMeasurements.conditions;

function sample(id: number, cpu: number, elapsed: number, logical?: number): MeasurementRun {
  const parsed = parseStatistics(execution(cpu, elapsed) + (logical === undefined ? '' : '\n' + io(logical)));
  return { id, parsed, timeLine: 1, ioLines: new Set(logical === undefined ? [] : [3]), confirmed: true, excluded: false };
}

function evidence(before: MeasurementRun[], after: MeasurementRun[]): StatisticsEvidence {
  const a = summarizeWithLob(before);
  const b = summarizeWithLob(after);
  const refs = (runs: MeasurementRun[]): RunReference[] =>
    runs.map(run => ({ id: run.id, timeLine: run.timeLine, ioLines: [...run.ioLines], revision: {} }));
  return { summary: { source: 'ssms-selected', targetConfirmed: true, conditions: { ...confirmed },
    sides: { before: a.summary, after: b.summary } }, runs: { before: refs(before), after: refs(after) },
    lob: { before: a.lob, after: b.lob } };
}

function plan(cost: number, warnings: number) {
  const query: QueryPlan = { planKey: 'b1/s1/p1', planIndex: 1, operationType: null, queryVariantId: null,
    rootOperatorKeys: [], operatorKeys: [], timeStats: { cpuTimeMs: '3', elapsedTimeMs: '5' } };
  const statement: PlanStatement = { id: 1, batch: 1, xmlStatementId: 1, elementType: 'StmtSimple', statementType: 'SELECT',
    hasStatementText: true, estimatedCost: cost, statementKey: 'b1/s1', operators: [], queryPlans: [query],
    warnings: Array.from({ length: warnings }, () => ({ nodeId: null, kind: 'SpillToTempDb' })), missingIndexes: [] };
  return planEvidence({}, statement, query)!;
}

test('M01 separates compilation and two executions and preserves zero, missing and LOB counters', () => {
  const input = [compile, io(0), execution(35, 17), '(7 rows affected)',
    "Table 'Workfile'. Scan count 0, logical reads 4, read-ahead reads 0.", execution(0, 0)].join('\r\n');
  const parsed = parseStatistics(input);
  expect(parsed.times.map(time => [time.kind, time.start, time.end, time.cpu, time.elapsed]))
    .toEqual([['compile', 1, 2, 88, 90], ['execution', 4, 5, 35, 17], ['execution', 8, 9, 0, 0]]);
  expect(parsed.io.map(record => [record.kind, record.start, record.fields.logical, record.fields.physical, record.fields.lobLogical]))
    .toEqual([['table', 3, 0, 0, 2], ['Workfile', 7, 4, undefined, undefined]]);
  const onlySecond: MeasurementRun = { id: 1, parsed, timeLine: 8, ioLines: new Set([7]), confirmed: true, excluded: false };
  const selected = summarizeWithLob([onlySecond]).summary.metrics;
  expect([selected.elapsed.median, selected.cpu.median, selected.logical.median, selected.physical.median]).toEqual([0, 0, 4, null]);
});

test('M02 independently checks unordered series hand medians, ranges and rates', () => {
  const before = [100, 95, 120, 99, 105].map((time, i) => sample(i + 1, 200 + i * 10, time, 100 - i));
  const after = [40, 45, 60, 55, 50].map((time, i) => sample(i + 1, 150 - i * 10, time, 200 + i));
  const source = evidence(before, after);
  expect(source.summary.sides.before.metrics.elapsed).toEqual({ n: 5, median: 100, min: 95, max: 120 });
  expect(source.summary.sides.after.metrics.elapsed).toEqual({ n: 5, median: 50, min: 40, max: 60 });
  const result = correlate({ before: null, after: null }, source, { before: null, after: null }, {});
  expect(result.rows.slice(0, 4).map(row => [row.delta, row.decreaseRate]))
    .toEqual([[-50, 50], [-90, 90 / 220 * 100], [104, -104 / 98 * 100], [0, null]]);
  expect(result.observations[0]).toMatch(/경과시간은 감소했고 논리적 읽기는 증가/);
});

test.each([
  ['M03', [50, 100, 200], [30, 50, 100], [-50, -20, -100], ''],
  ['M04', [50, 100, 200], [30, 50, 300], [-50, -20, 100], '경과시간은 감소했고 논리적 읽기는 증가'],
  ['M05', [50, 100, 200], [30, 150, 200], [50, -20, 0], 'CPU 사용시간은 감소했고 실행 경과시간은 증가'],
] as const)('%s checks independent observed deltas with no inferred root cause', (_, before, after, expected, phrase) => {
  const result = correlate({ before: null, after: null },
    evidence([sample(1, before[0], before[1], before[2])], [sample(1, after[0], after[1], after[2])]),
    { before: null, after: null }, {});
  expect(result.rows.slice(0, 3).map(row => row.delta)).toEqual(expected);
  expect(result.observations.join(' ')).toMatch(phrase);
  if (!phrase) expect(result.observations).toEqual([]);
  expect(result.limitations).toContain('유효 표본이 한 번뿐인 지표가 있습니다.');
});

test('M06 compares estimates only as observations under a confirmed relationship', () => {
  const plans = { before: plan(4, 1), after: plan(1, 0) };
  const source = evidence([sample(1, 30, 30, 9)], [sample(1, 30, 45, 9)]);
  const scope = {};
  const attribution = { kind: 'actual' as const, sameRun: false, capturedAt: '', note: '', includeOperator: false };
  const links = { before: makeLink(plans.before, source.runs.before, scope, attribution),
    after: makeLink(plans.after, source.runs.after, scope, attribution) };
  const result = correlate(plans, source, links, scope);
  expect(result.status).toEqual({ before: 'related', after: 'related' });
  expect(result.observations).toEqual(['Showplan 문장 추정 비용은 감소했고 SSMS 실측 경과시간은 증가했습니다. 수집 조건과 계획을 함께 검토하세요.']);
  const changed = correlate(plans, source, links, {});
  expect(changed.status).toEqual({ before: 'stale', after: 'stale' });
  expect(changed.observations).toEqual([]);
});

test.each(['M07', 'M08'] as const)('%s warning disappearance or time difference has independent metrics', id => {
  const plans = { before: plan(1, 1), after: plan(1, id === 'M07' ? 0 : 1) };
  const source = evidence([sample(1, 20, 30, 4)], [sample(1, 20, id === 'M07' ? 30 : 25, 4)]);
  const scope = {};
  const attribution = { kind: 'actual' as const, sameRun: true, capturedAt: '', note: '', includeOperator: false };
  const links = { before: makeLink(plans.before, source.runs.before, scope, attribution),
    after: makeLink(plans.after, source.runs.after, scope, attribution) };
  const result = correlate(plans, source, links, scope);
  expect(result.status).toEqual({ before: 'same-run', after: 'same-run' });
  expect(result.rows[0].delta).toBe(id === 'M07' ? 0 : -5);
  expect(result.observations).toEqual([]);
  const blocks = JSON.stringify(correlationBlocks(result));
  expect(blocks).toContain('STATISTICS TIME');
  expect(blocks).toContain('Showplan XML');
  expect(blocks).toContain('관측된 변화의 원인은 별도 검증이 필요');
});

test.each([
  ['M09', 'parameters'], ['M10', 'cache'],
] as const)('%s withholds integrated performance comparison with mismatched conditions', (_, key) => {
  const source = evidence([sample(1, 100, 30, 9)], [sample(1, 45, 15, 3)]);
  source.summary.conditions[key] = 'different';
  const result = correlate({ before: null, after: null }, source, { before: null, after: null }, {});
  expect(result.rows.every(row => row.delta === null && row.held === '서로 다른 측정 조건')).toBe(true);
  expect(result.observations).toEqual([]);
});

test('M11 retains valid TIME while holding missing IO and uneven sample counts', () => {
  const source = evidence([sample(1, 95, 90, 8), sample(2, 110, 100), sample(3, 123, 110)],
    [sample(1, 48, 50)]);
  const result = correlate({ before: null, after: null }, source, { before: null, after: null }, {});
  expect(result.rows[0].delta).toBe(-50);
  expect(result.rows[2].held).toBe('한쪽 또는 양쪽 값 미기록');
  expect(result.limitations).toContain('전후 표본 수가 2배 이상이며 2회 이상 차이 나는 지표가 있습니다.');
});

test('M12 keeps both zero baselines and unsupported localized placeholders explicit', () => {
  const source = evidence([sample(1, 0, 0, 0)], [sample(1, 10, 50, 0)]);
  const result = correlate({ before: null, after: null }, source, { before: null, after: null }, {});
  expect(result.rows[0].delta).toBe(50);
  expect(result.rows[0].decreaseRate).toBeNull();
  const parsed = parseStatistics('SQL Server 실행 시간:\n CPU 시간 = 5 ms, 경과 시간 = 3 ms.');
  expect(parsed.times).toEqual([]);
  expect(parsed.warnings[0]).toMatchObject({ code: 'other-line' });
});
