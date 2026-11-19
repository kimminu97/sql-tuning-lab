
import { expect, test } from 'vitest';
import type { AnalysisResult } from '../types/analysis';
import type { PlanOperator, PlanResult, PlanStatement } from '../api/executionPlanApi';
import { operatorMetrics, statementMetrics } from '../components/planComparisonMetrics';
import { buildReport, measurementLink } from './reportDocument';
import { emptyMeasurements, evaluateMeasurements } from './measurements';
import { toHtml, toMarkdown } from './reportExport';
import { reportFromComparison, reportWaitingForStatements } from './reportSources';

const marker = 'REPORT_ONLY_PRIVATE_MARKER';
const findings: AnalysisResult = {
  parseSucceeded: true, parseErrors: [], disclaimer: marker,
  findings: [{ ruleId: 'SQL002', severity: 'warning', title: marker, message: marker, suggestion: marker,
    requiresExecutionPlan: true, verification: marker, startLine: 1, endLine: 1, startColumn: 1, endColumn: 2,
    improvement: { suggestionType: 'conditional-sql', candidateSql: "SELECT '" + marker + "'",
      preconditions: [marker], semanticRisks: [marker], verificationSteps: [marker], isPerformanceMeasured: false, confidence: 'high' } }],
};
const operator: PlanOperator = {
  statementId: 1, nodeId: 4, physicalOp: 'Index Scan', logicalOp: 'Index Scan', category: 'Index Scan',
  estimateRows: 10, estimatedTotalSubtreeCost: 2, counterCount: 1, actualRows: '10', actualExecutions: '2', actualRowsRead: '40',
  actualRowsPerExecution: 5, actualToEstimatedRatio: 0.5, reviewCardinality: false, comparisonLimitation: marker,
  workerCounters: [{ thread: 0, brickId: null, actualRows: '10', actualExecutions: '2', actualRowsRead: '40', actualEndOfScans: null }],
};
const statement: PlanStatement = {
  batch: 1, id: 1, xmlStatementId: 2, statementType: marker, elementType: 'StmtSimple', hasStatementText: true,
  estimatedCost: 3, operators: [operator, { ...operator, physicalOp: marker }], warnings: [{ kind: marker, nodeId: null }],
  missingIndexes: [{ database: marker, schema: marker, table: marker, estimatedImpact: 20, equality: [marker], inequality: [], include: [] }],
};
const plan: PlanResult = { planInformation: { runtimeStatus: 'present', version: marker, build: marker },
  limitations: [marker], statements: [statement] };
const next = { ...statement, id: 2, operators: [{ ...operator, nodeId: 9, actualRows: '1', actualExecutions: '1' }], estimatedCost: 1 };
const chosen = { before: operator, after: next.operators[0] };
const comparison = reportFromComparison({ scope: {}, before: statement, after: next, manual: true,
  metrics: statementMetrics(statement, next), indexChange: '기록된 항목 일치',
  matches: [{ ...chosen, status: 'candidate', reason: marker }], confirmed: [chosen], selected: chosen,
  operatorComparison: operatorMetrics(chosen.before, chosen.after), structure: [] });
const identity = { title: '튜닝 검토', purpose: '대표 측정 기록', authoredAt: '2026-11-19T12:00:00.000Z' };
const create = (sources = { analysis: null, plan: null, comparison: null } as Parameters<typeof buildReport>[1]) =>
  buildReport(identity, sources, emptyMeasurements, evaluateMeasurements(emptyMeasurements), 'unlinked');

test.each([
  [{ analysis: findings, plan: null, comparison: null }, ['SQL002'], 2],
  [{ analysis: null, plan, comparison: null }, ['파일 분석됨'], 2],
  [{ analysis: null, plan: null, comparison }, ['사용자 확인 대응 1건'], 2],
  [{ analysis: findings, plan, comparison }, ['SQL002', '파일 분석됨', '사용자 확인 대응 1건'], 0],
] as const)('uses only present sources and redacts raw findings and plan strings', (sources, present, absentSections) => {
  const report = create(sources);
  const html = toHtml(report);
  expect(report.sections.slice(1, 4).filter(section => section.blocks.length === 1
    && section.blocks[0].kind === 'text' && section.blocks[0].text === '자료 없음')).toHaveLength(absentSections);
  for (const label of present) expect(html).toContain(label);
  expect(html).not.toContain(marker);
  const markdownText = toMarkdown(report).replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
  expect(markdownText).not.toContain(marker);
});

test('records existing runtime holds, automatic or manual matching, and confirmed pair references', () => {
  const html = toHtml(create({ analysis: null, plan: null, comparison }));
  expect(html).toContain('사용자 지정 문장 비교');
  expect(html).toContain('선택 연산자 런타임 비교 보류 · 실행 횟수가 각 1회인 경우에만 차이 표시');
  expect(html).toContain('Index Scan · NodeId 4');
  expect(html).toContain('Index Scan · NodeId 9');
  expect(html).toContain('전체 RelOp 수');
  expect(html).toContain('문장 추정 비용');
  const waiting = reportWaitingForStatements({}, statement);
  expect(toHtml(create({ analysis: null, plan: null, comparison: waiting }))).toContain('문장 대응 보류');
});

test('records self-reported mismatch, missing context and stale measurements without replacing values', () => {
  const now = {}, previous = {};
  const measured = { ...emptyMeasurements, values: { ...emptyMeasurements.values, elapsed: { before: '120', after: '0' } },
    conditions: { ...emptyMeasurements.conditions, server: 'different' as const } };
  const report = buildReport(identity, { analysis: findings, plan, comparison }, measured,
    evaluateMeasurements(measured), measurementLink(now, previous));
  const html = toHtml(report);
  expect(html).toContain('연결 재확인 필요');
  expect(html).toContain('직접 비교 주의');
  expect(html).toContain('검증 정보 부족');
  expect(html).toContain('서로 다름');
  expect(html).toContain('감소 100%');
  expect(html).toContain('미입력');
  expect(measurementLink(now, now)).toBe('linked');
});

test('both formats preserve text and line breaks while neutralizing active syntax', () => {
  const purpose = '첫 줄\n# forged\n[click](https://example.invalid) ![img](https://example.invalid/img)\n' +
    '<script>alert(1)</script><img src=x onerror=alert(1)> | & www.example.invalid a@b.invalid';
  const report = buildReport({ ...identity, title: '</title><script>bad()</script>', purpose },
    { analysis: null, plan: null, comparison: null }, emptyMeasurements, evaluateMeasurements(emptyMeasurements), 'unlinked');
  const markdown = toMarkdown(report);
  expect(markdown).toContain('첫 줄  \n&#35; forged');
  expect(markdown).toContain('&#91;click&#93;&#40;https&#58;');
  expect(markdown).not.toMatch(/<script|<img|\]\(|https:|www\.|a@b|\n# forged/);
  const html = toHtml(report);
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  expect(parsed.title).toBe(report.title);
  expect(parsed.body.textContent).toContain('<script>alert(1)</script><img src=x onerror=alert(1)>');
  expect(parsed.querySelector('script, img, iframe, [onerror], [href], [src]')).toBeNull();
  expect(parsed.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content')).toContain("default-src 'none'");
  expect(html).toContain('@media print');
  expect(html).toContain('<br># forged');
  for (const section of report.sections) expect(parsed.body.textContent).toContain(section.title);
});
