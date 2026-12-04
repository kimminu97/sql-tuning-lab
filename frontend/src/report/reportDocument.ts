
import type { PlanResult } from '../api/executionPlanApi';
import type { AnalysisResult } from '../types/analysis';
import { conditionKeys, conditionLabels, evaluateMeasurements, metricLabels, observation, rateLabel, statuses, type Measurements } from './measurements';
import { noData, reportFromPlan, reportFromSql, tableBlock, textBlock, type ComparisonReport, type ReportBlock } from './reportSources';
import { snapshotBlocks } from './snapshotReport';
import type { RewriteSummary } from '../rewriteCandidates';
import type { AnalysisSnapshot } from '../project/analysisSnapshot';
import { schemaReportBlocks } from './schemaReport';
import type { SchemaSummary } from '../schema/schemaSummary';
import { ssmsReportBlocks } from './ssmsReport';
import type { SsmsSummary } from '../statistics/ssmsMeasurements';

export type ReportSection = { title: string; blocks: ReportBlock[] };
export type ReportDocument = { title: string; authoredAt: string; sections: ReportSection[] };
export type DraftIdentity = { title: string; purpose: string; authoredAt: string; memo?: string };
export type MeasurementLink = 'unlinked' | 'linked' | 'stale' | 'reconnect';
export type ReportSsms = { summary: SsmsSummary; association: MeasurementLink; restored: boolean };
export type ReportSources = {
  analysis: AnalysisResult | null;
  plan: PlanResult | null;
  comparison: ComparisonReport | null;
  sqlPlanLinks?: Parameters<typeof reportFromSql>[1];
  rewriteSummary?: RewriteSummary;
  schemaSummary?: SchemaSummary;
  integrated?: ReportBlock[];
  archive?: { snapshot: AnalysisSnapshot | null; needsSources: boolean };
};

export const linkLabels: Record<MeasurementLink, string> = {
  unlinked: '독립 기록 · 실측값과 현재 분석 자료의 연결을 확인하세요.',
  linked: '연결 확인 · 사용자가 현재 분석 자료와 이 측정 기록의 관계를 확인했습니다.',
  stale: '연결 재확인 필요 · 분석 자료 변경 전의 실측값을 별도 기록으로 보존했습니다.',
  reconnect: '원본 재연결 필요 · 복원한 실측값은 별도 기록입니다. 재분석한 자료와의 연결을 직접 확인하세요.',
};

const blank = (value: string) => value.trim() || '미입력';
export function measurementLink(scope: object, linked: object | null): MeasurementLink {
  return linked === null ? 'unlinked' : scope === linked ? 'linked' : 'stale';
}

