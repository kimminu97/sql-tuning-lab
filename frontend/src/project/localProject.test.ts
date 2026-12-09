
import { summarizeSchema } from '../schema/schemaSummary';
import { expect, test } from 'vitest';
import { emptyMeasurements } from '../report/measurements';
import { toHtml, toMarkdown } from '../report/reportExport';
import { buildReport, type ReportSources } from '../report/reportDocument';
import { evaluateMeasurements } from '../report/measurements';
import { summarizeRuns } from '../statistics/ssmsMeasurements';
import { parseStatistics } from '../statistics/ssmsParser';
import type { ProcedureStructure } from '../types/structure';
import type { AnalysisResult } from '../types/analysis';
import type { PlanResult } from '../api/executionPlanApi';
import { captureSnapshot } from './analysisSnapshot';
import { maxProjectBytes, makeProject, parseProjectJson, projectBlob, projectFileName, readProject, restoreDraft, validateProject,
  type ProjectDraft } from './localProject';

const createdAt = '2026-11-19T01:00:00.000Z';
const updatedAt = '2026-11-19T02:00:00.000Z';
const identity = { projectId: 'b6dd9987-b381-4aae-a601-46bcabbe860a', createdAt };
const draft: ProjectDraft = {
  title: '전표 조회', purpose: '실행시간 관측', memo: '첫 줄\n둘째 줄',
  measurements: {
    ...emptyMeasurements, elapsedUnit: 's', measuredAt: '2026-11-19T10:15', method: '사용자 관측', repetitions: '3',
    values: { ...emptyMeasurements.values, elapsed: { before: '0.125', after: '0' }, logical: { before: '100', after: '' } },
    conditions: { ...emptyMeasurements.conditions, method: 'confirmed', cache: 'different' },
  },
};
const archive = { capturedAt: createdAt, applicationVersion: '0.1.0',
  sql: { diagnostics: [{ name: 'SQL002', count: 12 }] }, plan: null, comparison: null };
const project = () => makeProject(draft, identity, archive, updatedAt);

const structureMarker = 'PROCEDURE_PRIVATE_SYNTHETIC';
const structureRange = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 7, sourceStart: 0, sourceLength: 6 };
const procedureStructure: ProcedureStructure = {
  scopes: [{ key: 'script', kind: 'script', parentKey: null, name: null, range: structureRange },
    { key: 'batch-1', kind: 'batch', parentKey: 'script', name: null, range: structureRange },
    { key: 'proc-' + structureMarker, kind: 'procedure', parentKey: 'batch-1', name: structureMarker, range: structureRange }],
  statements: [{ key: structureMarker, batchKey: 'batch-1', procedureKey: 'proc-' + structureMarker, parentStatementKey: null,
    linkStatementKey: structureMarker, kind: 'SelectStatement', role: 'data', range: structureRange, depth: 1, lexicalOrder: 1,
    context: [], condition: null, findingIndexes: [], flags: [], callKind: null, possibleResult: true }],
  objects: [{ key: 'obj-' + structureMarker, kind: 'local-temp', scopeKey: 'proc-' + structureMarker, name: '#' + structureMarker,
    flags: [], columns: [{ name: structureMarker, type: null }], constraints: 0, declaredIndexes: 0, cursorOptions: null }],
  references: [
    { statementKey: structureMarker, queryKey: null, objectKey: 'obj-' + structureMarker, role: 'read', range: structureRange, alias: structureMarker },
    { statementKey: structureMarker, queryKey: null, objectKey: 'obj-' + structureMarker, role: 'read', range: structureRange, alias: null },
  ],
  queries: [], edges: [],
  reviews: [{ kind: 'same-statement-read', scopeKey: 'proc-' + structureMarker, objectKey: 'obj-' + structureMarker,
    statementKeys: [structureMarker], evidenceCount: 2, isPerformanceMeasured: false }],
};
const analyzedStructure: AnalysisResult = {
  parseSucceeded: true, findings: [], parseErrors: [], disclaimer: '', structure: procedureStructure,
};

