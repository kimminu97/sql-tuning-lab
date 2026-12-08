import type { PlanDiagnostic, PlanDiagnosticRule, PlanStatement } from './api/executionPlanApi';

export const legacyPlanRuleIds = ['PLAN001', 'PLAN002', 'PLAN003'] as const;
export const advancedPlanRuleIds = ['PLAN004', 'PLAN005', 'PLAN006'] as const;
export const planRuleIds = [...legacyPlanRuleIds, ...advancedPlanRuleIds] as const;
export const planRuleNames = {
  PLAN001: '암시적 형변환 검토', PLAN002: 'Spill 경고 검토', PLAN003: '추정·실제 행 수 차이 검토',
  PLAN004: '메모리 부여 검토', PLAN005: 'Lookup 접근 검토', PLAN006: '통계 사용 및 경고 검토',
};
export const statWarningKinds = ['ColumnsWithNoStatistics', 'ColumnsWithStaleStatistics'] as const;
export const zeroPlanDiagnosticCounts = (): Record<PlanDiagnosticRule, number> =>
  ({ PLAN001: 0, PLAN002: 0, PLAN003: 0, PLAN004: 0, PLAN005: 0, PLAN006: 0 });
export function recordedPlanRules(before: Record<PlanDiagnosticRule, number>, after = before) {
  return planRuleIds.filter(rule => legacyPlanRuleIds.some(item => item === rule) || before[rule] > 0 || after[rule] > 0);
}

export const cardinalityHoldLabels = {
  'missing-values': '실제 행 또는 실행 횟수 미기록',
  'missing-end-scans': '스캔 종료 횟수 미기록',
  exchange: '병렬 교환 연산자',
  'worker-scope': '직렬 단일 작업자로 확인할 수 없음',
  'zero-executions': '실행 횟수 0',
  'nested-context': 'Nested Loops 내부 입력 또는 스칼라 하위 쿼리',
  rebind: '재바인드 또는 되감기가 있는 실행',
  'repeated-executions': '반복 실행의 비교 기준 불명확',
  'scan-progress': '기록된 스캔 종료 횟수가 실행 횟수보다 적음',
  'plan-progress': '루트의 실행 완료 근거 부족',
  'invalid-estimate': '양수 예상 행 수 미기록',
  'row-goal': '행 목표 적용 추정 기준 차이',
  'execution-mode': '추정·실제 실행 모드 비교 기준 불명확',
  'ratio-range': '비교 비율 계산 범위 초과',
} as const;
export const cardinalityHoldCodes = Object.keys(cardinalityHoldLabels) as (keyof typeof cardinalityHoldLabels)[];

export const spillFields = {
  SpillToTempDb: ['SpillLevel', 'SpilledThreadCount'],
  SortSpillDetails: ['GrantedMemoryKb', 'UsedMemoryKb', 'WritesToTempDb', 'ReadsFromTempDb'],
  HashSpillDetails: ['GrantedMemoryKb', 'UsedMemoryKb', 'WritesToTempDb', 'ReadsFromTempDb'],
  ExchangeSpillDetails: ['WritesToTempDb'],
  SpillOccurred: [],
} as const;
export const spillKinds = Object.keys(spillFields) as (keyof typeof spillFields)[];
const possibleIssues = ['Seek Plan', 'Cardinality Estimate'] as const;

export function planEvidenceLabel(diagnostic: PlanDiagnostic) {
  if (diagnostic.ruleId === 'PLAN004') return diagnostic.evidenceType === 'xml-warning' ? 'MemoryGrantWarning XML 경고' : 'MemoryGrantInfo 기록';
  if (diagnostic.ruleId === 'PLAN005') return 'Lookup RelOp 기록';
  if (diagnostic.ruleId === 'PLAN006') return diagnostic.evidenceType === 'xml-warning' ? '통계 XML 경고' : 'OptimizerStatsUsage 기록';
  if (diagnostic.evidenceType === 'runtime-cardinality') return '비교 가능한 런타임 통계';
  if (diagnostic.evidenceType === 'scalar-expression') return '암시적 변환 표현식 기록';
  if (diagnostic.ruleId === 'PLAN001') return 'PlanAffectingConvert · ' +
    (diagnostic.convertIssue && possibleIssues.includes(diagnostic.convertIssue) ? diagnostic.convertIssue : '지원 범위 밖 ConvertIssue');
  return 'Spill XML 경고';
}

