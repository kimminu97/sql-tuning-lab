import { conditionKeys, measureDifference, metricKeys, rateLabel, type Measurements, type Metric } from '../report/measurements';
import { maxCounter, type IoRecord, type Statistics } from './ssmsParser';

export const measurementSides = ['before', 'after'] as const;
export type MeasurementSide = typeof measurementSides[number];
export const sideLabels = { before: '튜닝 전', after: '튜닝 후' };
export const maxRuns = 24;
export const lobMetrics = ['lobLogical', 'lobPhysical', 'lobAhead', 'lobPageServer', 'lobPageServerAhead'] as const;
export type LobMetric = typeof lobMetrics[number];
export type MeasurementRun = {
  id: number;
  parsed: Statistics | null;
  timeLine: number | null;
  ioLines: ReadonlySet<number>;
  confirmed: boolean;
  excluded: boolean;
};
export type MetricSummary = { n: number; median: number | null; min: number | null; max: number | null };
export const runStates = ['chosen', 'excluded', 'pending'] as const;
type Selection = { id: number; state: typeof runStates[number]; timeLine: number | null; ioCount: number };
export type SideSummary = { runs: Selection[]; metrics: Record<Metric, MetricSummary> };
export type SsmsSummary = {
  source: 'ssms-selected';
  targetConfirmed: boolean;
  conditions: Measurements['conditions'];
  sides: Record<MeasurementSide, SideSummary>;
};

function metricRecord<T>(get: (metric: Metric) => T): Record<Metric, T> {
  return { elapsed: get('elapsed'), cpu: get('cpu'), logical: get('logical'), physical: get('physical') };
}

export function summarizeSamples(values: number[]): MetricSummary {
  if (!values.length) return { n: 0, median: null, min: null, max: null };
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return { n: sorted.length, median, min: sorted[0], max: sorted[sorted.length - 1] };
}

function selectedTotal(io: IoRecord[], key: 'logical' | 'physical' | 'readAhead' | LobMetric) {
  let sum = 0;
  if (!io.length) return null;
  for (const record of io) {
    const value = record.fields[key];
    if (value === undefined) return null;
    sum += value;
    if (sum > maxCounter) return null;
  }
  return sum;
}

function summarizeSide(runs: readonly MeasurementRun[], includeLob: boolean) {
  const values = metricRecord<number[]>(() => []);
  const lob = Object.fromEntries(lobMetrics.map(key => [key, [] as number[]])) as Record<LobMetric, number[]>;
  const readAhead: number[] = [];
  const ledger = runs.map(run => {
    const state: Selection['state'] = run.excluded ? 'excluded' : run.confirmed && run.parsed ? 'chosen' : 'pending';
    if (state !== 'chosen' || !run.parsed) return { id: run.id, state, timeLine: null, ioCount: 0 };
    const time = run.parsed.times.find(record => record.kind === 'execution' && record.start === run.timeLine);
    if (time?.elapsed != null) values.elapsed.push(time.elapsed);
    if (time?.cpu != null) values.cpu.push(time.cpu);
    const io = run.parsed.io.filter(record => run.ioLines.has(record.start));
    for (const key of ['logical', 'physical'] as const) {
      const total = selectedTotal(io, key);
      if (total !== null) values[key].push(total);
    }
    if (includeLob) {
      const ahead = selectedTotal(io, 'readAhead');
      if (ahead !== null) readAhead.push(ahead);
      for (const key of lobMetrics) {
        const total = selectedTotal(io, key);
        if (total !== null) lob[key].push(total);
      }
    }
    return { id: run.id, state, timeLine: time?.start ?? null, ioCount: io.length };
  });
  const summary: SideSummary = { runs: ledger, metrics: metricRecord(metric => summarizeSamples(values[metric])) };
  return { summary, lob, readAhead: summarizeSamples(readAhead) };
}

export function summarizeRuns(runs: Record<MeasurementSide, readonly MeasurementRun[]>) {
  return { before: summarizeSide(runs.before, false).summary, after: summarizeSide(runs.after, false).summary };
}

export function summarizeWithLob(runs: readonly MeasurementRun[]) {
  const { summary, lob, readAhead } = summarizeSide(runs, true);
  return { summary, readAhead, lob: Object.fromEntries(lobMetrics.map(key => [key, summarizeSamples(lob[key])])) as Record<LobMetric, MetricSummary> };
}

export function hasSideValues(side: SideSummary) {
  return metricKeys.some(metric => side.metrics[metric].n > 0);
}

export function hasSsmsValues(sides: SsmsSummary['sides']) {
  return measurementSides.some(side => hasSideValues(sides[side]));
}

export function comparisonStatus(summary: SsmsSummary) {
  if (!measurementSides.every(side => hasSideValues(summary.sides[side])))
    return '비교 보류 · 전후 중 한쪽에 확인된 표본이 없습니다.';
  if (!summary.targetConfirmed) return '측정 대상 불확실 · 전후 비교 대상을 확인하세요.';
  if (!metricKeys.some(key => summary.sides.before.metrics[key].n && summary.sides.after.metrics[key].n))
    return '비교 보류 · 전후에 공통으로 기록된 지표가 없습니다.';
  if (conditionKeys.some(key => summary.conditions[key] === 'different'))
    return '직접 비교 주의 · 서로 다른 측정 조건이 있습니다.';
  if (conditionKeys.some(key => summary.conditions[key] === 'unconfirmed'))
    return '조건 검증 부족 · 수치 차이만 표시합니다.';
  return '비교 가능 · 사용자가 측정 대상과 조건을 확인했습니다.';
}

const formatter = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 1 });
export const statValue = (value: number | null) => value === null ? '미기록' : formatter.format(value);
export function ssmsRows(summary: SsmsSummary) {
  return metricKeys.map(key => {
    const before = summary.sides.before.metrics[key];
    const after = summary.sides.after.metrics[key];
    const difference = summary.targetConfirmed ? measureDifference(before.median, after.median)
      : measureDifference(null, null);
    return { key, before, after, delta: difference.delta, rate: difference.delta === null ? '보류' :
      rateLabel({ ...difference, before: { value: before.median }, after: { value: after.median } }) };
  });
}