test.each([1, 2])('saves only catalogued structure counts in V%i reports and snapshots', version => {
  const snapshot = captureSnapshot(analyzedStructure, null, null, '0.1.0', createdAt)!;
  const parsed = parseStatistics('SQL Server Execution Times:\nCPU time = 2 ms, elapsed time = 3 ms.');
  const selected = { ...draft, ssms: { source: 'ssms-selected' as const, targetConfirmed: false,
    conditions: emptyMeasurements.conditions, sides: summarizeRuns({ before: [{ id: 1, parsed,
      timeLine: parsed.times[0].start, ioLines: new Set<number>(), confirmed: true, excluded: false }], after: [] }) } };
  const saved = makeProject(version === 2 ? selected : draft, identity, snapshot, updatedAt);
  expect(saved.schemaVersion).toBe(version);
  const json = JSON.stringify(saved);
  expect(json).not.toContain(structureMarker);
  const history = validateProject(parseProjectJson(json)).content.snapshot!;
  expect(history.sql?.structure).toMatchObject({ readPositions: 2, procedures: 1, statementCount: 1,
    objects: { 'local-temp': 1 }, reviews: { 'same-statement-read': 1 } });
  const source: ReportSources = { analysis: analyzedStructure, plan: null, comparison: null,
    sqlPlanLinks: new Map([[structureMarker, 'manual']]), archive: { snapshot: history, needsSources: true } };
  const document = buildReport({ ...draft, authoredAt: createdAt }, source, draft.measurements, evaluateMeasurements(draft.measurements), 'unlinked');
  for (const output of [toHtml(document), toMarkdown(document)]) {
    expect(output).toContain('이전 스냅샷 · 프로시저 구조 요약');
    expect(output).toContain('사용자 확인 1개');
    expect(output).not.toContain(structureMarker);
  }
});

test('rejects saved raw structure fields and unknown summary codes', () => {
  const snapshot = captureSnapshot(analyzedStructure, null, null, '0.1.0', createdAt)!;
  const summary = snapshot.sql!.structure!;
  const saved = makeProject(draft, identity, snapshot, updatedAt);
  for (const structure of [{ ...summary, references: procedureStructure.references },
    { ...summary, statements: { [structureMarker]: 1 } }, { ...summary, reviewCount: -1 }]) {
    expect(() => validateProject({ ...saved, content: { ...saved.content,
      snapshot: { ...snapshot, sql: { ...snapshot.sql, structure } },
    } })).toThrow();
  }
});

test.each([1, 2])('keeps conversion counts and redacts SQL in V%i projects and both report formats', version => {
  const marker = 'SYNTHETIC_CONVERSION_SOURCE';
  const analysis: AnalysisResult = { parseSucceeded: true, parseErrors: [], disclaimer: marker,
    findings: ['SQL007', 'SQL008', 'SQL008', 'SQL012'].map(ruleId => ({
      ruleId, severity: 'warning', title: marker, message: marker, suggestion: marker, verification: marker,
      requiresExecutionPlan: true, startLine: 1, startColumn: 1, endLine: 1, endColumn: 2,
    })) };
  const snapshot = captureSnapshot(analysis, null, null, '0.1.0', createdAt)!;
  const parsed = parseStatistics('SQL Server Execution Times:\nCPU time = 2 ms, elapsed time = 3 ms.');
  const selected = { ...draft, ssms: { source: 'ssms-selected' as const, targetConfirmed: false,
    conditions: emptyMeasurements.conditions, sides: summarizeRuns({ before: [{ id: 1, parsed,
      timeLine: parsed.times[0].start, ioLines: new Set<number>(), confirmed: true, excluded: false }], after: [] }) } };
  const saved = makeProject(version === 2 ? selected : draft, identity, snapshot, updatedAt);
  expect(saved.schemaVersion).toBe(version);
  const serialized = JSON.stringify(saved);
  expect(serialized).not.toMatch(/SYNTHETIC_CONVERSION_SOURCE|SQL012|Execution Times/);
  const history = validateProject(parseProjectJson(serialized)).content.snapshot!;
  expect(history.sql?.diagnostics).toEqual([{ name: 'SQL007', count: 1 }, { name: 'SQL008', count: 2 }]);
  const document = buildReport({ ...draft, authoredAt: createdAt }, { analysis, plan: null, comparison: null,
    archive: { snapshot: history, needsSources: false } }, draft.measurements, evaluateMeasurements(draft.measurements), 'unlinked');
  for (const report of [toHtml(document), toMarkdown(document)]) {
    expect(report).toContain('SQL007');
    expect(report).toContain('SQL008');
    expect(report).toContain('미측정');
    expect(report).not.toMatch(/SYNTHETIC_CONVERSION_SOURCE|SQL012/);
  }
});