export function buildReport(draft: DraftIdentity, sources: ReportSources, measurements: Measurements,
  observed: ReturnType<typeof evaluateMeasurements>, association: MeasurementLink, ssms?: ReportSsms,
  correlation?: ReportBlock[]): ReportDocument {
  const sql = reportFromSql(sources.analysis, sources.sqlPlanLinks, sources.rewriteSummary);
  const plan = reportFromPlan(sources.plan);
  const included = [sources.analysis ? 'SQL 정적 분석' : '', sources.plan ? '실행계획 파일' : '',
    sources.comparison ? '전후 실행계획 비교' : '', sources.schemaSummary ? '오프라인 스키마' : ''].filter(Boolean);
  const review = [...plan.review, ...(sources.comparison?.review ?? [])];
  const anyDifferent = conditionKeys.some(key => measurements.conditions[key] === 'different');
  const anyUnconfirmed = conditionKeys.some(key => measurements.conditions[key] === 'unconfirmed');
  const missingContext = [measurements.measuredAt, measurements.method, measurements.context].some(value => !value.trim());
  const comparisonLimits = [
    '값은 사용자가 외부에서 직접 기록한 관측값입니다. 실행 조건과 튜닝의 효과는 별도로 검증하세요.',
    ...(observed.hasValues && anyDifferent ? ['직접 비교 주의 · 사용자가 서로 다르다고 표시한 측정 조건이 있습니다.'] : []),
    ...(observed.hasValues && anyUnconfirmed ? ['검증 정보 부족 · 확인되지 않은 측정 조건이 있습니다.'] : []),
    ...(observed.hasValues && missingContext ? ['검증 정보 부족 · 측정 시점, 방법 또는 조건 설명이 미입력입니다.'] : []),
  ];
  const valueLabel = (item: { value: number | null; error?: string }) => item.error ? '입력 오류' : observation(item.value);
  const recorded = observed.rows.map(row => [metricLabels[row.key] + ' (' + row.unit + ')',
    valueLabel(row.before), valueLabel(row.after), row.delta === null ? '—' : observation(row.delta), rateLabel(row)]);
  return {
    title: draft.title.trim() || 'SQL 튜닝 분석 보고서', authoredAt: draft.authoredAt,
    sections: [
      { title: '분석 범위', blocks: [
        textBlock(included.length ? '현재 세션에서 분석됨 · ' + included.join(' · ') : noData),
        textBlock('분석 목적 및 메모\n' + blank(draft.purpose)),
        ...(draft.memo?.trim() ? [textBlock('별도 메모\n' + draft.memo)] : []),
      ] },
      { title: '도구가 확인한 사실 · SQL 정적 분석', blocks: sql.facts },
      { title: '도구가 확인한 사실 · 실행계획 파일', blocks: plan.facts },
      { title: '도구가 확인한 사실 · 실행계획 전후 비교', blocks: sources.comparison?.facts ?? [textBlock(noData)] },
      ...(sources.schemaSummary ? [{ title: '오프라인 스키마 분석 요약', blocks: schemaReportBlocks(sources.schemaSummary) }] : []),
      ...(sources.integrated ? [{ title: '종합 튜닝 분석', blocks: sources.integrated }] : []),
      { title: '도구가 권장하는 검토', blocks: [
        ...(sql.guidance ? [sql.guidance] : []),
        ...(review.length ? [{ kind: 'list' as const, items: review }] : []),
        ...(!sql.guidance && !review.length ? [textBlock(noData)] : []),
      ] },
      ...(sources.archive ? [{
        title: '이전 분석 스냅샷 · 프로젝트에서 복원됨',
        blocks: sources.archive.snapshot ? snapshotBlocks(sources.archive.snapshot, sources.archive.needsSources) :
          [textBlock(noData), ...(sources.archive.needsSources ? [textBlock('원본 재연결 필요 · 현재 세션에서 새로 분석하세요.')] : [])],
      }] : []),
      ...(ssms ? [{
        title: ssms.restored && ssms.association !== 'linked' ? '이전 SSMS 측정 기록 · 프로젝트에서 복원됨' : '대표 측정값 · SSMS 반복 측정',
        blocks: ssmsReportBlocks(ssms.summary, linkLabels[ssms.association]),
      }] : []),
      ...(correlation ? [{ title: '실행계획과 SSMS 통합 분석', blocks: correlation }] : []),
      { title: '사용자가 입력한 실측 성능', blocks: [
        textBlock(observed.hasValues ? linkLabels[association] : noData),
        ...(ssms && observed.hasValues ? [textBlock('출처 · 사용자 직접 입력 기록을 별도로 보존했습니다.')] : []),
        tableBlock('관측된 측정값 차이', ['지표', '튜닝 전', '튜닝 후', '차이 · 후−전', '변화 방향과 비율'], recorded),
        textBlock('감소율은 (전−후) ÷ 전 × 100입니다. 읽기의 단위는 8 KiB 페이지입니다.'),
        tableBlock('측정 기록', ['항목', '사용자 입력'], [
          ['실행시간 입력 단위', measurements.elapsedUnit], ['CPU 시간 입력 단위', measurements.cpuUnit],
          ['측정 시점 (입력한 지역 시각)', blank(measurements.measuredAt)], ['측정 방법', blank(measurements.method)],
          ['측정 조건 설명', blank(measurements.context)], ['반복 실행 횟수', valueLabel(observed.repetitions)],
          ['집계 방식', blank(measurements.aggregation)], ['SQL Server 버전', blank(measurements.serverVersion)],
          ['데이터 규모 또는 조건', blank(measurements.dataScope)], ['적용한 튜닝 작업', blank(measurements.changes)],
        ]),
        tableBlock('측정 조건 · 사용자 확인', ['항목', '자기 보고 상태'],
          conditionKeys.map(key => [conditionLabels[key], statuses[measurements.conditions[key]]])),
        { kind: 'list', items: comparisonLimits },
      ] },
    ],
  };
}
