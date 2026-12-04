import { describe, expect, it } from 'vitest';
import type { MissingIndex, PlanDiagnostic, PlanOperator, PlanResult, PlanStatement, QueryPlan } from '../api/executionPlanApi';
import { rewriteKey, type RewriteOption } from '../rewriteCandidates';
import type { SchemaAssessment, SchemaIndexAssessment } from '../schema/schemaModels';
import type { AnalysisResult, Finding, SqlStatementSpan } from '../types/analysis';
import { integrateTuning, type IntegratedInput } from './integratedAnalysis';
import { coverage, integratedReportBlocks, outcomeBlocks, progressBasis, progressFor, summarizeIntegrated } from './integratedSummary';
import { captureSnapshot } from '../project/analysisSnapshot';
import { makeProject, validateProject } from '../project/localProject';
import { buildReport } from '../report/reportDocument';
import { toHtml, toMarkdown } from '../report/reportExport';
import { conditionKeys, emptyMeasurements, evaluateMeasurements } from '../report/measurements';
import { correlate, type StatisticsEvidence } from '../statistics/planStatistics';
import { summarizeWithLob } from '../statistics/ssmsMeasurements';
import { parseStatistics } from '../statistics/ssmsParser';
import golden from './fixtures/integrated-tuning-analysis.json';

const statement = 'b1/s1';
const sqlStatement = 'sql-b1/s1';
const planKey = statement + '/p1';
const findRange = { startLine: 1, startColumn: 10, endLine: 1, endColumn: 32 };
const marker = 'INTEGRATED_PRIVATE_OBJECT';
const day: RewriteOption = {
  findingIndex: 0, state: 'eligible', pattern: 'year-range', range: { ...findRange, sourceStart: 9, sourceLength: 22 },
};
const int: RewriteOption = { ...day, pattern: 'isnull-int' };
const rule = (ruleId: string): Finding => ({
  ...findRange, ruleId, statementKey: sqlStatement, severity: 'warning', title: marker, message: marker, suggestion: marker,
  requiresExecutionPlan: true, verification: marker,
});
function sqlAnalysis(ruleId: string, options: RewriteOption[]): AnalysisResult {
  const span: SqlStatementSpan = { ...findRange, statementKey: sqlStatement, batchIndex: 1, statementIndex: 1, kind: 'SELECT',
    isNested: false, startOffset: 0, endOffset: 100 };
  return { parseSucceeded: true, disclaimer: '', parseErrors: [], findings: [rule(ruleId)], statements: [span], rewrites: options };
}
function planFixture(data: { lookups?: number; conversion?: boolean; database?: string } = {}): PlanResult {
  const plans: QueryPlan[] = [];
  const operators: PlanOperator[] = [];
  const diagnoses: PlanDiagnostic[] = [];
  const missing: MissingIndex[] = [];
  const planCount = data.lookups ?? 1;
  for (let i = 1; i <= planCount; i++) {
    const plan = statement + '/p' + i;
    const operator = plan + '/o1';
    const group = plan + '/m1';
    plans.push({ planKey: plan, planIndex: i, operationType: null, queryVariantId: null, rootOperatorKeys: [operator],
      operatorKeys: [operator], missingIndexGroups: [{ groupKey: group, groupIndex: 1, impact: 60, impactStatus: 'recorded', suggestionCount: 1 }] });
    operators.push({ statementId: 1, nodeId: 0, operatorKey: operator, statementKey: statement, planKey: plan,
      category: 'Key Lookup', physicalOp: 'Clustered Index Seek', logicalOp: 'Key Lookup', counterCount: 1,
      estimateRows: 10, estimatedTotalSubtreeCost: 0.042, actualRows: '24', actualExecutions: '24', actualRowsRead: '90',
      actualRowsPerExecution: 1, actualToEstimatedRatio: null, reviewCardinality: false,
      indexAccess: { targetToken: 1, objectRecorded: true, indexRecorded: true, aliasRecorded: true },
      workerCounters: [{ thread: 0, brickId: null, actualRows: '24', actualExecutions: '24', actualRowsRead: '90', actualEndOfScans: '24',
        actualLogicalReads: '18446744073709551615' }] });
    diagnoses.push({ diagnosticId: plan + '/diagnostic/1', ruleId: data.conversion ? 'PLAN001' : 'PLAN005',
      ruleName: marker, category: data.conversion ? 'conversion' : 'lookup', evidenceType: data.conversion ? 'xml-warning' : 'lookup-operator',
      evidenceStatus: 'recorded', description: marker, verificationSteps: [marker], limitations: [],
      statementKey: statement, planKey: plan, operatorKey: operator, isPerformanceMeasured: false });
    missing.push({ database: data.database ?? '[Lab]', schema: '[dbo]', table: '[' + marker + ']', estimatedImpact: 60,
      equality: ['[Id]'], inequality: [], include: [], review: { planKey: plan, groupKey: group, suggestionKey: group + '/i1',
        suggestionIndex: 1, targetToken: 1, columnGroups: [{ usage: 'EQUALITY', columns: [{ name: '[Id]', columnId: 1 }] }],
        draft: { holdReason: null, keyColumns: 1, includeColumns: 0, duplicateColumns: 0 } } });
  }
  const row: PlanStatement = { id: 1, batch: 1, statementIndex: 1, xmlStatementId: 1, elementType: 'StmtSimple',
    statementType: 'SELECT', hasStatementText: true, estimatedCost: 0.1, statementKey: statement, queryPlans: plans,
    operators, warnings: [], diagnostics: diagnoses, missingIndexes: missing };
  return { planInformation: { version: '1.571', build: '16.0', runtimeStatus: 'present' }, statements: [row], limitations: [] };
}
function assessment(option: RewriteOption, state: SchemaAssessment['requirements'][number]['state']): SchemaAssessment {
  return { pattern: option.pattern, sourceStart: option.range!.sourceStart, sourceLength: option.range!.sourceLength,
    requirements: [{ code: 'RequiresColumnType', state, source: 'ddl', context: 'expression', reason: 'known', evidence: [] }] };
}
const indexAssessment: SchemaIndexAssessment = { state: 'conflict', holdReason: 'schema-column-id',
  keyBytes: null, fixedBytes: null, keyCount: null, keyByteLimit: null, keyCountLimit: null, keyStatus: 'unknown',
  indexesComplete: null, relations: [], implicitLocatorKeys: [], unreviewed: 0 };
