import type { PlanOperator, PlanStatement, QueryPlan } from '../api/executionPlanApi';
import { structuralTypes } from '../components/planComparisonMetrics';
import { planRuleIds, zeroPlanDiagnosticCounts } from '../planDiagnostics';
import { advancedPlanSummary, scopedPlanDiagnostics, unsigned } from '../advancedPlanEvidence';
import { conditionKeys, measureDifference, rateLabel } from '../report/measurements';
import { hasSideValues, lobMetrics, measurementSides, type LobMetric, type MeasurementSide,
  type MetricSummary, type SsmsSummary } from './ssmsMeasurements';

export type SideMap<T> = Record<MeasurementSide, T>;
export type RunReference = { id: number; timeLine: number | null; ioLines: readonly number[]; revision: object };
export type StatisticsEvidence = {
  summary: SsmsSummary;
  runs: SideMap<RunReference[]>;
  lob: SideMap<Record<LobMetric, MetricSummary>>;
  readAhead?: SideMap<MetricSummary>;
};

const joins = ['Inner Join', 'Left Outer Join', 'Right Outer Join', 'Full Outer Join',
  'Left Semi Join', 'Right Semi Join', 'Left Anti Semi Join', 'Right Anti Semi Join'];
export const structureLabels = [...structuralTypes, ...joins];
const safeCounter = (value: string | null | undefined) => value != null && /^\d+$/.test(value) ? value : null;

import { scopedIndexReview } from '../indexComparison';
import { repeatedCompositions } from '../indexAnalysis';
import { analyzeBottlenecks, metricValue } from '../bottleneckAnalysis';

export type PlanEvidence = NonNullable<ReturnType<typeof planEvidence>>;
export function planEvidence(file: object | undefined, statement?: PlanStatement, query?: QueryPlan, selected?: PlanOperator | null) {
  if (!file || !statement) return null;
  const keys = new Set(query?.operatorKeys);
  const operators = query ? statement.operators.filter(op => op.operatorKey && keys.has(op.operatorKey)) : [];
  const counts = new Map<string, number>();
  for (const op of operators) {
    counts.set(op.category, (counts.get(op.category) ?? 0) + 1);
    if (op.logicalOp && joins.includes(op.logicalOp)) counts.set(op.logicalOp, (counts.get(op.logicalOp) ?? 0) + 1);
  }
  if (!selected?.operatorKey || !keys.has(selected.operatorKey)) selected = null;
  const cpu = safeCounter(query?.timeStats?.cpuTimeMs);
  const elapsed = safeCounter(query?.timeStats?.elapsedTimeMs);
  const diagnosticCounts = query && statement.diagnostics
    ? zeroPlanDiagnosticCounts() : null;
  const scoped = scopedPlanDiagnostics(statement, query);
  if (diagnosticCounts) {
    for (const diagnosis of scoped) {
      if (planRuleIds.includes(diagnosis.ruleId))
        diagnosticCounts[diagnosis.ruleId]++;
    }
  }
  const advanced = advancedPlanSummary(scoped);
  const review = query ? analyzeBottlenecks(statement, query) : undefined;
  const candidate = selected?.operatorKey ? review?.byOperator.get(selected.operatorKey) : undefined;
  const logical = candidate?.observations?.logical;
  const executionCount = candidate?.observations?.executions;
  const indexReview = query ? scopedIndexReview(statement, query) : undefined;
  const grant = scoped.find(item => item.evidenceType === 'memory-grant')?.memoryGrant;
  return {
    file, statementKey: statement.statementKey ?? null, planKey: query?.planKey ?? null,
    batch: statement.batch, statement: statement.statementIndex ?? statement.id, plan: query?.planIndex ?? null,
    estimatedCost: statement.estimatedCost, relOps: statement.operators.length,
    warnings: statement.warnings.length, indexes: statement.missingIndexes.length,
    structure: structureLabels.map(label => ({ label, count: counts.get(label) ?? 0 })),
    runtime: operators.some(op => op.counterCount > 0) || cpu !== null || elapsed !== null,
    cpu, elapsed, diagnosticCounts,
    indexReview: indexReview ? { suggestions: indexReview.proposals.length, lookups: indexReview.accessCounts.lookup,
      repeated: repeatedCompositions(indexReview), recordedIndex: selected?.indexAccess?.indexRecorded ?? null,
      executions: executionCount?.value === undefined ? null : metricValue(executionCount.value) } : undefined,
    bottlenecks: review ? { candidates: review.candidates.length, warnings: review.warningCount,
      logicalReads: logical?.value === undefined ? null : metricValue(logical.value) } : undefined,
    advanced: diagnosticCounts ? { ...advanced, grantedKb: unsigned(grant?.recordedMetrics.GrantedMemory),
      maxUsedKb: unsigned(grant?.recordedMetrics.MaxUsedMemory) } : null,
    operator: selected ? { key: selected.operatorKey!, nodeId: selected.nodeId, estimateRows: selected.estimateRows,
      actualRows: safeCounter(selected.actualRows), executions: safeCounter(selected.actualExecutions),
      workers: selected.counterCount } : null,
  };
}

