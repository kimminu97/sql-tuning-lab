import assert from 'node:assert/strict';
import { cpus } from 'node:os';
import { writeFile } from 'node:fs/promises';
import { analyze, endpoint, enterSql, payload, report, startStack, withPage } from './support.mjs';
import { applyDdl, openSchema, schemaPanel } from './schema-workflow.mjs';

const [output] = process.argv.slice(2);
if (!output) throw new Error('Provide a local JSON output path.');
const warmup = Number(process.env.SQL_TUNING_BENCH_WARMUP ?? 3);
const rounds = Number(process.env.SQL_TUNING_BENCH_ROUNDS ?? 10);
const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const toMs = value => Number(value.toFixed(2));
const detail = [
  ['Id', 'int', 4, false], ['K', 'int', 4, false], ['Memo', 'nvarchar', 80, true],
  ['Total', 'decimal', 9, true], ['D', 'date', 3, true],
];
const sqlFor = i => 'SELECT Id FROM [' + (i % 2 === 0 ? 'SchemaBenchA' : 'SchemaBenchB') +
  '].dbo.T' + String(i).padStart(4, '0') + ' WHERE ISNULL(K,0)=0;';
const source = sqlFor(0);
const proposal = { database: 'SchemaBenchA', schema: 'dbo', table: 'T0000', build: '16.0',
  columnGroups: [{ usage: 'EQUALITY', columns: [{ name: 'K', columnId: 2 }] },
    { usage: 'INCLUDE', columns: [{ name: 'Memo', columnId: 3 }, { name: 'D', columnId: 5 }] }] };
