
import type { IntegratedSummary } from '../integrated/integratedSummary';
import type { PlanResult } from '../api/executionPlanApi';
import { analyzeIndexes, repeatedCompositions, type IndexHold, type RelationshipKind } from '../indexAnalysis';
import { bottleneckPolicyVersion, bottleneckScopes, metrics, reviewGroups, type Metric, type ReviewGroup } from '../bottleneckAnalysis';
import { summarizeStructure, type StructureSummary } from '../procedureStructure';
import { summarizeRewrites, type RewriteSummary } from '../rewriteCandidates';
import type { SchemaSummary } from '../schema/schemaSummary';
import type { AnalysisResult } from '../types/analysis';
import { structuralTypes } from '../components/planComparisonMetrics';
import { recordedPlanRules, summarizePlanDiagnostics } from '../planDiagnostics';

export const ruleIds = ['SQL001', 'SQL002', 'SQL003', 'SQL004', 'SQL005', 'SQL006', 'SQL007', 'SQL008',
  'SQL009', 'SQL010', 'SQL011'] as const;
export const physicalTypes = [
  ...structuralTypes, 'Table Spool', 'Index Spool', 'Row Count Spool', 'Parallelism', 'Compute Scalar',
  'Filter', 'Stream Aggregate', 'Top', 'Constant Scan', 'Concatenation', 'Segment', 'Sequence Project', 'RID Lookup',
] as const;
export const warningKinds = [
  'NoJoinPredicate', 'SpatialGuess', 'UnmatchedIndexes', 'FullUpdateForOnlineIndexBuild', 'SpillToTempDb',
  'ColumnsWithNoStatistics', 'ColumnsWithStaleStatistics', 'PlanAffectingConvert', 'MemoryGrantWarning', 'Wait', 'SortSpillDetails',
  'HashSpillDetails', 'ExchangeSpillDetails', 'SpillOccurred', 'TempDbSpill',
] as const;
export const operatorLabels = [...physicalTypes, '기타', '미기록'];
export const warningLabels = [...warningKinds, '기타', '미기록'];
export const runtimeStates = ['present', 'absent', 'unknown'] as const;
export const comparisonModes = ['automatic', 'manual', 'pending'] as const;
export const counterStates = ['recorded', 'held', 'not-selected'] as const;
export const holdReasons = ['missing-values', 'worker-scope', 'different-operator', 'execution-basis'] as const;

export type NamedCount = { name: string; count: number };
export type ComparedCount = { name: string; before: number; after: number };
export type MatchCounts = { candidates: number; uncertain: number; beforeOnly: number; afterOnly: number; confirmed: number };
export type ComparisonSnapshot = {
  mode: typeof comparisonModes[number];
  operators: ComparedCount[];
  costs: { before: number | null; after: number | null };
  matches: MatchCounts | null;
  runtime: { state: typeof counterStates[number]; reason: typeof holdReasons[number] | null };
  diagnostics?: ComparedCount[];
};
export type AnalysisSnapshot = {
  capturedAt: string;
  applicationVersion: string;
  sql: { diagnostics: NamedCount[]; structure?: StructureSummary; rewrites?: RewriteSummary } | null;
  plan: {
    statements: number; operators: NamedCount[]; warnings: NamedCount[]; missingIndexCount: number;
    runtime: typeof runtimeStates[number]; timeRecordCount: number;
    diagnostics?: { rules: NamedCount[]; warnings: string[]; holds: NamedCount[] };
    bottlenecks?: BottleneckSnapshot;
    indexReview?: IndexSnapshot;
  } | null;
  comparison: ComparisonSnapshot | null;
  schema?: SchemaSummary;
  integrated?: IntegratedSummary;
};

type IndexSnapshot = { policy: 1; suggestions: number; targets: number; repeated: number; eligible: number;
  relationships: Record<RelationshipKind, number>; holds: Partial<Record<IndexHold, number>> };

export function withIndexSnapshot(snapshot: AnalysisSnapshot, plan: PlanResult): AnalysisSnapshot {
  if (!snapshot.plan?.missingIndexCount) return snapshot;
  const model = analyzeIndexes(plan.statements, plan.planInformation.build);
  return { ...snapshot, plan: { ...snapshot.plan, indexReview: { policy: 1, suggestions: model.proposals.length,
    targets: model.targets.size, repeated: repeatedCompositions(model), eligible: model.eligible,
    relationships: model.relationshipCounts, holds: model.holds } } };
}

type BottleneckSnapshot = {
  policy: typeof bottleneckPolicyVersion;
  candidates: number;
  groups: Record<ReviewGroup, number>;
  coverage: Record<Metric, { comparable: number; held: number }>;
};
export const bottleneckGroups = Object.keys(reviewGroups) as ReviewGroup[];

