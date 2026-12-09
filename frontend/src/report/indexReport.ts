import type { PlanResult } from '../api/executionPlanApi';
import { analyzeIndexes, indexGuide, indexHoldLabels, relationshipKinds, relationshipLabels, repeatedCompositions,
  type IndexHold } from '../indexAnalysis';
import { indexComparisonCounts, indexComparisonLimitation, indexComparisonSummary, type IndexComparison } from '../indexComparison';
import { tableBlock, textBlock, type ReportSource } from './reportSources';

export function reportIndexReview(plan: PlanResult): ReportSource {
  const model = analyzeIndexes(plan.statements, plan.planInformation.build);
  if (!model.proposals.length && !model.access.length) return { facts: [], review: [] };
  return {
    facts: [
      textBlock('인덱스 설계 분석 · 전체 Missing Index 원본 제안 ' + model.proposals.length +
        '개 · XML 그룹 ' + model.groups + '개 · 대상 ' + model.targets.size + '개 · 동일 구성 그룹 ' + repeatedCompositions(model) + '개'),
      textBlock('검토용 SQL 생성 가능 ' + model.eligible + '개 · 보류 ' + (model.proposals.length - model.eligible) +
        '개 · 그룹 Impact ' + (model.impactRange ? model.impactRange.join('–') + '%' : '미기록') + ' · 컴파일 추정'),
      textBlock('접근 근거 · Lookup ' + model.accessCounts.lookup + ' · Scan ' + model.accessCounts.scan + ' · Seek ' + model.accessCounts.seek),
      ...(model.relationshipTotal ? [tableBlock('인덱스 구성 관계', ['관계', '건수'],
        relationshipKinds.map(kind => [relationshipLabels[kind], String(model.relationshipCounts[kind])]))] : []),
      ...(model.unreviewedPairs ? [textBlock('비교 한도로 미검토한 구성 쌍 ' + model.unreviewedPairs + '개')] : []),
      ...(model.possiblePairs ? [textBlock('가능한 구성 쌍 ' + model.possiblePairs + '개 · 검토 ' + model.reviewedPairs +
        '개 · 대상 외 ' + model.ineligiblePairs + '개')] : []),
      ...(Object.keys(model.holds).length ? [tableBlock('인덱스 SQL 생성 보류', ['사유', '건수'],
        Object.entries(model.holds).map(([key, count]) => [indexHoldLabels[key as IndexHold], String(count)]))] : []),
    ],
    review: indexGuide,
  };
}
export function reportIndexComparison(comparison: IndexComparison) {
  if (!comparison.left.proposals.length && !comparison.right.proposals.length &&
    !comparison.left.access.length && !comparison.right.access.length) return [];
  return [
    tableBlock('전후 인덱스 설계 분석 · 선택 QueryPlan', ['기록', '전', '후'],
      indexComparisonCounts(comparison).map(([label, before, after]) => [label, String(before), String(after)])),
    textBlock(indexComparisonSummary(comparison)),
    textBlock(indexComparisonLimitation),
  ];
}