export const planKinds = ['unknown', 'estimated', 'actual'] as const;
export type LinkEvidence = { kind: typeof planKinds[number]; sameRun: boolean; capturedAt: string; note: string; includeOperator: boolean };
export type PlanStatisticsLink = {
  plan: PlanEvidence; runs: RunReference[]; evidence: LinkEvidence; sqlScope: object; stale?: boolean;
};
export type LinkStatus = 'unlinked' | 'related' | 'same-run' | 'insufficient' | 'stale';
export const linkStatusLabels: Record<LinkStatus, string> = {
  unlinked: '연결되지 않음', related: '사용자 지정 연결', 'same-run': '같은 실행에서 수집했다고 사용자 확인',
  insufficient: '확인 정보 부족', stale: '원본 변경으로 재확인 필요',
};
export const planKindLabels = { unknown: '미확인', estimated: '예상 실행계획', actual: '실제 실행계획' };

export function makeLink(plan: PlanEvidence | null, runs: RunReference[], sqlScope: object, evidence: LinkEvidence): PlanStatisticsLink | null {
  if (!plan?.statementKey || !plan.planKey || !runs.length) return null;
  return { plan, runs, sqlScope, evidence: { ...evidence,
    includeOperator: evidence.includeOperator && !!plan.operator,
    sameRun: evidence.sameRun && evidence.kind === 'actual' && runs.length === 1 } };
}

export function linkStatus(link: PlanStatisticsLink | null, plan: PlanEvidence | null, runs: RunReference[], sqlScope: object): LinkStatus {
  if (!link) return plan?.statementKey && plan.planKey && runs.length ? 'unlinked' : 'insufficient';
  if (link.stale || !plan || link.sqlScope !== sqlScope || link.plan.file !== plan.file || link.plan.statementKey !== plan.statementKey ||
    link.plan.planKey !== plan.planKey || (link.evidence.includeOperator && link.plan.operator?.key !== plan.operator?.key) ||
    link.runs.length !== runs.length || link.runs.some((run, i) => run.id !== runs[i].id || run.revision !== runs[i].revision))
    return 'stale';
  return link.evidence.sameRun ? 'same-run' : 'related';
}

export type Correlation = ReturnType<typeof correlate>;
const metrics = ['elapsed', 'cpu', 'logical', 'physical', ...lobMetrics] as const;
export const correlationMetricLabels: Record<typeof metrics[number], string> = {
  elapsed: '실행 경과시간 (ms)', cpu: '실행 CPU (ms)', logical: '논리적 읽기 (페이지)', physical: '물리적 읽기 (페이지)',
  lobLogical: 'LOB 논리적 읽기 (페이지)', lobPhysical: 'LOB 물리적 읽기 (페이지)', lobAhead: 'LOB 미리 읽기 (페이지)',
  lobPageServer: 'LOB 페이지 서버 읽기 (페이지)', lobPageServerAhead: 'LOB 페이지 서버 미리 읽기 (페이지)',
};
export type CorrelationMetric = typeof metrics[number];

