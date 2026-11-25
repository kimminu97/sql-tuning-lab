import { expect, test } from 'vitest';
import type { PlanOperator, PlanResult, PlanStatement, QueryPlan } from './api/executionPlanApi';
import { advancedComparisonRows } from './advancedPlanEvidence';
import { comparePlanDiagnostics, summarizePlanDiagnostics } from './planDiagnostics';
import { captureSnapshot } from './project/analysisSnapshot';
import { makeProject, validateProject } from './project/localProject';
import { emptyMeasurements, evaluateMeasurements } from './report/measurements';
import { buildReport } from './report/reportDocument';
import { toHtml, toMarkdown } from './report/reportExport';
import { parseStatistics } from './statistics/ssmsParser';
import { summarizeRuns } from './statistics/ssmsMeasurements';

const marker = 'TEST_PRIVATE_XML_<img src=x onerror=alert(1)>';
const now = '2026-11-20T00:00:00.000Z';
const statement: PlanStatement = {
  id: 1, batch: 1, xmlStatementId: 3, elementType: 'StmtSimple', statementType: 'SELECT',
  hasStatementText: true, estimatedCost: 1, operators: [], warnings: [{ nodeId: null, kind: marker }], missingIndexes: [],
  diagnostics: [{
    diagnosticId: 'internal-d1', ruleId: 'PLAN001', ruleName: marker, category: 'conversion',
    evidenceType: 'xml-warning', evidenceStatus: 'recorded', description: marker, verificationSteps: [marker],
    limitations: [marker], statementKey: 'b1/s1', planKey: 'b1/s1/p1', operatorKey: null, isPerformanceMeasured: false,
    convertIssue: 'Seek Plan',
  }, {
    diagnosticId: 'internal-d2', ruleId: 'PLAN002', ruleName: marker, category: 'spill',
    evidenceType: 'xml-warning', evidenceStatus: 'recorded', description: marker, verificationSteps: [marker],
    limitations: [marker], statementKey: 'b1/s1', planKey: 'b1/s1/p1', operatorKey: 'b1/s1/p1/o1', isPerformanceMeasured: false,
    spillRecords: [{ kind: 'HashSpillDetails', counters: { WritesToTempDb: '9' } }, { kind: marker, counters: {} }],
  }], cardinalityHoldCounts: { 'worker-scope': 3, 'missing-values': 1, [marker]: 500 },
};
const plan: PlanResult = { planInformation: { version: marker, build: marker, runtimeStatus: 'present' },
  limitations: [marker], statements: [statement] };

test('separates an unobserved diagnostic from missing comparison data and keeps hold codes allowlisted', () => {
  const summary = summarizePlanDiagnostics([statement]);
  expect(summary.held).toBe(4);
  expect(summary.warnings).toEqual(['PlanAffectingConvert', 'HashSpillDetails']);
  expect(comparePlanDiagnostics(statement, { ...statement, diagnostics: undefined }).rules[0])
    .toEqual({ rule: 'PLAN001', before: 1, after: null, change: '비교 보류 · 진단 정보 미제공' });
  expect(comparePlanDiagnostics(statement, { ...statement, diagnostics: [] }).rules[0])
    .toEqual({ rule: 'PLAN001', before: 1, after: 0, change: '후 계획에 기록 없음' });
  expect(comparePlanDiagnostics({ ...statement, diagnostics: [] }, statement).rules[1])
    .toEqual({ rule: 'PLAN002', before: 0, after: 1, change: '후 계획에서 새로 기록됨' });
});

test.each([1, 2])('roundtrips allowlisted V%i counts and exports the same safe evidence in both formats', version => {
  const draft = { title: '합성 테스트', purpose: '', memo: '', measurements: emptyMeasurements };
  const parsed = parseStatistics('SQL Server Execution Times:\nCPU time = 2 ms, elapsed time = 3 ms.');
  const measured = { ...draft, ssms: { source: 'ssms-selected' as const, targetConfirmed: false,
    conditions: emptyMeasurements.conditions, sides: summarizeRuns({ before: [{ id: 1, parsed,
      timeLine: parsed.times[0].start, ioLines: new Set<number>(), confirmed: true, excluded: false }], after: [] }) } };
  const snapshot = captureSnapshot(null, plan, null, '0.1.0', now)!;
  const saved = makeProject(version === 1 ? draft : measured,
    { projectId: '12345678-1234-4567-89ab-123456789abc', createdAt: now }, snapshot, now);
  expect(saved.schemaVersion).toBe(version);
  const json = JSON.stringify(saved);
  expect(json).not.toMatch(/TEST_PRIVATE_XML|operatorKey|internal-d|WritesToTempDb/);
  const imported = validateProject(JSON.parse(json));
  expect(imported.content.snapshot?.plan?.diagnostics?.rules)
    .toEqual([{ name: 'PLAN001', count: 1 }, { name: 'PLAN002', count: 1 }, { name: 'PLAN003', count: 0 }]);
  expect(() => validateProject(JSON.parse(json.replace('"HashSpillDetails"', JSON.stringify(marker))))).toThrow();
  const doc = buildReport({ ...draft, authoredAt: now }, { analysis: null, comparison: null, plan,
    archive: { snapshot, needsSources: true } }, emptyMeasurements, evaluateMeasurements(emptyMeasurements), 'unlinked');
  for (const content of [toHtml(doc), toMarkdown(doc)]) {
    expect(content).toContain('PLAN001');
    expect(content).toContain('PLAN002');
    expect(content).toContain('Seek Plan');
    expect(content).toContain('HashSpillDetails');
    expect(content).not.toMatch(/TEST_PRIVATE_XML|operatorKey|internal-d/);
  }
});