const automatic: IntegratedInput['links'] = new Map([[sqlStatement, { kind: 'automatic', statement }]]);
const firstRewrite = (result: ReturnType<typeof integrateTuning>) => [...result.actions.values()].find(action => action.type === 'rewrite');

describe('independent integrated evidence expectations', () => {
  for (const row of golden) it(row.case, () => {
    const expected = row.Expected;
    const plan = planFixture({ lookups: row.input === 'two-plans' ? 2 : 1, conversion: row.input === 'convert',
      database: row.input === 'otherdb' ? '[OtherLab]' : undefined });
    if (expected.lookups) {
      const result = integrateTuning({ analysis: null, plan });
      const items = result.items.filter(item => item.kind === 'lookup');
      const counters = [...result.evidence.values()].filter(fact => fact.metric === 'logical');
      expect(items).toHaveLength(expected.lookups);
      expect(result.counts.plan).toBe(expected.plan);
      expect(counters).toHaveLength(expected.lookups);
      for (const fact of counters) {
        expect(fact.views).toHaveLength(expected.sourceViews!);
        expect(fact.value).toBe('18446744073709551615');
      }
      expect(new Set(counters.map(fact => fact.plan)).size).toBe(expected.lookups);
      return;
    }
    if (row.input === 'index-conflict') {
      const key = plan.statements[0].missingIndexes[0].review!.suggestionKey;
      const result = integrateTuning({ analysis: null, plan, schema: true, indexAssessments: new Map([[key, indexAssessment]]) });
      const item = result.items.find(item => item.kind === 'index')!;
      expect(item.actions.find(action => action.type === 'index-draft')?.availability).toBe(expected.state);
      expect(item.priority).toBe(expected.priority);
      expect(item.evidence.some(fact => fact.limitation === 'schema-column-id')).toBe(true);
      return;
    }
    const option = /type|conflict/.test(row.input) ? int : day;
    const state = row.input === 'wrong-type' ? 'not-satisfied' : row.input === 'known-type' ? 'satisfied' : row.input === 'conflict' ? 'conflicting-evidence' : undefined;
    const schemaDiagnostics = row.input === 'nullable' ? new Map([[0, { findingIndex: 0, evidenceCount: 0, evidence: [],
      contextAssessment: assessment({ ...option, pattern: 'not-in-exists' }, 'not-satisfied') }]]) : undefined;
    const options = row.input === 'overlap' ? [{ ...option, overlapsAnother: true },
      { ...option, overlapsAnother: true, pattern: 'month-range', range: { ...option.range!, sourceLength: 30 } }] :
      ['convert', 'nullable'].includes(row.input) ? [] : [option];
    const analysis = sqlAnalysis(row.input === 'convert' ? 'SQL007' : row.input === 'nullable' ? 'SQL004' : option === int ? 'SQL009' : 'SQL002', options);
    const result = integrateTuning({ analysis, plan, schemaDiagnostics,
      links: row.input === 'convert' || row.input === 'associated' ? automatic : undefined,
      assessments: state ? new Map([[rewriteKey(option), assessment(option, state)]]) : undefined });
    const item = result.byKey.get('sql/0')!;
    expect(firstRewrite(result)?.availability ?? item.actions[0].availability).toBe(expected.state);
    expect(item.priority).toBe(expected.priority);
    expect(item.related.map(link => link.type)).toEqual(expected.relation ? [expected.relation] : []);
    expect(result.counts.sql).toBe(1);
    if (row.input === 'associated' || row.input === 'unassociated' || row.input === 'otherdb')
      expect(result.items.some(item => item.kind === 'index')).toBe(true);
  });
});

