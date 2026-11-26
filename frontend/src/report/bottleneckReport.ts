import type { PlanStatement } from '../api/executionPlanApi';
import { bottleneckLimitation, bottleneckScopes, candidateGuidance, holdLabels, metricDefinitions, metrics, metricValue,
  reviewGroups, reviewLimit, timeBasisLabels, type BottleneckAnalysis, type BottleneckCandidate, type Hold } from '../bottleneckAnalysis';
import type { BottleneckComparison } from '../bottleneckComparison';
import { operatorLabels } from '../project/analysisSnapshot';
import { tableBlock, textBlock, type ReportBlock } from './reportSources';

const maxDetailedScopes = 5;
const operatorNames = new Set(operatorLabels);

function candidateName(candidate: BottleneckCandidate) {
  const op = candidate.op;
  if (!op) return '범위 전체';
  const type = operatorNames.has(op.category) && op.category !== '기타' ? op.category : op.physicalOp;
  return (type && operatorNames.has(type) ? type : '기타') + ' · NodeId ' + (op.nodeId ?? '미기록');
}

function position(analysis: BottleneckAnalysis) {
  return '배치 ' + analysis.statement.batch + ' · 문장 ' + analysis.statement.id +
    (analysis.plan ? ' · 계획 ' + analysis.plan.planIndex : ' · 문장 범위');
}

function summary(analyses: BottleneckAnalysis[]) {
  return tableBlock('병목 후보 전체 집계', ['범위', 'RelOp', '후보', '명시적 PLAN 경고', ...Object.values(reviewGroups)],
    analyses.map(item => {
      const byGroup = { warning: 0, runtime: 0, structure: 0, held: 0 };
      for (const candidate of item.candidates) byGroup[candidate.group]++;
      return [position(item), String(item.operators), String(item.candidates.length), String(item.warningCount),
        ...Object.values(byGroup).map(String)];
    }));
}

function scopeBlocks(item: BottleneckAnalysis): ReportBlock[] {
  const blocks: ReportBlock[] = [];
  if (item.plan && item.operators) {
    blocks.push(tableBlock('지표별 검토 순위 · ' + position(item), ['지표', '출처 · 단위', '비교 가능 / 보류',
      '상위 ' + reviewLimit + '개', '보류 사유'], metrics.map(metric => {
      const ranking = item.rankings[metric];
      const definition = metricDefinitions[metric];
      return [definition.label, definition.source + ' · ' + definition.unit +
        (ranking.timeBasis ? ' · ' + timeBasisLabels[ranking.timeBasis] : ''),
        ranking.rows.length + ' / ' + (item.operators - ranking.rows.length),
        ranking.rows.slice(0, reviewLimit).map(row => row.rank + '위 ' + candidateName(row.candidate) +
          ' ' + metricValue(row.value)).join(' · ') || '미기록',
        Object.entries(ranking.holds).map(([hold, count]) => holdLabels[hold as Hold] + ' ' + count + '개').join(' · ') || '없음'];
    })));
  }
  if (item.candidates.length) blocks.push(tableBlock('주요 검토 후보 · ' + position(item),
    ['후보', '검토 그룹', '관련 PLAN', '상위 지표', '추가 검증'], item.candidates.slice(0, reviewLimit).map(candidate => [
      candidateName(candidate), reviewGroups[candidate.group],
      [...new Set(candidate.diagnostics.map(diagnostic => diagnostic.ruleId))].join(' · ') || '없음',
      candidate.topMetrics.map(metric => metricDefinitions[metric].label).join(' · ') || '해당 없음',
      candidateGuidance(candidate).join(' '),
    ])));
  return blocks;
}

export function bottleneckBlocks(statements: PlanStatement[]): ReportBlock[] {
  const analyses = statements.flatMap(bottleneckScopes).filter(item => item.operators || item.candidates.length);
  if (analyses.length === 0) return [];
  return [
    textBlock(bottleneckLimitation),
    textBlock('총 검토 후보 ' + analyses.reduce((sum, item) => sum + item.candidates.length, 0) +
      '개 · 범위별 전체 건수와 별도로 처음 ' + maxDetailedScopes + '개 범위에서 후보와 지표별 상위 ' +
      reviewLimit + '개를 표시합니다.'),
    summary(analyses),
    tableBlock('전체 범위 지표별 비교 건수', ['지표', '비교 가능', '보류'], metrics.map(metric => {
      const comparable = analyses.reduce((total, item) => total + item.rankings[metric].rows.length, 0);
      const held = analyses.reduce((total, item) => total + item.operators - item.rankings[metric].rows.length, 0);
      return [metricDefinitions[metric].label, String(comparable), String(held)];
    })),
    ...analyses.slice(0, maxDetailedScopes).flatMap(scopeBlocks),
  ];
}

export function bottleneckComparisonBlocks(comparison: BottleneckComparison): ReportBlock[] {
  const { left, right, pair, rows, introduced, noLongerRecorded } = comparison;
  if (!left.plan || !right.plan) return [];
  return [
    textBlock('전후 병목 후보 검토 · 전 ' + left.candidates.length + '개 / 후 ' + right.candidates.length +
      '개 · 명시적 PLAN 경고 전 ' + left.warningCount + '개 / 후 ' + right.warningCount + '개'),
    ...scopeBlocks(left),
    ...scopeBlocks(right),
    ...(pair ? [
      textBlock('새로 기록된 근거 ' + (introduced.join(' · ') || '없음') + ' · 이후 미기록된 근거 ' +
        (noLongerRecorded.join(' · ') || '없음') + ' · 해결 여부는 추가 검증이 필요합니다.'),
      tableBlock('사용자 확인 대응 연산자의 병목 검토 지표', ['지표', '전 기록 · 순위', '후 기록 · 순위', '수치 변화 · 후−전'],
        rows.map(row => [metricDefinitions[row.metric].label + ' (' + metricDefinitions[row.metric].unit + ')',
          (row.before ?? '미기록') + ' · ' + (row.rankBefore == null ? '순위 보류' : row.rankBefore + '위'),
          (row.after ?? '미기록') + ' · ' + (row.rankAfter == null ? '순위 보류' : row.rankAfter + '위'),
          row.delta ?? '보류 · ' + (row.hold ?? '필요한 값 미기록')])),
    ] : [textBlock('전후 병목 지표 변화 비교 보류 · 선택한 연산자의 사용자 확인 대응 필요')]),
  ];
}