function sample(size) {
  const db = ['SchemaBenchA', 'SchemaBenchB'];
  const statements = [];
  const objects = Array.from({ length: size }, (_, i) => {
    const database = db[i % 2];
    const table = 'T' + String(i).padStart(4, '0');
    statements.push('USE ' + database + ';\nCREATE TABLE dbo.' + table +
      '(Id int NOT NULL, K int NOT NULL, Memo nvarchar(40) NULL, Total decimal(18,2) NULL, D date NULL, PRIMARY KEY(Id));\n' +
      'CREATE INDEX IX_K_Memo ON dbo.' + table + '(K) INCLUDE(Memo);\n' +
      'CREATE INDEX IX_K_Total ON dbo.' + table + '(K,D DESC) INCLUDE(Total);');
    const cols = detail.map(([name, type, maxLength, nullable], j) => ({ name, columnId: j + 1, nullable,
      identity: false, computed: false, collation: type === 'nvarchar' ? 'Latin1_General_100_CI_AS' : null, expression: null,
      default: null, type: { name: type, systemName: type, alias: false, maxLength,
        precision: type === 'decimal' ? 18 : null, scale: type === 'decimal' ? 2 : null } }));
    const key = (name, keyOrdinal, descending = false) => ({ name, keyOrdinal, descending, included: false });
    const include = name => ({ name, keyOrdinal: 0, descending: null, included: true });
    const idx = (name, indexId, columns) => ({ name, indexId, columns, kind: 'nonclustered', unique: false,
      primaryKey: false, uniqueConstraint: false, filtered: false, filter: null, disabled: false, hypothetical: false });
    return { database, schema: 'dbo', name: table, kind: 'table', objectId: i + 1, columns: cols,
      indexes: [idx('IX_K_Memo', 2, [key('K', 1), include('Memo')]),
        idx('IX_K_Total', 3, [key('K', 1), key('D', 2, true), include('Total')])],
      constraints: [{ name: null, kind: 'primary-key', columns: ['Id'], definition: null, disabled: null, notTrusted: null, indexId: null }] };
  });
  const data = { format: 'sql-tuning-lab-schema', schemaVersion: 1, sourceKind: 'catalog', capturedAt: null,
    serverEnvironment: { productVersion: '16.0.1000.6', productMajorVersion: 16, engineEdition: 3 },
    databases: db.map(name => ({ name, collation: 'Latin1_General_100_CI_AS', compatibilityLevel: 160, oppo: null })),
    objects, coverage: { objects: 'provided', columns: 'provided', indexes: 'partial', constraints: 'partial', accessMayBeLimited: false } };
  return { ddl: statements.join('\n'), json: JSON.stringify(data),
    probe: Array.from({ length: Math.min(size, 60) }, (_, i) => sqlFor(i)).join('\n') };
}
function stats(rows) {
  return Object.fromEntries(Object.keys(rows[0]).flatMap(key => {
    const values = rows.map(row => row[key]).filter(Number.isFinite).sort((a, b) => a - b);
    if (!values.length) return [];
    const middle = Math.floor(values.length / 2);
    return [[key, { median: toMs((values[middle] + values[Math.floor((values.length - 1) / 2)]) / 2),
      min: toMs(values[0]), max: toMs(values.at(-1)), n: values.length }]];
  }));
}
async function call(stack, route, model) {
  const body = JSON.stringify(model);
  const start = performance.now();
  const response = await fetch(new URL(route, stack.api), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  const bytes = Buffer.from(await response.arrayBuffer());
  const duration = performance.now() - start;
  const timing = Object.fromEntries((response.headers.get('server-timing') ?? '').split(',').filter(Boolean)
    .map(segment => segment.trim().split(';dur=')).map(([key, value]) => [key, Number(value)]));
  assert.equal(response.status, 200, bytes.toString().slice(0, 250));
  return { data: JSON.parse(bytes), duration, bytes: bytes.length, timing };
}
async function measure(page, action, ready) {
  const start = performance.now();
  await action();
  await ready?.();
  await page.evaluate(settle);
  return performance.now() - start;
}
async function browser(stack, input, size) {
  return withPage(stack, async page => {
    await openSchema(page);
    await enterSql(page, source);
    await analyze(page);
    await page.locator('.rewrite-details > summary').press('Enter');
    const metrics = [];
    const panel = schemaPanel(page);
    const toggle = panel.locator(':scope > summary');
    const catalog = panel.locator('.schema-catalog');
    const jsonFile = payload('catalog.sqlschema.json', input.json, 'application/json');
    const ddlFile = payload('schema.sql', input.ddl, 'text/plain');
    const upload = file => panel.getByLabel('스키마 파일 적용').setInputFiles(file);
    const summary = page.getByRole('heading', { name: '오프라인 스키마 분석 요약' });
    const candidate = page.getByRole('region', { name: 'ISNULL 정수 비교' });
    const filter = panel.getByRole('searchbox', { name: '객체 검색' });
    const list = panel.getByRole('list', { name: '스키마 객체' });
    for (let round = 0; round < warmup + rounds; round++) {
      const first = await measure(page, () => upload(ddlFile), () => catalog.getByText(new RegExp('DDL · DB 2개 · 객체 ' + size + '개')).waitFor());
      const replace = await measure(page, () => upload(jsonFile), () => catalog.getByText(new RegExp('카탈로그 JSON · DB 2개 · 객체 ' + size + '개')).waitFor());
      assert.equal(await list.getByRole('button').count(), Math.min(size, 25));
      await toggle.press('Enter');
      const reveal = await measure(page, () => toggle.press('Enter'), () => list.waitFor());
      const next = panel.getByRole('button', { name: '다음 객체' });
      const pageMs = size > 25 ? await measure(page, () => next.press('Enter'),
        () => panel.getByText('26–50 / ' + size, { exact: true }).waitFor()) : null;
      const filterMs = await measure(page, () => filter.fill('T0000'),
        () => list.getByRole('button', { name: /T0000$/ }).waitFor());
      const detailMs = await measure(page, () => list.getByRole('button', { name: /T0000$/ }).press('Enter'),
        () => panel.locator('.schema-object').getByRole('heading', { name: '컬럼', exact: true }).waitFor());
      const generated = await measure(page, () => candidate.getByRole('button', { name: '개선 SQL 생성 및 검증' }).press('Enter'),
        () => candidate.getByRole('button', { name: '개선 조건식 복사' }).waitFor());
      const preview = await measure(page, () => report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click(),
        () => summary.waitFor());
      await report(page).getByRole('button', { name: '미리보기 닫기' }).click();
      await panel.getByRole('button', { name: '스키마 제거' }).press('Enter');
      if (round >= warmup) metrics.push({ first, replace, reveal, page: pageMs, filter: filterMs, detail: detailMs, generated, preview });
    }
    return stats(metrics);
  });
}

const stack = await startStack();
try {
  const results = [];
  for (const size of [10, 100, 500, 1000]) {
    const input = sample(size);
    const rows = [];
    for (let round = 0; round < warmup + rounds; round++) {
      const ddl = await call(stack, '/api/schema/import', { kind: 'ddl', text: input.ddl });
      const json = await call(stack, '/api/schema/import', { kind: 'json', text: input.json });
      assert.equal(ddl.data.snapshot.objects.length, size);
      assert.equal(json.data.snapshot.objects.length, size);
      const schema = { snapshot: json.data.snapshot, database: 'SchemaBenchA', defaultSchema: 'dbo', planConfirmed: true };
      const assessment = await call(stack, '/api/schema/evaluate', { sql: input.probe, schema });
      const one = await call(stack, '/api/schema/evaluate', { sql: source, schema });
      const { pattern, sourceStart, sourceLength } = one.data.candidates[0];
      const rewrite = await call(stack, '/api/analyze/rewrite', { sql: source, dialect: 'tsql', schema, pattern, sourceStart, sourceLength });
      const index = await call(stack, '/api/schema/index', { schema, proposal, generate: true });
      assert.equal(rewrite.data.validation, 'passed');
      assert.equal(index.data.keyBytes, 4);
      assert.ok(index.data.draft?.sql);
      if (round >= warmup) rows.push({ ddl: ddl.duration, ddlParse: ddl.timing.parse, ddlNormalize: ddl.timing.normalize,
        ddlBytes: ddl.bytes, json: json.duration, jsonParse: json.timing.parse, jsonNormalize: json.timing.normalize, jsonBytes: json.bytes,
        sql: assessment.duration, sqlBytes: assessment.bytes, objectIndex: assessment.timing['object-index'],
        binding: assessment.timing.binding, prerequisites: assessment.timing.prerequisites, single: one.duration,
        index: index.duration, indexReview: index.timing['index-review'], indexBytes: index.bytes, rewrite: rewrite.duration, rewriteBytes: rewrite.bytes });
    }
    const result = { size, inputBytes: { ddl: Buffer.byteLength(input.ddl), json: Buffer.byteLength(input.json) },
      api: stats(rows), chrome: await browser(stack, input, size) };
    results.push(result);
    console.info(JSON.stringify(result));
  }
  await writeFile(output, JSON.stringify({ warmup, rounds, chrome: stack.browser.version(), processor: cpus()[0]?.model, results }, null, 2));
} finally {
  await stack.stop();
}