it('preserves unrelated operator progress and expires SQL action progress on source changes', () => {
  const plan = planFixture();
  const analysis = sqlAnalysis('SQL009', [int]);
  const initial = integrateTuning({ analysis, plan, links: automatic });
  const item = initial.byKey.get('sql/0')!;
  const lookup = initial.items.find(row => row.kind === 'lookup')!;
  const progress = new Map([[item.key, { status: 'verified' as const, basis: progressBasis(initial, item) }],
    [lookup.key, { status: 'reviewing' as const, basis: progressBasis(initial, lookup) }]]);
  const cleared = integrateTuning({ analysis, plan });
  expect(progressFor(cleared, cleared.byKey.get(item.key)!, progress)).toBe('unreviewed');
  expect(progressFor(cleared, cleared.byKey.get(lookup.key)!, progress)).toBe('reviewing');
  const replaced = integrateTuning({ analysis: { ...analysis }, plan: { ...plan }, links: automatic });
  expect(progressFor(replaced, replaced.byKey.get(lookup.key)!, progress)).toBe('unreviewed');
});

it('retains independent metric directions and includes read-ahead without converting RelOp UInt64', () => {
  const makeRun = (rows: string, cpu: number, time: number, ahead: number) => {
    const text = "Table 'Synthetic'. Scan count 1, logical reads " + rows + ", physical reads 0, read-ahead reads " + ahead + ".\n" +
      "SQL Server Execution Times:\n CPU time = " + cpu + " ms, elapsed time = " + time + " ms.";
    const parsed = parseStatistics(text);
    return summarizeWithLob([{ id: 1, parsed, timeLine: parsed.times[0].start, ioLines: new Set([parsed.io[0].start]), confirmed: true, excluded: false }]);
  };
  const before = makeRun('100000', 3000, 5000, 3), after = makeRun('120000', 1500, 1000, 0);
  const conditions = { ...emptyMeasurements.conditions };
  for (const key of conditionKeys) conditions[key] = 'confirmed';
  const evidence: StatisticsEvidence = {
    summary: { source: 'ssms-selected', targetConfirmed: true, conditions, sides: { before: before.summary, after: after.summary } },
    runs: { before: [], after: [] }, lob: { before: before.lob, after: after.lob },
    readAhead: { before: before.readAhead, after: after.readAhead },
  };
  const correlation = correlate({ before: null, after: null }, evidence, { before: null, after: null }, {});
  const input = { analysis: null, plan: null, correlation };
  const blocks = JSON.stringify(outcomeBlocks(input));
  for (const text of ['감소 80%', '감소 50%', '증가 20%', '미리 읽기', '감소 100%']) expect(blocks).toContain(text);
  expect(coverage(input).ssms).toBe('ready');
  expect(summarizeIntegrated(integrateTuning(input), new Map()).counts.comparableMetrics).toBe(5);
  const stale = { ...input, correlation: { ...correlation, status: { ...correlation.status, before: 'stale' as const } } };
  expect(coverage(stale).ssms).toBe('invalidated');
});