test.each([1, 2])('round-trips search rule counts in V%i and exports only aggregate plan-link status', version => {
  const marker = 'PRIVATE_SEARCH_SQL_PARAMETER_913579';
  const analysis: AnalysisResult = { parseSucceeded: true, parseErrors: [], disclaimer: marker,
    findings: [['SQL009', 'automatic-statement'], ['SQL010', 'manual-statement'], ['SQL011', marker]].map(([ruleId, statementKey]) => ({
      ruleId, statementKey, severity: 'info', title: marker, message: marker, suggestion: marker, verification: marker,
      requiresExecutionPlan: true, startLine: 1, startColumn: 1, endLine: 1, endColumn: 2,
    })) };
  const parsed = parseStatistics('SQL Server Execution Times:\nCPU time = 2 ms, elapsed time = 3 ms.');
  const selected = { ...draft, ssms: { source: 'ssms-selected' as const, targetConfirmed: false,
    conditions: emptyMeasurements.conditions, sides: summarizeRuns({ before: [{ id: 1, parsed,
      timeLine: parsed.times[0].start, ioLines: new Set<number>(), confirmed: true, excluded: false }], after: [] }) } };
  const snapshot = captureSnapshot(analysis, null, null, '0.1.0', createdAt)!;
  const saved = makeProject(version === 2 ? selected : draft, identity, snapshot, updatedAt);
  expect(saved.schemaVersion).toBe(version);
  const serialized = JSON.stringify(saved);
  expect(serialized).not.toMatch(/PRIVATE_SEARCH|913579|automatic-statement|manual-statement/);
  const history = validateProject(parseProjectJson(serialized)).content.snapshot!;
  expect(history.sql?.diagnostics).toEqual(['SQL009', 'SQL010', 'SQL011'].map(name => ({ name, count: 1 })));
  const source: ReportSources = { analysis, plan: null, comparison: null, sqlPlanLinks: new Map([
    ['automatic-statement', 'automatic'], ['manual-statement', 'manual'],
  ]), archive: { snapshot: history, needsSources: false } };
  const doc = buildReport({ ...draft, authoredAt: createdAt }, source, draft.measurements, evaluateMeasurements(draft.measurements), 'unlinked');
  expect(doc.sections.flatMap(section => section.blocks).find(block =>
    block.kind === 'table' && block.caption === '검색 조건 진단의 실행계획 문장 연결')).toMatchObject({
    rows: [['SQL009', '1', '0', '0'], ['SQL010', '0', '1', '0'], ['SQL011', '0', '0', '1']],
  });
  for (const text of [toHtml(doc), toMarkdown(doc)]) {
    for (const rule of ['SQL009', 'SQL010', 'SQL011']) expect(text).toContain(rule);
    expect(text).not.toMatch(/PRIVATE_SEARCH|913579|automatic-statement|manual-statement/);
  }
});

function fakeFile(text: string, name = '테스트.sqltuning.json') {
  const bytes = new TextEncoder().encode(text);
  const file = new File([bytes], name);
  Object.defineProperty(file, 'arrayBuffer', { value: () => Promise.resolve(bytes.buffer) });
  return file;
}