export function correlate(
  plans: SideMap<PlanEvidence | null>, evidence: StatisticsEvidence | null, links: SideMap<PlanStatisticsLink | null>, sqlScope: object,
) {
  const summary = evidence?.summary ?? null;
  const status = {
    before: linkStatus(links.before, plans.before, evidence?.runs.before ?? [], sqlScope),
    after: linkStatus(links.after, plans.after, evidence?.runs.after ?? [], sqlScope),
  };
  const observations: string[] = [];
  const limitations: string[] = [];
  const baseHold = !summary ? '확인된 SSMS 측정값 없음' :
    !measurementSides.every(side => hasSideValues(summary.sides[side])) ? '한쪽 또는 양쪽에 확인된 주요 표본 없음' :
    !summary.targetConfirmed ? '전후 실행 범위 미확인' :
    conditionKeys.some(key => summary.conditions[key] === 'different') ? '서로 다른 측정 조건' : null;
  if (baseHold) limitations.push('실측 차이 비교 보류 · ' + baseHold);
  if (summary && conditionKeys.some(key => summary.conditions[key] === 'unconfirmed'))
    limitations.push('확인되지 않은 측정 조건이 있습니다.');
  const notLinked = !measurementSides.every(side => status[side] === 'related' || status[side] === 'same-run');
  if (notLinked) limitations.push('계획과 실측값을 함께 해석하려면 전후 연결을 확인하세요.');
  if (summary && measurementSides.some(side => summary.sides[side].runs.some(run => run.state === 'excluded')))
    limitations.push('집계에서 제외한 회차가 있습니다.');
  if (summary && measurementSides.some(side => summary.sides[side].runs.some(run => run.state === 'pending')))
    limitations.push('실행 범위 또는 기록 선택을 확인하지 않은 회차는 집계에서 보류했습니다.');
  const rows = metrics.map(key => {
    const metric = (side: MeasurementSide) => key === 'elapsed' || key === 'cpu' || key === 'logical' || key === 'physical'
      ? summary?.sides[side].metrics[key] : evidence?.lob[side][key];
    const before = metric('before');
    const after = metric('after');
    const a = before?.median ?? null;
    const b = after?.median ?? null;
    const held = baseHold ?? (a === null || b === null ? '한쪽 또는 양쪽 값 미기록' : null);
    const difference = held ? measureDifference(null, null) : measureDifference(a, b);
    return { key, before, after, ...difference, held, rate: held ? '보류' :
      rateLabel({ ...difference, before: { value: a }, after: { value: b } }) };
  });
  const relevant = rows.filter(row => row.before?.n || row.after?.n);
  if (relevant.some(({ before, after }) => before?.n === 1 || after?.n === 1))
    limitations.push('유효 표본이 한 번뿐인 지표가 있습니다.');
  if (relevant.some(({ before, after }) => {
    const a = before?.n ?? 0;
    const b = after?.n ?? 0;
    return a > 0 && b > 0 && Math.max(a, b) >= 2 * Math.min(a, b) && Math.abs(a - b) >= 2;
  })) limitations.push('전후 표본 수가 2배 이상이며 2회 이상 차이 나는 지표가 있습니다.');
  if (relevant.some(row => [row.before, row.after].some(sample => sample && sample.n > 1 &&
    sample.max! - sample.min! > sample.median!)))
    limitations.push('최대−최소 범위가 중앙값보다 큰 지표가 있습니다.');

  const [elapsed, cpu, logical] = rows.map(row => row.delta);
  if (elapsed !== null && logical !== null && elapsed < 0 && logical > 0)
    observations.push('실행 경과시간은 감소했고 논리적 읽기는 증가했습니다. 병렬성, 캐시와 실행 조건을 함께 검토하세요.');
  if (elapsed !== null && logical !== null && elapsed > 0 && logical < 0)
    observations.push('논리적 읽기는 감소했고 실행 경과시간은 증가했습니다. 대기, CPU와 실행 조건을 함께 확인하세요.');
  if (elapsed !== null && cpu !== null && elapsed > 0 && cpu < 0)
    observations.push('CPU 사용시간은 감소했고 실행 경과시간은 증가했습니다. 별도 측정으로 원인을 확인하세요.');
  if (!notLinked && plans.before && plans.after && plans.before.planKey && plans.after.planKey && !baseHold) {
    const { before, after } = plans;
    if ((elapsed === 0 || logical === 0) && before.structure.some((row, i) => row.count !== after.structure[i].count))
      observations.push('관찰한 계획 연산 유형의 개수가 바뀌었으며 ' +
        [elapsed === 0 ? '경과시간' : '', logical === 0 ? '논리적 읽기' : ''].filter(Boolean).join('과 ') +
        ' 중앙값은 같았습니다.');
    if (elapsed !== null && elapsed > 0 && before.estimatedCost !== null && after.estimatedCost !== null &&
      after.estimatedCost < before.estimatedCost)
      observations.push('Showplan 문장 추정 비용은 감소했고 SSMS 실측 경과시간은 증가했습니다. 수집 조건과 계획을 함께 검토하세요.');
  }
  const readAhead = evidence?.readAhead;
  const a = readAhead?.before.median ?? null, b = readAhead?.after.median ?? null;
  const readAheadHeld = baseHold ?? (a === null || b === null ? '한쪽 또는 양쪽 값 미기록' : null);
  const difference = readAheadHeld ? measureDifference(null, null) : measureDifference(a, b);
  return { plans, evidence, links, sqlScope, status, rows, observations, limitations,
    readAhead: readAhead ? { ...readAhead, held: readAheadHeld, rate: readAheadHeld ? '보류' :
      rateLabel({ ...difference, before: { value: a }, after: { value: b } }) } : undefined };
}
