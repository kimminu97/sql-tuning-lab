import type { PlanDiagnostic, PlanOperator, PlanStatement, QueryPlan } from './api/executionPlanApi';
import { cardinalityHoldLabels, planRuleIds } from './planDiagnostics';

export const bottleneckPolicyVersion = 1;
export const reviewLimit = 5;
export const reviewGroups = {
  warning: 'A · 명시적 경고 확인',
  runtime: 'B · 런타임 수치 검토',
  structure: 'C · 추정 및 구조 검토',
  held: 'D · 판단 보류',
} as const;
export type ReviewGroup = keyof typeof reviewGroups;

export const metricDefinitions = {
  logical: { label: '논리적 읽기', unit: '페이지', source: 'ActualLogicalReads' },
  physical: { label: '물리적 읽기', unit: '페이지', source: 'ActualPhysicalReads' },
  readAhead: { label: '미리 읽기', unit: '페이지', source: 'ActualReadAheads' },
  cpu: { label: 'CPU 기록', unit: 'ms', source: 'ActualCPUms' },
  elapsed: { label: '경과시간 기록', unit: 'ms', source: 'ActualElapsedms' },
  executions: { label: '실제 실행 횟수', unit: '회', source: 'ActualExecutions' },
  rowGap: { label: '읽은 행과 반환 행의 차이', unit: '행', source: 'ActualRowsRead − ActualRows' },
  cardinality: { label: '행 수 추정 차이', unit: '행/회', source: '비교 가능한 실행당 실제·추정의 절대 차이' },
  estimate: { label: '추정 하위 트리 비용', unit: '추정 비용 단위', source: 'EstimatedTotalSubtreeCost' },
} as const;
export type Metric = keyof typeof metricDefinitions;
export const metrics = Object.keys(metricDefinitions) as Metric[];

export const holdLabels = {
  'runtime-absent': '런타임 카운터 미기록',
  'worker-scope': '병렬·분산·교환 또는 단일 직렬 작업자 확인 불가',
  'plan-completion': 'QueryPlan의 실행 완료 근거 부족',
  'operator-completion': '연산자의 스캔 종료 근거 부족',
  'zero-executions': '기록된 실행 횟수 0',
  'missing-values': '필요한 값이 미기록이거나 유효 범위 밖',
  'time-semantics': '시간 기록의 의미 확인 불가',
  'execution-mode': '시간 비교에 필요한 실제 실행 모드 확인 불가',
  'mixed-time-basis': '비교 대상의 시간 의미 또는 실행 모드가 혼합됨',
  'unsupported-operator': '읽은 행과 반환 행을 비교하는 연산자 범위 밖',
  'zero-read': '읽은 행 수 0',
  'reversed-rows': '반환 행 수가 읽은 행 수보다 큼',
  'cardinality-basis': '기존 추정·실제 행 수 비교 정책에서 보류',
} as const;
export type Hold = keyof typeof holdLabels;
type TimeBasis = 'exclusive-row' | 'exclusive-batch' | 'inclusive-row';
type Value = bigint | number;
type Observation = { value?: Value; hold?: Hold; timeBasis?: TimeBasis };
type Worker = NonNullable<PlanOperator['workerCounters']>[number];

export type BottleneckCandidate = {
  key: string;
  op?: PlanOperator;
  diagnostics: PlanDiagnostic[];
  observations?: Record<Metric, Observation>;
  group: ReviewGroup;
  topMetrics: Metric[];
  returnedPercent?: string;
  rowsPerExecution?: string;
  logicalReadsPerExecution?: string;
};
export type MetricRanking = {
  rows: { candidate: BottleneckCandidate; value: Value; rank: number }[];
  holds: Partial<Record<Hold, number>>;
  timeBasis?: TimeBasis;
};
export type BottleneckAnalysis = {
  statement: PlanStatement;
  plan?: QueryPlan;
  operators: number;
  candidates: BottleneckCandidate[];
  byOperator: ReadonlyMap<string, BottleneckCandidate>;
  rankings: Record<Metric, MetricRanking>;
  warningCount: number;
};

