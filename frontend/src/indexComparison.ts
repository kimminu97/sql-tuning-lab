import type { PlanStatement, QueryPlan } from './api/executionPlanApi';
import { analyzeIndexes, compareIndexReviews, repeatedCompositions } from './indexAnalysis';

const inputs = new WeakMap<PlanStatement, readonly PlanStatement[]>();
export function scopedIndexReview(statement: PlanStatement, plan: QueryPlan) {
  let list = inputs.get(statement);
  if (!list) inputs.set(statement, list = [statement]);
  return analyzeIndexes(list, undefined, plan.planKey);
}
export function indexComparison(before: PlanStatement, beforePlan: QueryPlan, after: PlanStatement, afterPlan: QueryPlan) {
  const left = scopedIndexReview(before, beforePlan);
  const right = scopedIndexReview(after, afterPlan);
  return { left, right, changes: compareIndexReviews(left, right) };
}
export type IndexComparison = ReturnType<typeof indexComparison>;
export const indexComparisonLimitation = '전후 이름·구성은 XML 기록의 유사성입니다. 동일 DB 환경, 전체 인덱스 정의, 제안이 사라진 이유와 변경 효과는 별도 확인이 필요합니다.';
export function indexComparisonCounts({ left, right }: IndexComparison) {
  return [
    ['Missing Index 원본 제안', left.proposals.length, right.proposals.length],
    ['기록으로 확인한 대상 이름 조합', left.targets.size, right.targets.size],
    ['동일 구성 그룹', repeatedCompositions(left), repeatedCompositions(right)],
    ['Lookup 접근', left.accessCounts.lookup, right.accessCounts.lookup],
    ['Scan 접근', left.accessCounts.scan, right.accessCounts.scan],
    ['Seek 접근', left.accessCounts.seek, right.accessCounts.seek],
  ] as const;
}
export function indexComparisonSummary(comparison: IndexComparison) {
  const { introduced, noLongerRecorded, similar, heldBefore, heldAfter } = comparison.changes;
  return `새로 기록된 구성 ${introduced}개 · 이후 미기록 ${noLongerRecorded}개 · 양쪽 기록이 유사한 구성 ${similar}개 · 비교 보류 전 ${heldBefore}개 / 후 ${heldAfter}개`;
}
