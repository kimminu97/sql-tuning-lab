import type { PlanDiagnostic, PlanOperator, PlanStatement, QueryPlan } from './api/executionPlanApi';

export const memoryFields = {
  SerialRequiredMemory: '직렬 필수 메모리', SerialDesiredMemory: '직렬 희망 메모리',
  RequiredMemory: '필수 메모리', DesiredMemory: '희망 메모리',
  RequestedMemory: '요청 메모리', GrantedMemory: '부여 메모리', MaxUsedMemory: '최대 사용 메모리',
  GrantWaitTime: '부여 대기', MaxQueryMemory: '쿼리 최대 메모리', LastRequestedMemory: '이전 요청 메모리',
} as const;
const warnings = {
  'excessive-grant': 'Excessive Grant', 'used-more-than-granted': 'Used More Than Granted', 'grant-increase': 'Grant Increase',
} as const;
const feedback = {
  adjusting: '조정 중', stable: '안정 상태', 'percentile-adjusting': '백분위수 기준 조정 중', 'first-execution': '첫 실행',
  'accurate-grant': '정확한 부여 상태', 'feedback-disabled': '이 계획에 비활성 상태 기록', 'unsupported-format': '지원 범위 밖 상태',
} as const;
export const holdLabels = {
  'runtime-unconfirmed': '실행 완료 근거가 충분하지 않음',
  'missing-values': '필요한 카운터가 일부 미기록 또는 유효하지 않음',
  'zero-denominator': '비율 계산에 필요한 요청량 또는 부여량이 0',
  'runtime-absent': '실행 카운터 미기록',
  'worker-scope': '직렬 단일 작업자로 확인할 수 없음',
  'zero-executions': '실행 횟수 0',
  'missing-end-scans': '스캔 종료 횟수 미기록',
  'scan-progress': '기록된 스캔 종료 횟수가 실행 횟수보다 적음',
  'plan-progress': '루트의 실행 완료 근거 부족',
} as const;
const permitted = (key: string | null | undefined, names: Record<string, string>) =>
  key && Object.hasOwn(names, key) ? names[key] : null;
export const memoryWarning = (value: string | null | undefined) => permitted(value, warnings);
export const feedbackLabel = (value: string | null | undefined) => permitted(value, feedback);
export const advancedHold = (value: string | null | undefined) => permitted(value, holdLabels);
export const unsigned = (value: string | null | undefined) => value && /^\d{1,20}$/.test(value) ? value : null;
export const decimalText = (value: string | null | undefined) => value && /^-?\d{1,24}(?:\.\d{1,6})?$/.test(value) ? value : null;

export function scopedPlanDiagnostics(statement: PlanStatement, query?: QueryPlan) {
  return query ? statement.diagnostics?.filter(item => item.planKey === query.planKey) ?? [] : [];
}

export function advancedPlanSummary(items: readonly PlanDiagnostic[]) {
  let grants = 0, memoryWarnings = 0, keyLookups = 0, ridLookups = 0, recordedLookups = 0, stats = 0, statsWarnings = 0;
  let held = 0;
  for (const item of items) {
    if (item.evidenceType === 'memory-grant') grants++;
    if (item.ruleId === 'PLAN004' && item.evidenceType === 'xml-warning') memoryWarnings++;
    if (item.lookup?.kind === 'Key Lookup') keyLookups++;
    if (item.lookup?.kind === 'RID Lookup') ridLookups++;
    if (unsigned(item.lookup?.executions) !== null) recordedLookups++;
    if (item.evidenceType === 'statistics-usage') stats += item.statistics?.records.length ?? 0;
    if (item.ruleId === 'PLAN006' && item.evidenceType === 'xml-warning') statsWarnings++;
    if (item.memoryGrant?.holdReason || item.lookup?.holdReason || (item.evidenceScope && item.evidenceStatus === 'unsupported-format')) held++;
  }
  return { grants, memoryWarnings, keyLookups, ridLookups, recordedLookups, stats, statsWarnings, held };
}

type Row = { label: string; before: string | null; after: string | null; change: string };
type Pair = { before: PlanOperator; after: PlanOperator };

function valueDifference(before: string | null, after: string | null, comparable: boolean, reason: string) {
  if (!comparable) return '비교 보류 · ' + reason;
  if (before === null || after === null) return '비교 보류 · 양쪽 기록 필요';
  const base = BigInt(before);
  const delta = BigInt(after) - base;
  if (base === 0n) return String(delta) + ' · 변화율 보류 (기준값 0)';
  const hundredths = (delta * 10000n) / base;
  const magnitude = hundredths < 0n ? -hundredths : hundredths;
  const percent = (hundredths < 0n ? '-' : '') + String(magnitude / 100n) + '.' + String(magnitude % 100n).padStart(2, '0');
  return String(delta) + ' (' + percent + '%)';
}