export const timeBasisLabels: Record<TimeBasis, string> = {
  'exclusive-row': 'Row · 연산자 자체 시간',
  'exclusive-batch': 'Batch · 연산자 자체 시간',
  'inclusive-row': 'Row · 하위 작업을 포함하는 기록',
};
export const bottleneckLimitation = '검토 그룹은 조사 순서를 안내합니다. 실제 병목 원인과 튜닝 효과는 추가 검증이 필요합니다.';
const accessTypes = new Set(['Table Scan', 'Clustered Index Scan', 'Index Scan', 'Clustered Index Seek', 'Index Seek',
  'Key Lookup', 'RID Lookup']);
const maxCounter = 18446744073709551615n;
const maxPreciseRowCount = BigInt(Number.MAX_SAFE_INTEGER);
const rawMetrics = ['logical', 'physical', 'readAhead', 'cpu', 'elapsed', 'executions'] as const;
function counter(value?: string | null) {
  if (typeof value !== 'string' || !/^\d{1,20}$/.test(value)) return undefined;
  const parsed = BigInt(value);
  return parsed <= maxCounter ? parsed : undefined;
}

function finite(value?: number | null) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

// Nonnegative fixed-point arithmetic. Round half up, then trim zeros.
function divide(value: bigint | undefined, divisor: bigint | undefined, factor = 1n, places = 6) {
  if (value === undefined || !divisor) return undefined;
  const precision = 10n ** BigInt(places);
  const scaled = (value * factor * precision * 2n + divisor) / (divisor * 2n);
  const fraction = (scaled % precision).toString().padStart(places, '0').replace(/0+$/, '');
  return (scaled / precision).toString() + (fraction ? '.' + fraction : '');
}

const held = (hold: Hold): Observation => ({ hold });
function observed(value: Value | undefined, hold?: Hold): Observation {
  return value === undefined ? held(hold ?? 'missing-values') : { value, hold };
}

function executionHold(op: PlanOperator, worker: Worker | undefined, plan: QueryPlan) {
  if (!op.counterCount) return 'runtime-absent';
  if (!worker || !op.serialRuntime || plan.unsupportedWorkerScope ||
    plan.degreeOfParallelism !== undefined && plan.degreeOfParallelism !== 1)
    return 'worker-scope';
  if (!plan.completedRuntimeEvidence) return 'plan-completion';
  const executions = counter(worker.actualExecutions);
  if (executions === undefined) return 'missing-values';
  if (executions > 0n && (counter(worker.actualEndOfScans) ?? -1n) < executions) return 'operator-completion';
  return undefined;
}

function timeObservation(value: string | null | undefined, hold: Hold | undefined,
  flag: boolean | undefined, mode: Worker['executionMode']): Observation {
  const time = observed(counter(value), hold);
  if (time.hold) return time;
  if (flag === undefined || flag === false && mode === 'Batch') return { ...time, hold: 'time-semantics' };
  if (!mode) return { ...time, hold: 'execution-mode' };
  return { ...time, timeBasis: flag ? mode === 'Row' ? 'exclusive-row' : 'exclusive-batch' : 'inclusive-row' };
}