test('stores v1 metadata, canonical numbers, original inputs and opt-in snapshot', async () => {
  const saved = project();
  expect(saved).toMatchObject({
    format: 'sql-tuning-lab-project', schemaVersion: 1, applicationVersion: '0.1.0', ...identity, updatedAt,
    projectTitle: '전표 조회', content: { purpose: '실행시간 관측', memo: '첫 줄\n둘째 줄', snapshot: archive,
      measurements: { elapsedUnit: 's', repetitions: { input: '3', canonical: 3 }, values: {
        elapsed: { before: { input: '0.125', canonical: 125 }, after: { input: '0', canonical: 0 } },
        logical: { before: { input: '100', canonical: 100 }, after: { input: '', canonical: null } },
      } } },
  });
  const blob = projectBlob(saved);
  expect(blob.type).toMatch(/^application\/json/);
  expect(blob.size).toBeLessThan(maxProjectBytes);
  expect(restoreDraft(await readProject(fakeFile(JSON.stringify(saved))))).toEqual(draft);
  expect(validateProject(makeProject(draft, identity, null, updatedAt)).content.snapshot).toBeNull();
});

test('preserves createdAt and projectId across saves and chooses a safe download file name', () => {
  const next = makeProject(restoreDraft(project()), project(), null, '2026-11-19T03:00:00.000Z');
  expect(next).toMatchObject({ ...identity, updatedAt: '2026-11-19T03:00:00.000Z' });
  expect(projectFileName('../CON: 비용\\<정리>?\u202E')).toBe('sql-tuning-CON-비용-정리.sqltuning.json');
  expect(projectFileName('*/')).toBe('sql-tuning-project.sqltuning.json');
});

test.each([
  ['identifier', (p: Record<string, unknown>) => { p.format = 'other'; }, /형식/],
  ['version', (p: Record<string, unknown>) => { p.schemaVersion = 2; }, /버전/],
  ['missing property', (p: Record<string, unknown>) => { delete p.createdAt; }, /속성/],
  ['raw statement', (p: Record<string, unknown>) => { p.statementText = 'SELECT 1'; }, /속성/],
  ['invalid date', (p: Record<string, unknown>) => { p.updatedAt = '2026-02-30T00:00:00.000Z'; }, /날짜/],
  ['invalid ID', (p: Record<string, unknown>) => { p.projectId = 'not-a-uuid'; }, /ID/],
] as const)('rejects invalid metadata %s', (_, mutate, message) => {
  const source: Record<string, unknown> = project();
  mutate(source);
  expect(() => validateProject(source)).toThrow(message);
});

test.each([
  [-1, '0.125'], [Number.NaN, '0.125'], [Number.POSITIVE_INFINITY, '0.125'], [1, 'NaN'], [1, 'Infinity'], [1, '0.125'],
])('rejects invalid or inconsistent number %s and input %s', (canonical, input) => {
  const p = project();
  p.content.measurements.values.elapsed.before = { input, canonical };
  expect(() => validateProject(p)).toThrow(/수치|유효/);
});

test('checks string, array, nesting, enum and count bounds', () => {
  const p = project();
  p.content.memo = 'x'.repeat(4001);
  expect(() => validateProject(p)).toThrow(/문자열/);
  const data = project();
  data.content.snapshot = { ...archive, sql: { diagnostics: Array.from({ length: 65 }, () => ({ name: 'SQL001', count: 1 })) } };
  expect(() => validateProject(data)).toThrow(/배열/);
  const deep = parseProjectJson('{"nest":'.repeat(20) + '0' + '}'.repeat(20));
  expect(() => validateProject(deep)).toThrow(/깊/);
  const conditions = { ...project().content.measurements.conditions, execution: 'maybe' };
  expect(() => validateProject({ ...project(), content: { ...project().content,
    measurements: { ...project().content.measurements, conditions } } })).toThrow(/선택값/);
  const negative = makeProject(draft, identity, { ...archive, sql: { diagnostics: [{ name: 'SQL001', count: -1 }] } }, updatedAt);
  expect(() => validateProject(negative)).toThrow(/수치/);
});