it.each([1, 2])('round trips safe integration counts for project V%i', version => {
  const model = integrateTuning({ analysis: sqlAnalysis('SQL009', [int]), plan: planFixture() });
  const summary = summarizeIntegrated(model, new Map());
  const at = '2026-12-02T00:00:00.000Z';
  const snapshot = captureSnapshot(null, null, null, '0.1.0', at, undefined, undefined, summary)!;
  const parsed = parseStatistics('SQL Server Execution Times:\nCPU time = 2 ms, elapsed time = 3 ms.');
  const side = summarizeWithLob([{ id: 1, parsed, timeLine: parsed.times[0].start, ioLines: new Set(), confirmed: true, excluded: false }]).summary;
  const empty = summarizeWithLob([]).summary;
  const ssms = version === 2 ? { source: 'ssms-selected' as const, targetConfirmed: false, conditions: emptyMeasurements.conditions,
    sides: { before: side, after: empty } } : undefined;
  const draft = { title: '합성', purpose: '', memo: '', measurements: emptyMeasurements, ssms };
  const out = makeProject(draft, { projectId: 'dd85cdb2-bb01-4620-82ae-a3a7a7d17aab', createdAt: at }, snapshot, at);
  expect(out.schemaVersion).toBe(version);
  expect(validateProject(JSON.parse(JSON.stringify(out))).content.snapshot?.integrated).toEqual(summary);
  expect(JSON.stringify(out)).not.toContain(marker);
  const withLeak = { ...out, content: { ...out.content, snapshot: { ...snapshot, integrated: { ...summary, sourceSession: marker } } } };
  expect(() => validateProject(withLeak)).toThrow();
  const doc = buildReport({ title: '', purpose: '', authoredAt: at }, { analysis: null, plan: null, comparison: null,
    integrated: integratedReportBlocks(model, summary), archive: { snapshot, needsSources: true } }, emptyMeasurements,
    evaluateMeasurements(emptyMeasurements), 'unlinked');
  for (const output of [toMarkdown(doc), toHtml(doc)]) {
    expect(output).toContain('종합 분석 전체 집계');
    expect(output).not.toMatch(new RegExp(marker + '|sql-b1/s1|b1/s1/p1'));
  }
  const history = integrateTuning({ analysis: null, plan: null, historical: true });
  expect(history.actions.size).toBe(0);
});

it('handles 1,088 SQL findings without truncating counts or inventing metrics', () => {
  const analysis = sqlAnalysis('SQL001', []);
  analysis.findings = Array.from({ length: 1088 }, () => rule('SQL001'));
  const summary = summarizeIntegrated(integrateTuning({ analysis, plan: null }), new Map());
  expect(summary.counts).toMatchObject({ sql: 1088, items: 1089, actions: 1089, plan: 0, comparableMetrics: 0 });
});

