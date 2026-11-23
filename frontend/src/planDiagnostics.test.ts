import { expect, test } from 'vitest';
import type { PlanResult, PlanStatement } from './api/executionPlanApi';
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