export function advancedComparisonRows(before: PlanStatement, after: PlanStatement,
  leftPlan?: QueryPlan, rightPlan?: QueryPlan, selected?: Pair, confirmed: readonly Pair[] = []): Row[] {
  const left = scopedPlanDiagnostics(before, leftPlan);
  const right = scopedPlanDiagnostics(after, rightPlan);
  const a = advancedPlanSummary(left);
  const b = advancedPlanSummary(right);
  const leftAvailable = !!leftPlan && Array.isArray(before.diagnostics);
  const rightAvailable = !!rightPlan && Array.isArray(after.diagnostics);
  const rows: Row[] = [];
  const count = (label: string, previous: number, next: number) =>
    rows.push({ label, before: leftAvailable ? String(previous) : null, after: rightAvailable ? String(next) : null,
      change: leftAvailable && rightAvailable ? String(next - previous) + ' · XML 기록 차이' : '비교 보류 · 한쪽 계획 또는 진단 미기록' });
  if (a.grants || a.memoryWarnings || b.grants || b.memoryWarnings) {
    const leftGrant = left.find(item => item.evidenceType === 'memory-grant')?.memoryGrant;
    const rightGrant = right.find(item => item.evidenceType === 'memory-grant')?.memoryGrant;
    const comparable = before.queryPlans?.length === 1 && after.queryPlans?.length === 1 &&
      leftPlan?.operationType === rightPlan?.operationType && leftPlan?.queryVariantId === rightPlan?.queryVariantId &&
      !!leftGrant?.completedRuntimeEvidence && !!rightGrant?.completedRuntimeEvidence;
    for (const field of ['RequestedMemory', 'GrantedMemory', 'MaxUsedMemory', 'GrantWaitTime'] as const) {
      const previous = unsigned(leftGrant?.recordedMetrics[field]);
      const next = unsigned(rightGrant?.recordedMetrics[field]);
      rows.push({ label: 'PLAN004 · ' + memoryFields[field] + (field === 'GrantWaitTime' ? ' (초)' : ' (KB)'),
        before: previous, after: next, change: valueDifference(previous, next, comparable, '같은 계획 범위와 실행 완료 근거 필요') });
    }
    const warningText = (records: PlanDiagnostic[]) => records.filter(item => item.ruleId === 'PLAN004' && item.evidenceType === 'xml-warning')
      .map(item => memoryWarning(item.memoryGrant?.warningKind) ?? '지원 범위 밖 경고').join(' · ') || '기록 없음';
    rows.push({ label: 'PLAN004 · XML 경고', before: leftAvailable ? warningText(left) : null,
      after: rightAvailable ? warningText(right) : null, change: '기록된 경고 유형' });
    rows.push({ label: 'PLAN004 · Feedback 상태', before: feedbackLabel(leftGrant?.feedbackStatus),
      after: feedbackLabel(rightGrant?.feedbackStatus), change: '기록된 상태' });
  }
  if (a.keyLookups || a.ridLookups || b.keyLookups || b.ridLookups) {
    count('PLAN005 · Key Lookup 개수', a.keyLookups, b.keyLookups);
    count('PLAN005 · RID Lookup 개수', a.ridLookups, b.ridLookups);
    const l = selected?.before.operatorKey && left.find(item => item.operatorKey === selected.before.operatorKey && item.lookup)?.lookup;
    const r = selected?.after.operatorKey && right.find(item => item.operatorKey === selected.after.operatorKey && item.lookup)?.lookup;
    if (l || r) {
      const comparable = !!l && !!r && l.kind === r.kind && unsigned(l.executions) !== null && unsigned(r.executions) !== null &&
        confirmed.some(pair => pair.before === selected?.before && pair.after === selected?.after);
      for (const [field, label] of [['executions', '실제 실행 횟수'], ['rows', '반환 행'], ['logicalReads', '논리적 읽기 (페이지)']] as const) {
        const previous = unsigned(l ? l[field] : null);
        const next = unsigned(r ? r[field] : null);
        rows.push({ label: 'PLAN005 · ' + label, before: previous, after: next,
          change: valueDifference(previous, next, comparable, '같은 Lookup 유형의 사용자 확인 대응과 단일 작업자 기록 필요') });
      }
    }
  }
  if (a.stats || a.statsWarnings || b.stats || b.statsWarnings) {
    count('PLAN006 · 통계 XML 경고 개수', a.statsWarnings, b.statsWarnings);
    rows.push({ label: 'PLAN006 · 사용 통계 기록 개수',
      before: left.some(item => item.evidenceType === 'statistics-usage') ? String(a.stats) : null,
      after: right.some(item => item.evidenceType === 'statistics-usage') ? String(b.stats) : null,
      change: '개별 통계 대응 보류 · 객체와 환경 확인 필요' });
  }
  return rows;
}