function operatorCandidate(op: PlanOperator, plan: QueryPlan, diagnostics: PlanDiagnostic[]): BottleneckCandidate {
  const workers = op.workerCounters ?? [];
  const worker = workers.length === 1 ? workers[0] : undefined;
  const read = counter(worker?.actualRowsRead);
  const rows = counter(worker?.actualRows);
  const executions = counter(worker?.actualExecutions);
  const logical = counter(worker?.actualLogicalReads);
  const guard = executionHold(op, worker, plan);
  const activeGuard = guard ?? (executions === 0n ? 'zero-executions' : undefined);
  const rowGuard = !accessTypes.has(op.category) ? 'unsupported-operator' : activeGuard ??
    (read === undefined || rows === undefined ? 'missing-values' : read === 0n ? 'zero-read' :
      rows > read ? 'reversed-rows' : undefined);
  const estimated = finite(op.estimateRows);
  const average = finite(op.actualRowsPerExecution);
  // Use existing PLAN003 eligibility, including non-alerting comparisons. Keep the legacy ratio separate.
  const cardinality = !op.cardinalityHoldReason && finite(op.actualToEstimatedRatio) !== undefined &&
    estimated !== undefined && average !== undefined && estimated <= Number.MAX_SAFE_INTEGER &&
    rows !== undefined && rows <= maxPreciseRowCount ? observed(Math.abs(average - estimated), activeGuard) :
    held('cardinality-basis');
  const observations: Record<Metric, Observation> = {
    logical: observed(logical, activeGuard),
    physical: observed(counter(worker?.actualPhysicalReads), activeGuard),
    readAhead: observed(counter(worker?.actualReadAheads), activeGuard),
    cpu: timeObservation(worker?.cpuTimeMs, activeGuard, plan.exclusiveProfileTimeActive, worker?.executionMode),
    elapsed: timeObservation(worker?.elapsedTimeMs, activeGuard, plan.exclusiveProfileTimeActive, worker?.executionMode),
    executions: observed(executions, guard),
    rowGap: rowGuard ? held(rowGuard) : observed(read! - rows!),
    cardinality,
    estimate: observed(finite(op.estimatedTotalSubtreeCost)),
  };
  // The raw worker count still conveys scope when individual metrics cannot be aggregated.
  if (workers.length > 1 || !op.counterCount) {
    for (const metric of rawMetrics) observations[metric] = held(op.counterCount ? 'worker-scope' : 'runtime-absent');
  }
  const lookup = diagnostics.find(diagnostic => diagnostic.ruleId === 'PLAN005')?.lookup;
  return {
    key: op.operatorKey!, op, diagnostics, observations, group: 'held', topMetrics: [],
    returnedPercent: rowGuard ? undefined : divide(rows, read, 100n, 2),
    rowsPerExecution: activeGuard ? undefined : lookup?.rowsPerExecution ?? divide(rows, executions),
    logicalReadsPerExecution: activeGuard ? undefined : lookup?.logicalReadsPerExecution ?? divide(logical, executions),
  };
}

function rankMetric(operators: BottleneckCandidate[], metric: Metric): MetricRanking {
  const rows: MetricRanking['rows'] = [];
  const holds: MetricRanking['holds'] = {};
  const timeBases = new Set<TimeBasis>();
  for (const candidate of operators) {
    const { value, hold, timeBasis } = candidate.observations![metric];
    if (hold) holds[hold] = (holds[hold] ?? 0) + 1;
    else if (value !== undefined) {
      rows.push({ candidate, value, rank: 0 });
      if (timeBasis) timeBases.add(timeBasis);
    }
  }
  if (timeBases.size > 1) {
    holds['mixed-time-basis'] = rows.length;
    for (const { candidate } of rows) candidate.observations![metric].hold = 'mixed-time-basis';
    return { rows: [], holds };
  }
  rows.sort((a, b) => a.value === b.value ? 0 : a.value > b.value ? -1 : 1);
  let rank = 0;
  rows.forEach((row, index) => {
    if (row.value !== rows[index - 1]?.value) rank = index + 1;
    row.rank = rank;
    if (rank <= reviewLimit && row.value > 0) row.candidate.topMetrics.push(metric);
  });
  return { rows, holds, timeBasis: timeBases.values().next().value };
}

type StatementScope = {
  operators: Map<string, PlanOperator>;
  diagnostics: Map<string, PlanDiagnostic[]>;
  analyses: Map<QueryPlan | undefined, BottleneckAnalysis>;
};
const statementScopes = new WeakMap<PlanStatement, StatementScope>();

function indexStatement(statement: PlanStatement): StatementScope {
  const cached = statementScopes.get(statement);
  if (cached) return cached;
  const operators = new Map(statement.operators.flatMap(op => op.operatorKey ? [[op.operatorKey, op]] : []));
  const diagnostics = new Map<string, PlanDiagnostic[]>();
  const seen = new Set<string>();
  for (const item of statement.diagnostics ?? []) {
    if (item.statementKey !== statement.statementKey || !planRuleIds.includes(item.ruleId) || seen.has(item.diagnosticId)) continue;
    if (item.operatorKey && operators.get(item.operatorKey)?.planKey !== item.planKey) continue;
    const scope = item.operatorKey ?? item.planKey ?? statement.statementKey ?? '';
    let items = diagnostics.get(scope);
    if (!items) diagnostics.set(scope, items = []);
    items.push(item);
    seen.add(item.diagnosticId);
  }
  const indexed = { operators, diagnostics, analyses: new Map() };
  statementScopes.set(statement, indexed);
  return indexed;
}