const query: QueryPlan = { planKey: 'b1/s1/p1', planIndex: 1, operationType: null, queryVariantId: null,
  operatorKeys: ['b1/s1/p1/o1'], rootOperatorKeys: ['b1/s1/p1/o1'] };
const lookup: PlanOperator = { statementId: 1, nodeId: 1, category: 'Key Lookup', physicalOp: 'Clustered Index Seek', logicalOp: 'Key Lookup',
  estimateRows: 1, estimatedTotalSubtreeCost: 0.1, counterCount: 1, actualRows: '3', actualExecutions: '5',
  actualRowsRead: '3', actualRowsPerExecution: 0.6, actualToEstimatedRatio: null, reviewCardinality: false,
  operatorKey: query.operatorKeys[0], statementKey: 'b1/s1', planKey: query.planKey };

function advanced(granted: string, reads: string, completedRuntimeEvidence: boolean, operator = lookup): PlanStatement {
  const base = { ...statement.diagnostics![0], evidenceStatus: 'recorded',
    statementKey: 'b1/s1', planKey: query.planKey, operatorKey: null } as const;
  return { ...statement, queryPlans: [query], operators: [operator], diagnostics: [
    { ...base, ruleId: 'PLAN004', category: 'memory-grant', evidenceType: 'memory-grant',
      memoryGrant: { recordedMetrics: { GrantedMemory: granted, [marker]: '9' }, completedRuntimeEvidence,
        usagePercent: null, grantedMinusUsedKb: null, grantedPercentOfRequest: null, feedbackStatus: marker,
        warningKind: null, holdReason: null } },
    { ...base, ruleId: 'PLAN005', category: 'lookup', evidenceType: 'lookup-operator', operatorKey: operator.operatorKey!,
      lookup: { kind: 'Key Lookup', executions: operator.actualExecutions, rows: operator.actualRows, rowsRead: '3',
        logicalReads: reads, physicalReads: null, readAheads: null, rowsPerExecution: null, logicalReadsPerExecution: null,
        holdReason: null, parentNestedLoopsKey: null } },
    { ...base, ruleId: 'PLAN006', category: 'statistics', evidenceType: 'xml-warning',
      statistics: { records: [], warningKind: 'ColumnsWithStaleStatistics', columnCount: 1 } },
  ] };
}

test('compares memory losslessly and requires a confirmed Lookup pair in the selected scope', () => {
  const right = { ...lookup, actualExecutions: '2', actualRows: '1' };
  const before = advanced('18446744073709551615', '100', true);
  const after = advanced('18446744073709551610', '25', true, right);
  const pair = { before: lookup, after: right };
  let rows = advancedComparisonRows(before, after, query, query, pair);
  expect(rows.find(row => row.label.includes('부여 메모리'))?.change).toMatch(/^-5 /);
  expect(rows.find(row => row.label.includes('논리적 읽기'))?.change).toMatch(/비교 보류/);
  rows = advancedComparisonRows(before, after, query, query, pair, [pair]);
  expect(rows.find(row => row.label.includes('논리적 읽기'))?.change).toBe('-75 (-75.00%)');
  const incomplete = advanced('0', '25', false, right);
  expect(advancedComparisonRows(before, incomplete, query, query, pair, [pair])
    .find(row => row.label.includes('부여 메모리'))?.change).toMatch(/실행 완료 근거/);
  expect(advancedComparisonRows(before, { ...after, diagnostics: undefined }, query, query)
    .find(row => row.label.includes('Key Lookup 개수'))).toMatchObject({ before: '1', after: null, change: expect.stringMatching(/비교 보류/) });
});

test.each([1, 2])('preserves the advanced diagnostic allowlist in V%i without copying numeric details or names', version => {
  const model = { ...plan, statements: [advanced('65536', '100', true)] };
  const snapshot = captureSnapshot(null, model, null, '0.1.0', now)!;
  const inserted = parseStatistics('SQL Server Execution Times:\nCPU time = 2 ms, elapsed time = 3 ms.');
  const ssms = { source: 'ssms-selected' as const, targetConfirmed: false, conditions: emptyMeasurements.conditions,
    sides: summarizeRuns({ before: [{ id: 1, parsed: inserted, timeLine: inserted.times[0].start,
      ioLines: new Set<number>(), confirmed: true, excluded: false }], after: [] }) };
  const draft = { title: '합성 테스트', purpose: '', memo: '', measurements: emptyMeasurements, ...(version === 2 ? { ssms } : {}) };
  const saved = makeProject(draft, { projectId: '12345678-1234-4567-89ab-123456789abc', createdAt: now }, snapshot, now);
  const serialized = JSON.stringify(saved);
  expect(saved.schemaVersion).toBe(version);
  expect(serialized).not.toMatch(/TEST_PRIVATE_XML|65536|planKey|operatorKey/);
  expect(validateProject(JSON.parse(serialized)).content.snapshot?.plan?.diagnostics).toMatchObject({
    rules: expect.arrayContaining(['PLAN004', 'PLAN005', 'PLAN006'].map(name => ({ name, count: 1 }))),
    warnings: ['ColumnsWithStaleStatistics'],
  });
  const document = buildReport({ ...draft, authoredAt: now }, { analysis: null, comparison: null, plan: model },
    emptyMeasurements, evaluateMeasurements(emptyMeasurements), 'unlinked');
  for (const text of [toHtml(document), toMarkdown(document)]) {
    expect(text).toContain('65536');
    expect(text).toContain('PLAN005');
    expect(text).not.toMatch(/TEST_PRIVATE_XML|planKey|operatorKey/);
  }
});
