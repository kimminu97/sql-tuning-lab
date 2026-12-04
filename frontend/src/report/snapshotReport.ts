
import { metricDefinitions, metrics, reviewGroups } from '../bottleneckAnalysis';
import { indexHoldLabels, relationshipKinds, relationshipLabels, type IndexHold } from '../indexAnalysis';
import type { AnalysisSnapshot } from '../project/analysisSnapshot';
import { noData, rewriteReportBlocks, structureReportBlocks, tableBlock, textBlock, type ReportBlock } from './reportSources';
import { integratedSummaryBlocks } from '../integrated/integratedSummary';
import { schemaReportBlocks } from './schemaReport';
import { cardinalityHoldCodes, cardinalityHoldLabels } from '../planDiagnostics';

export function snapshotBlocks(snapshot: AnalysisSnapshot, needsSources: boolean): ReportBlock[] {
  const blocks: ReportBlock[] = [
    textBlock('저장된 프로젝트 기록 · 사용자 파일에서 복원한 참고용 요약'),
    textBlock('기록 시각 (UTC) · ' + snapshot.capturedAt + ' · 작성 앱 ' + snapshot.applicationVersion),
    textBlock(needsSources ? '원본 재연결 필요 · SQL과 실행계획은 새로 분석하세요.'
      : '현재 세션의 분석은 위에 별도로 표시됩니다. 원본의 동일성은 확인되지 않았습니다.'),
  ];
  if (snapshot.integrated) blocks.push(...integratedSummaryBlocks(snapshot.integrated, true));
  if (snapshot.schema) blocks.push(...schemaReportBlocks(snapshot.schema, true));
  if (snapshot.sql) {
    blocks.push(snapshot.sql.diagnostics.length
      ? tableBlock('이전 SQL 진단 건수', ['규칙', '기록 건수'], snapshot.sql.diagnostics.map(row => [row.name, String(row.count)]))
      : textBlock('이전 SQL 진단 · 기록된 항목 없음'));
    if (snapshot.sql.structure) blocks.push(...structureReportBlocks(snapshot.sql.structure, '이전 스냅샷 · '));
    if (snapshot.sql.rewrites) blocks.push(...rewriteReportBlocks(snapshot.sql.rewrites, '이전 스냅샷 · '));
  } else blocks.push(textBlock('이전 SQL 분석 · ' + noData));
  if (snapshot.plan) {
    const plan = snapshot.plan;
    const runtime = { present: '있음', absent: '없음', unknown: '확인 불가' };
    blocks.push(textBlock('이전 실행계획 · 문장 ' + plan.statements + '개 · Missing Index ' + plan.missingIndexCount +
      '건 · 작업자 카운터 ' + runtime[plan.runtime] + ' · QueryPlan 시간 ' + plan.timeRecordCount + '건'));
    if (plan.operators.length) blocks.push(tableBlock('이전 실행계획 연산자', ['유형', '기록 건수'],
      plan.operators.map(row => [row.name, String(row.count)])));
    if (plan.warnings.length) blocks.push(tableBlock('이전 실행계획 경고', ['유형', '기록 건수'],
      plan.warnings.map(row => [row.name, String(row.count)])));
    if (plan.indexReview) {
      const { suggestions, targets, repeated, eligible, relationships, holds } = plan.indexReview;
      blocks.push(textBlock('이전 인덱스 분석 스냅샷 · 원본 제안 ' + suggestions + '개 · 대상 ' + targets +
        '개 · 동일 구성 ' + repeated + '개 · 초안 생성 가능 ' + eligible + '개'));
      blocks.push(tableBlock('이전 인덱스 관계', ['관계', '건수'], relationshipKinds.map(kind =>
        [relationshipLabels[kind], String(relationships[kind])])));
      if (Object.keys(holds).length) blocks.push(tableBlock('이전 인덱스 초안 보류', ['사유', '건수'],
        Object.entries(holds).map(([key, count]) => [indexHoldLabels[key as IndexHold], String(count)])));
    }
    if (plan.bottlenecks) {
      const { candidates, groups, coverage, policy } = plan.bottlenecks;
      blocks.push(textBlock('이전 병목 후보 스냅샷 · ' + candidates + '개 · 정책 버전 ' + policy));
      blocks.push(tableBlock('이전 검토 그룹', ['그룹', '후보'], Object.entries(groups).map(([key, count]) =>
        [reviewGroups[key as keyof typeof reviewGroups], String(count)])));
      blocks.push(tableBlock('이전 지표 비교 범위', ['지표', '비교 가능', '보류'], metrics.map(metric =>
        [metricDefinitions[metric].label, String(coverage[metric].comparable), String(coverage[metric].held)])));
    }
    if (plan.diagnostics) {
      blocks.push(tableBlock('이전 계획 진단 건수', ['규칙', '기록 건수'],
        plan.diagnostics.rules.map(row => [row.name, String(row.count)])));
      if (plan.diagnostics.warnings.length)
        blocks.push(textBlock('이전 진단 XML 경고 유형 · ' + plan.diagnostics.warnings.join(' · ')));
      if (plan.diagnostics.holds.length)
        blocks.push(tableBlock('이전 행 수 비교 보류', ['사유', '연산자 건수'],
          cardinalityHoldCodes.flatMap(code => plan.diagnostics?.holds.filter(row => row.name === code)
            .map(row => [cardinalityHoldLabels[code], String(row.count)]) ?? [])));
    }
  } else blocks.push(textBlock('이전 실행계획 · ' + noData));
  if (snapshot.comparison) {
    const cmp = snapshot.comparison;
    const modes = { automatic: '자동 연결', manual: '사용자 지정', pending: '문장 대응 보류' };
    const reasons = { 'missing-values': '카운터 미기록', 'worker-scope': '작업자 범위 차이',
      'different-operator': '연산 또는 실행 모드 차이', 'execution-basis': '비교 전제 미충족' };
    blocks.push(textBlock('이전 문장 비교 · ' + modes[cmp.mode]));
    if (cmp.mode !== 'pending') {
      blocks.push(textBlock('이전 추정 비용 · 전 ' + (cmp.costs.before ?? '미기록') + ' / 후 ' + (cmp.costs.after ?? '미기록')));
    }
    if (cmp.runtime.state === 'held' && cmp.runtime.reason)
      blocks.push(textBlock('이전 런타임 비교 보류 · ' + reasons[cmp.runtime.reason]));
    else blocks.push(textBlock(cmp.runtime.state === 'recorded' ? '이전 선택 연산자의 카운터 검토 기록 있음' : '이전 선택 연산자 카운터 비교 · 자료 없음'));
    if (cmp.operators.length) blocks.push(tableBlock('이전 연산자 유형별 변화', ['유형', '튜닝 전', '튜닝 후', '차이 · 후−전'],
      cmp.operators.map(row => [row.name, String(row.before), String(row.after), String(row.after - row.before)])));
    if (cmp.diagnostics?.length) blocks.push(tableBlock('이전 전후 계획 진단', ['규칙', '튜닝 전', '튜닝 후'],
      cmp.diagnostics.map(row => [row.name, String(row.before), String(row.after)])));
    if (cmp.matches) blocks.push(textBlock('이전 구조적 대응 후보 ' + cmp.matches.candidates + '건 · 대응 불확실 ' +
      cmp.matches.uncertain + '건 · 전용 ' + cmp.matches.beforeOnly + '건 · 신규 ' + cmp.matches.afterOnly +
      '건 · 사용자 확인 ' + cmp.matches.confirmed + '건'));
  } else blocks.push(textBlock('이전 전후 비교 · ' + noData));
  return blocks;
}