export function withBottleneckSnapshot(snapshot: AnalysisSnapshot, plan: PlanResult): AnalysisSnapshot {
  if (!snapshot.plan || !plan.statements.some(statement => statement.queryPlans?.length)) return snapshot;
  const groups = { warning: 0, runtime: 0, structure: 0, held: 0 };
  const coverage = Object.fromEntries(metrics.map(metric => [metric, { comparable: 0, held: 0 }])) as BottleneckSnapshot['coverage'];
  let candidates = 0;
  for (const statement of plan.statements) {
    for (const analysis of bottleneckScopes(statement)) {
      candidates += analysis.candidates.length;
      for (const candidate of analysis.candidates) groups[candidate.group]++;
      for (const metric of metrics) {
        const comparable = analysis.rankings[metric].rows.length;
        coverage[metric].comparable += comparable;
        coverage[metric].held += analysis.operators - comparable;
      }
    }
  }
  return { ...snapshot, plan: { ...snapshot.plan, bottlenecks: { policy: bottleneckPolicyVersion, candidates, groups, coverage } } };
}

export function countNames(names: string[]) {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
}

export function snapshotLabel(value: string | null, labels: readonly string[]) {
  return value === null ? '미기록' : labels.includes(value) ? value : '기타';
}

export function captureSnapshot(analysis: AnalysisResult | null, plan: PlanResult | null,
  comparison: ComparisonSnapshot | null, applicationVersion: string, capturedAt: string, rewriteSummary?: RewriteSummary,
  schema?: SchemaSummary, integrated?: IntegratedSummary): AnalysisSnapshot | null {
  const rewrites = rewriteSummary ?? (analysis?.rewrites
    ? summarizeRewrites(analysis.findings.length, analysis.rewrites, undefined, analysis.structure?.reviews.length) : undefined);
  const sql = analysis?.parseSucceeded ? { diagnostics: ruleIds.flatMap(name => {
    const count = analysis.findings.filter(finding => finding.ruleId === name).length;
    return count ? [{ name, count }] : [];
  }), ...(analysis.structure ? { structure: summarizeStructure(analysis.structure) } : {}),
    ...(rewrites ? { rewrites } : {}) } : null;
  if (!sql && !plan && !comparison && !schema && !integrated) return null;
  const statements = plan?.statements ?? [];
  const diagnostics = summarizePlanDiagnostics(statements);
  const named = (items: string[]) => [...countNames(items)].map(([name, count]) => ({ name, count }));
  return {
    capturedAt, applicationVersion, sql, comparison, ...(schema ? { schema } : {}), ...(integrated ? { integrated } : {}),
    plan: plan ? {
      statements: statements.length,
      operators: named(statements.flatMap(s => s.operators.map(op => snapshotLabel(op.physicalOp, physicalTypes)))),
      warnings: named(statements.flatMap(s => s.warnings.map(warning => snapshotLabel(warning.kind, warningKinds)))),
      missingIndexCount: statements.reduce((total, s) => total + s.missingIndexes.length, 0),
      runtime: runtimeStates.includes(plan.planInformation.runtimeStatus) ? plan.planInformation.runtimeStatus : 'unknown',
      timeRecordCount: statements.flatMap(s => s.queryPlans ?? [])
        .filter(query => query.timeStats?.cpuTimeMs != null || query.timeStats?.elapsedTimeMs != null).length,
      ...(diagnostics.available ? { diagnostics: {
        rules: recordedPlanRules(diagnostics.count).map(name => ({ name, count: diagnostics.count[name] })),
        warnings: diagnostics.warnings,
        holds: diagnostics.holds.map(([name, count]) => ({ name, count })),
      } } : {}),
    } : null,
  };
}

export function compareCounts(before: string[], after: string[]): ComparedCount[] {
  const left = countNames(before);
  const right = countNames(after);
  return [...new Set([...left.keys(), ...right.keys()])]
    .map(name => ({ name, before: left.get(name) ?? 0, after: right.get(name) ?? 0 }));
}

export function snapshotRuntime(basis: string | null | undefined): ComparisonSnapshot['runtime'] {
  if (basis === undefined) return { state: 'not-selected', reason: null };
  if (basis === null) return { state: 'recorded', reason: null };
  if (basis.includes('미기록') || basis.includes('런타임 정보 없음')) return { state: 'held', reason: 'missing-values' };
  if (basis === '물리·논리 연산 유형 또는 실행 모드가 다름') return { state: 'held', reason: 'different-operator' };
  if (basis.includes('작업자') || basis.includes('병렬')) return { state: 'held', reason: 'worker-scope' };
  return { state: 'held', reason: 'execution-basis' };
}
