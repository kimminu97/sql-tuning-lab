import type { PlanOperator, PlanStatement, QueryPlan } from './api/executionPlanApi';
import { analyzeBottlenecks, holdLabels, metrics, metricValue, type BottleneckCandidate, type Metric } from './bottleneckAnalysis';
import { operatorMetrics } from './components/planComparisonMetrics';

export type BottleneckPair = { before: PlanOperator; after: PlanOperator };
export type BottleneckComparison = ReturnType<typeof compareBottlenecks>;

function evidenceLabels(candidate: BottleneckCandidate) {
  return new Set(candidate.diagnostics.map(item => {
    const kind = item.evidenceType === 'xml-warning' ? 'XML 경고' : '기록';
    const detail = item.convertIssue ?? item.memoryGrant?.warningKind ?? item.statistics?.warningKind;
    return item.ruleId + ' ' + kind + (detail ? ' · ' + detail : '');
  }));
}

export function compareBottlenecks(before: PlanStatement, beforePlan: QueryPlan | undefined, after: PlanStatement,
  afterPlan: QueryPlan | undefined, selected: BottleneckPair | undefined, confirmed: BottleneckPair[]) {
  const left = analyzeBottlenecks(before, beforePlan);
  const right = analyzeBottlenecks(after, afterPlan);
  const pending = { left, right, pair: null, rows: [], introduced: [], noLongerRecorded: [] };
  if (!beforePlan || !afterPlan || !selected?.before.operatorKey || !selected.after.operatorKey ||
    !confirmed.some(pair => pair.before === selected.before && pair.after === selected.after)) return pending;
  const a = left.byOperator.get(selected.before.operatorKey);
  const b = right.byOperator.get(selected.after.operatorKey);
  if (a?.op !== selected.before || b?.op !== selected.after) return pending;
  const basis = operatorMetrics(selected.before, selected.after).basis;
  const leftEvidence = evidenceLabels(a);
  const rightEvidence = evidenceLabels(b);
  return {
    left, right, pair: selected,
    introduced: [...rightEvidence].filter(item => !leftEvidence.has(item)),
    noLongerRecorded: [...leftEvidence].filter(item => !rightEvidence.has(item)),
    rows: metrics.map(metric => {
      const x = a.observations![metric];
      const y = b.observations![metric];
      const hold = x.hold ? holdLabels[x.hold] : y.hold ? holdLabels[y.hold] : x.timeBasis !== y.timeBasis
        ? '전후 시간 기록 의미 또는 모드가 다름' : metric !== 'estimate' ? basis : null;
      const delta = !hold && x.value !== undefined && y.value !== undefined ?
        (typeof x.value === 'bigint' && typeof y.value === 'bigint' ? y.value - x.value :
          typeof x.value === 'number' && typeof y.value === 'number' ? y.value - x.value : null) : null;
      const rank = (ranking: typeof left.rankings, key: Metric, candidate: BottleneckCandidate) =>
        ranking[key].rows.find(row => row.candidate === candidate)?.rank ?? null;
      return {
        metric,
        before: x.value === undefined ? null : metricValue(x.value),
        after: y.value === undefined ? null : metricValue(y.value),
        rankBefore: rank(left.rankings, metric, a), rankAfter: rank(right.rankings, metric, b),
        delta: delta === null ? null : (delta > 0 ? '+' : '') + metricValue(delta),
        hold,
      };
    }),
  };
}