test.each(['__proto__', 'constructor', 'prototype'])('rejects dangerous key %s in parsed JSON without polluting objects', key => {
  const raw = JSON.stringify(project()).replace('"purpose":', '"' + key + '":{"polluted":true},"purpose":');
  expect(() => validateProject(parseProjectJson(raw))).toThrow(/허용되지/);
  expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
});

test('rejects malformed and overflowing JSON, unsupported files and over-limit files before reading them', async () => {
  await expect(readProject(fakeFile('{malformed'))).rejects.toThrow(/문법/);
  const overflowing = JSON.stringify(project()).replace('"canonical":125', '"canonical":1e309');
  await expect(readProject(fakeFile(overflowing))).rejects.toThrow(/수치/);
  await expect(readProject(fakeFile(JSON.stringify(project()), 'test.json'))).rejects.toThrow(/sqltuning/);
  await expect(readProject(fakeFile(' '.repeat(maxProjectBytes + 1)))).rejects.toThrow(/128 KiB/);
  const bytes = new Uint8Array([0xff]);
  const badEncoding = new File([bytes], 'bad.sqltuning.json');
  Object.defineProperty(badEncoding, 'arrayBuffer', { value: () => Promise.resolve(bytes.buffer) });
  await expect(readProject(badEncoding)).rejects.toThrow(/UTF-8/);
});

test('reads at the byte limit and keeps only explicit non-sensitive analysis fields', async () => {
  const marker = 'PRIVATE_SQL_XML_PATH';
  const sql: AnalysisResult = { parseSucceeded: true, parseErrors: [], disclaimer: marker, findings: [{
    ruleId: 'SQL002', severity: 'warning', title: marker, message: marker, suggestion: marker, verification: marker,
    requiresExecutionPlan: true, startLine: 1, startColumn: 1, endLine: 1, endColumn: 2,
    improvement: { suggestionType: 'conditional-sql', candidateSql: marker, preconditions: [marker],
      verificationSteps: [marker], semanticRisks: [marker], confidence: 'high', isPerformanceMeasured: false },
  }] };
  const plan = { planInformation: { runtimeStatus: 'present' }, statements: [{ operators: [{ physicalOp: marker }],
    warnings: [{ kind: marker }], missingIndexes: [{ table: marker }], statementText: marker }] } as unknown as PlanResult;
  const snapshot = captureSnapshot(sql, plan, null, '0.1.0', createdAt)!;
  expect(snapshot).toMatchObject({ sql: { diagnostics: [{ name: 'SQL002', count: 1 }] },
    plan: { operators: [{ name: '기타', count: 1 }], warnings: [{ name: '기타', count: 1 }], missingIndexCount: 1 } });
  const json = JSON.stringify(makeProject(draft, identity, snapshot, updatedAt));
  expect(json).not.toContain(marker);
  const padded = json + ' '.repeat(maxProjectBytes - new TextEncoder().encode(json).length);
  expect((await readProject(fakeFile(padded))).content.snapshot).toEqual(snapshot);
});

test('exports a restored snapshot only as historical text alongside separately analyzed facts', () => {
  const imported = project();
  const text = '메모 [링크](https://example.invalid) <img src=x onerror=alert(1)>';
  imported.content.memo = text;
  const sources: ReportSources = {
    analysis: { parseSucceeded: true, findings: [], parseErrors: [], disclaimer: '' },
    plan: null, comparison: null, archive: { snapshot: imported.content.snapshot, needsSources: true },
  };
  const restored = restoreDraft(validateProject(imported));
  const report = buildReport({ ...restored, authoredAt: imported.createdAt }, sources, restored.measurements,
    evaluateMeasurements(restored.measurements), 'reconnect');
  expect(report.sections.find(section => section.title.includes('SQL 정적 분석'))?.blocks)
    .toEqual([{ kind: 'text', text: '정적 분석 완료 · SQL001~011 진단 없음' }]);
  const html = toHtml(report);
  expect(html).toContain('현재 세션에서 분석됨');
  expect(html).toContain('저장된 프로젝트 기록');
  expect(html).toContain('원본 재연결 필요');
  expect(new DOMParser().parseFromString(html, 'text/html').body.textContent).toContain(text);
  expect(html).not.toContain('<img');
  const markdown = toMarkdown(report);
  expect(markdown).toContain('이전 분석 스냅샷');
  expect(markdown).not.toContain('https:');
});