it.each([
  ['empty', {}, 'missing', 'missing', 'missing', 'missing'],
  ['sql only', { analysis: sqlAnalysis('SQL002', [day]) }, 'ready', 'missing', 'missing', 'missing'],
  ['plan only', { plan: planFixture() }, 'missing', 'ready', 'missing', 'missing'],
  ['schema only', { schema: true }, 'missing', 'missing', 'ready', 'missing'],
  ['sql and schema', { analysis: sqlAnalysis('SQL002', [day]), schema: true, schemaPending: true }, 'ready', 'missing', 'partial', 'missing'],
  ['sql and plan, unlinked', { analysis: sqlAnalysis('SQL002', [day]), plan: planFixture() }, 'ready', 'ready', 'missing', 'unlinked'],
  ['sql and plan, user confirmed', { analysis: sqlAnalysis('SQL002', [day]), plan: planFixture(),
    links: new Map([[sqlStatement, { kind: 'manual' as const, statement }]]) }, 'ready', 'ready', 'missing', 'confirmed'],
  ['failed SQL', { sqlStatus: 'partial' as const }, 'partial', 'missing', 'missing', 'missing'],
  ['replaced SQL', { sqlStatus: 'invalidated' as const }, 'invalidated', 'missing', 'missing', 'missing'],
] as const)('describes partial inputs for %s', (_label, options, sql, plan, schema, links) => {
  const input = { analysis: null, plan: null, ...options };
  expect(coverage(input)).toMatchObject({ sql, plan, schema, links, ssms: 'missing' });
});

it('keeps a wrong-statement link from granting any same-plan relationship', () => {
  const plan = planFixture();
  const analysis = sqlAnalysis('SQL002', [day]);
  const input: IntegratedInput = { analysis, plan,
    links: new Map([[sqlStatement, { kind: 'manual', statement: 'b1/s2' }]]) };
  const result = integrateTuning(input);
  expect(result.byKey.get('sql/0')?.related).toEqual([]);
  expect(result.counts.proposals).toBe(1);
});

it('opens a unique bound schema object only in the reported database', () => {
  const analysis = sqlAnalysis('SQL009', [int]);
  const obj = { database: 'OtherLab', schema: 'dbo', name: marker, objectId: 1, kind: 'table', state: 'provided',
    columns: [], indexes: [], constraints: [] };
  const schemaScope: NonNullable<IntegratedInput['schemaScope']> = {
    planConfirmed: false, database: 'Lab', defaultSchema: 'dbo',
    snapshot: { format: 'sql-tuning-lab-schema', schemaVersion: 1, capturedAt: null, sourceKind: 'ddl', serverEnvironment: null,
      databases: [], objects: [obj], coverage: { objects: 'provided', columns: 'provided', indexes: 'missing',
        constraints: 'missing', accessMayBeLimited: true } },
  };
  const schemaDiagnostics: IntegratedInput['schemaDiagnostics'] = new Map([[0, { findingIndex: 0, evidenceCount: 1,
    evidence: [{ database: 'Lab', schema: 'dbo', object: marker, state: 'bound', effectiveNull: 'unknown',
      computed: false, column: 'K', indexKeyCount: 0, checkCount: 0 }] }]]);
  const input: IntegratedInput = { analysis, plan: null, schema: true, schemaScope, schemaDiagnostics };
  const evidenceFor = (model: ReturnType<typeof integrateTuning>) => model.byKey.get('sql/0')?.evidence.find(fact => fact.source === 'schema');
  expect(evidenceFor(integrateTuning(input))?.navigation).toBeUndefined();
  const relocated = { ...schemaScope, snapshot: { ...schemaScope.snapshot, objects: [obj, { ...obj, database: 'Lab' }] } };
  expect(evidenceFor(integrateTuning({ ...input, schemaScope: relocated }))?.navigation)
    .toMatchObject({ kind: 'schema', index: 1, column: 'K' });
});