export function analyzeBottlenecks(statement: PlanStatement, plan?: QueryPlan): BottleneckAnalysis {
  const scope = indexStatement(statement);
  const cached = scope.analyses.get(plan);
  if (cached) return cached;
  const operators = (plan?.operatorKeys ?? []).flatMap(key => {
    const op = scope.operators.get(key);
    return plan && op?.planKey === plan.planKey ? [operatorCandidate(op, plan, scope.diagnostics.get(key) ?? [])] : [];
  });
  const rankings = Object.fromEntries(metrics.map(metric => [metric, rankMetric(operators, metric)])) as BottleneckAnalysis['rankings'];
  const scopeKey = plan?.planKey ?? statement.statementKey ?? '';
  const diagnostics = scope.diagnostics.get(scopeKey) ?? [];
  const scoped: BottleneckCandidate[] = diagnostics.length ? [{ key: scopeKey, diagnostics, group: 'structure', topMetrics: [] }] : [];
  const byOperator = new Map(operators.map(candidate => [candidate.key, candidate]));
  const candidates = [...scoped, ...operators.filter(candidate => candidate.diagnostics.length ||
    candidate.topMetrics.length || (candidate.op!.counterCount > 0 && rawMetrics.some(metric => candidate.observations![metric].hold)))];
  const groups: Record<ReviewGroup, BottleneckCandidate[]> = { warning: [], runtime: [], structure: [], held: [] };
  let warningCount = 0;
  for (const candidate of candidates) {
    const warnings = candidate.diagnostics.filter(item => item.evidenceType === 'xml-warning').length;
    warningCount += warnings;
    if (warnings) candidate.group = 'warning';
    else if (candidate.topMetrics.some(metric => metric !== 'estimate')) candidate.group = 'runtime';
    else if (candidate.diagnostics.length || candidate.topMetrics.includes('estimate')) candidate.group = 'structure';
    groups[candidate.group].push(candidate);
  }
  const result = { statement, plan, operators: operators.length, candidates: Object.values(groups).flat(), byOperator, rankings, warningCount };
  scope.analyses.set(plan, result);
  return result;
}

export function bottleneckScopes(statement: PlanStatement) {
  return [analyzeBottlenecks(statement), ...(statement.queryPlans ?? []).map(plan => analyzeBottlenecks(statement, plan))];
}

export function candidateGuidance(candidate: BottleneckCandidate) {
  const type = candidate.op?.category;
  let steps: string[] = [];
  if (type === 'Key Lookup' || type === 'RID Lookup') {
    steps = ['반복 실행과 조회 컬럼을 확인하고 기존 인덱스의 키·INCLUDE, 선택도와 쓰기·저장 비용을 함께 비교하세요.'];
  } else if (type && accessTypes.has(type)) {
    steps = ['Predicate와 Seek Predicate, 조회 범위, 자료형과 인덱스 구성을 읽은 행 및 반환 행 기록과 함께 확인하세요.'];
  } else if (type === 'Sort') {
    steps = ['입력 행 수, ORDER BY·DISTINCT·집계 요구, 정렬 순서를 지원하는 인덱스와 Spill 기록을 확인하세요.'];
  } else if (type === 'Hash Match') {
    steps = ['조인·집계 유형과 입력 행 수, 비교 가능한 추정 차이, 계획의 메모리 부여 및 Spill 기록을 확인하세요.'];
  } else if (type === 'Nested Loops') {
    steps = ['외부·내부 입력, 실제 반복 횟수, 관련 Lookup과 조회 범위의 선택도를 확인하세요.'];
  }
  return [...new Set([...steps, ...candidate.diagnostics.flatMap(item => item.verificationSteps),
    '변경 전후 동일 조건에서 반복 측정하고 결과 행, NULL·중복·정렬 요구가 유지되는지 확인하세요.'])];
}

export function candidateHoldText(candidate: BottleneckCandidate, metric: Metric) {
  const hold = candidate.observations?.[metric].hold;
  if (metric === 'cardinality' && hold === 'cardinality-basis') {
    const code = candidate.op?.cardinalityHoldReason as keyof typeof cardinalityHoldLabels | undefined;
    if (code && Object.hasOwn(cardinalityHoldLabels, code)) return cardinalityHoldLabels[code];
  }
  return hold ? holdLabels[hold] : undefined;
}

export function metricValue(value: Value) {
  return typeof value === 'bigint' ? value.toString() : String(value);
}