test.each([1, 2])('redacts schema names and restores only allowlisted V%i evidence', version => {
  const parsed = parseStatistics('SQL Server Execution Times:\nCPU time = 2 ms, elapsed time = 3 ms.');
  const selected = { ...draft, ssms: { source: 'ssms-selected' as const, targetConfirmed: false,
    conditions: emptyMeasurements.conditions, sides: summarizeRuns({ before: [{ id: 1, parsed,
      timeLine: parsed.times[0].start, ioLines: new Set<number>(), confirmed: true, excluded: false }], after: [] }) } };
  const sentinel = 'SCHEMA_PRIVATE_SOURCE';
  const source: import('../schema/schemaModels').SchemaSnapshot = {
    format: 'sql-tuning-lab-schema', schemaVersion: 1, capturedAt: null, sourceKind: 'catalog',
    serverEnvironment: null, databases: [],
    objects: [{ name: sentinel, database: null, schema: null, objectId: null, kind: 'table', state: 'provided',
      indexes: [], constraints: [], columns: [{ name: sentinel, columnId: null,
        type: { name: 'int', systemName: 'int', alias: false, precision: 10, scale: 0, maxLength: 4 },
        nullable: false, identity: false, computed: true, collation: null, expression: sentinel, default: null }] }],
    coverage: { objects: 'partial', columns: 'provided', indexes: 'missing', constraints: 'missing', accessMayBeLimited: true },
  };
  const schema = summarizeSchema(source,
    { diagnostics: [], candidates: [], typedReferences: 4, bindingCounts: { bound: 5, [sentinel]: 1 } },
    { reviewed: 2, unreviewed: 3, keyChecks: 2, relations: { exact: 1, 'availability-unknown': 1, [sentinel]: 1 } }, 5);
  const snapshot = captureSnapshot(null, null, null, '0.1.0', createdAt, undefined, schema)!;
  const saved = makeProject(version === 2 ? selected : draft, identity, snapshot, updatedAt);
  expect(saved.schemaVersion).toBe(version);
  const serialized = JSON.stringify(saved);
  expect(serialized).not.toContain(sentinel);
  const history = validateProject(parseProjectJson(serialized)).content.snapshot!;
  expect(history.schema).toEqual(schema);
  expect(history.schema?.indexes.relations['availability-unknown']).toBe(1);
  const legacy = JSON.parse(serialized);
  delete legacy.content.snapshot.schema.indexes.relations['availability-unknown'];
  expect(validateProject(legacy).content.snapshot?.schema?.indexes.relations.exact).toBe(1);
  const document = buildReport({ ...draft, authoredAt: createdAt }, {
    analysis: null, plan: null, comparison: null, schemaSummary: schema,
    archive: { snapshot: history, needsSources: true },
  }, draft.measurements, evaluateMeasurements(draft.measurements), 'unlinked');
  for (const text of [toHtml(document), toMarkdown(document)]) {
    expect(text).toContain('오프라인 스키마 분석 요약');
    expect(text).toContain('이전 스키마 분석 요약');
    expect(text).not.toContain(sentinel);
  }
  for (const invalidSchema of [{ ...schema, objects: source.objects }, { ...schema, counts: { ...schema.counts, columns: -1 } },
    { ...schema, indexes: { ...schema.indexes, relations: { ...schema.indexes.relations, [sentinel]: 1 } } }]) {
    expect(() => validateProject({ ...saved, content: { ...saved.content, snapshot: { ...snapshot, schema: invalidSchema } } })).toThrow();
  }
});
