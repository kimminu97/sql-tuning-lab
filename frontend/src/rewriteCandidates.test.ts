import { expect, test } from 'vitest';
import { captureSnapshot } from './project/analysisSnapshot';
import { makeProject, parseProjectJson, validateProject, type ProjectDraft } from './project/localProject';
import { toHtml, toMarkdown } from './report/reportExport';
import { buildReport } from './report/reportDocument';
import { emptyMeasurements, evaluateMeasurements } from './report/measurements';
import { rewriteKey, summarizeRewrites, type RewriteOption } from './rewriteCandidates';
import { summarizeRuns } from './statistics/ssmsMeasurements';
import { parseStatistics } from './statistics/ssmsParser';
import type { AnalysisResult } from './types/analysis';

const marker = 'REWRITE_PRIVATE_SYNTHETIC';
const at = '2026-11-27T01:00:00.000Z';
const identity = { projectId: 'b6dd9987-b381-4aae-a601-46bcabbe860a', createdAt: at };
const draft: ProjectDraft = { title: '테스트', purpose: '', memo: '', measurements: emptyMeasurements };
const option: RewriteOption = { findingIndex: 0, state: 'eligible', pattern: 'isnull-int',
  range: { sourceStart: 1001, sourceLength: 20, startLine: 1, startColumn: 1, endLine: 1, endColumn: 21 } };
const analysis: AnalysisResult = {
  findings: [{
    ruleId: 'SQL009', severity: 'info', title: marker, message: marker, suggestion: marker,
    verification: marker, requiresExecutionPlan: true, startLine: 1, startColumn: 1, endLine: 1, endColumn: 4,
  }],
  rewrites: [option], parseErrors: [], parseSucceeded: true, disclaimer: marker,
};
const summary = summarizeRewrites(analysis.findings.length, analysis.rewrites!, new Map([[rewriteKey(option), 'passed']]));

test.each([1, 2])('round-trips only rewrite status counts in project V%i and both report formats', version => {
  const snapshot = captureSnapshot(analysis, null, null, '0.1.0', at, summary)!;
  const parsed = parseStatistics('SQL Server Execution Times:\nCPU time = 2 ms, elapsed time = 3 ms.');
  const selected = { ...draft, ssms: { source: 'ssms-selected' as const, targetConfirmed: false,
    conditions: emptyMeasurements.conditions, sides: summarizeRuns({ before: [{ id: 1, parsed,
      timeLine: parsed.times[0].start, ioLines: new Set<number>(), confirmed: true, excluded: false }], after: [] }) } };
  const appProject = makeProject(version === 2 ? selected : draft, identity, snapshot, at);
  expect(appProject.schemaVersion).toBe(version);
  const recorded = validateProject(parseProjectJson(JSON.stringify(appProject)));
  const json = JSON.stringify(recorded);
  expect(json).not.toMatch(/REWRITE_PRIVATE|sourceStart|candidateSql|1001/);
  expect(recorded.content.snapshot?.sql?.rewrites).toMatchObject({ eligible: 1, validated: 1, validatedPatterns: { 'isnull-int': 1 } });
  const report = buildReport({ ...draft, authoredAt: at }, {
    analysis, plan: null, comparison: null, rewriteSummary: summary,
    archive: { snapshot: recorded.content.snapshot, needsSources: false },
  }, draft.measurements, evaluateMeasurements(draft.measurements), 'unlinked');
  for (const rendered of [toMarkdown(report), toHtml(report)]) {
    expect(rendered).toContain('개선 SQL 후보 요약');
    expect(rendered).toContain('이전 스냅샷');
    expect(rendered).not.toContain(marker);
  }
});

test('rejects raw candidate fields and unknown pattern codes in saved summaries', () => {
  const snapshot = captureSnapshot(analysis, null, null, '0.1.0', at, summary)!;
  const appProject = makeProject(draft, identity, snapshot, at);
  for (const rewrites of [{ ...summary, candidateSql: marker }, { ...summary, reasons: { [marker]: 1 } },
    { ...summary, validated: -1 }]) {
    expect(() => validateProject({ ...appProject, content: { ...appProject.content,
      snapshot: { ...snapshot, sql: { ...snapshot.sql, rewrites } },
    } })).toThrow();
  }
});

test('separates distinct findings, available alternatives, and completed verification', () => {
  const variant: RewriteOption = { ...option, pattern: 'coalesce-int' };
  const denied: RewriteOption = { findingIndex: 1, state: 'metadata', reason: 'metadata', pattern: 'SQL010' };
  const result = summarizeRewrites(2, [option, variant, denied], new Map([[rewriteKey(variant), 'failed']]), 2);
  expect(result).toMatchObject({ findings: 2, eligibleFindings: 1, eligible: 2, guidance: 2, metadata: 1,
    validated: 0, generationHeld: 1, reasons: { metadata: 1 } });
});