export function summarizePlanDiagnostics(statements: PlanStatement[]) {
  const count = zeroPlanDiagnosticCounts();
  const holds = new Map<(typeof cardinalityHoldCodes)[number], number>();
  const evidence = new Set<string>();
  const warnings = new Set<(typeof spillKinds)[number] | typeof statWarningKinds[number] | 'PlanAffectingConvert' | 'MemoryGrantWarning'>();
  let available = false;
  let runtime = false;
  let operators = 0;
  let warningCount = 0;
  let holdCount = 0;
  for (const statement of statements) {
    available ||= statement.diagnostics !== undefined;
    runtime ||= statement.operators.some(op => op.counterCount > 0);
    operators += statement.operators.length;
    for (const diagnostic of statement.diagnostics ?? []) {
      if (!planRuleIds.includes(diagnostic.ruleId)) continue;
      count[diagnostic.ruleId]++;
      if (diagnostic.evidenceType === 'xml-warning') warningCount++;
      if (diagnostic.evidenceStatus === 'unsupported-format' || diagnostic.memoryGrant?.holdReason || diagnostic.lookup?.holdReason) holdCount++;
      evidence.add(planEvidenceLabel(diagnostic));
      if (diagnostic.ruleId === 'PLAN001' && diagnostic.evidenceType === 'xml-warning') warnings.add('PlanAffectingConvert');
      if (diagnostic.ruleId === 'PLAN004' && diagnostic.evidenceType === 'xml-warning') warnings.add('MemoryGrantWarning');
      if (diagnostic.statistics?.warningKind && statWarningKinds.includes(diagnostic.statistics.warningKind))
        warnings.add(diagnostic.statistics.warningKind);
      if (diagnostic.spillRecords) {
        for (const kind of spillKinds)
          if (diagnostic.spillRecords.some(record => record.kind === kind)) warnings.add(kind);
      }
    }
    for (const reason of cardinalityHoldCodes) {
      const amount = statement.cardinalityHoldCounts?.[reason];
      if (amount !== undefined && Number.isSafeInteger(amount) && amount > 0)
        holds.set(reason, (holds.get(reason) ?? 0) + amount);
    }
  }
  const held = [...holds.values()].reduce((sum, amount) => sum + amount, 0);
  return { available, count, evidence: [...evidence], warnings: [...warnings], holds: [...holds], held, runtime,
    warningCount, infoCount: Object.values(count).reduce((sum, amount) => sum + amount, 0) - warningCount - count.PLAN003,
    reviewCount: count.PLAN003, holdCount,
    comparable: Math.max(0, operators - held) };
}

export function comparePlanDiagnostics(before: PlanStatement, after: PlanStatement) {
  const left = summarizePlanDiagnostics([before]);
  const right = summarizePlanDiagnostics([after]);
  const rules = recordedPlanRules(left.count, right.count).map(rule => {
    const a = left.count[rule];
    const b = right.count[rule];
    const change = !left.available || !right.available ? '비교 보류 · 진단 정보 미제공'
      : rule === 'PLAN003' && (!left.comparable || !right.comparable) ? '비교 보류 · 비교 가능한 행 수 통계 없음'
      : !a && b ? '후 계획에서 새로 기록됨'
      : a && !b ? '후 계획에 기록 없음'
      : a === b ? '기록 건수 동일' : '기록 건수 변화';
    return { rule, before: left.available ? a : null, after: right.available ? b : null, change };
  });
  return { left, right, rules };
}
