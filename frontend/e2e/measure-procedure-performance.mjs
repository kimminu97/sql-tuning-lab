import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpus, totalmem } from 'node:os';
import { readFile, writeFile } from 'node:fs/promises';
import { analyze, download, endpoint, payload, planInput, project, report, single, startStack, withPage } from './support.mjs';
import { enterBenchmarkSql, predicateBenchmarkInputs } from './search-predicate-workflow.mjs';
import { planWithNodes } from './plan-diagnostics-workflow.mjs';
import { indexScalePlan } from './index-workflow.mjs';

const viewport = { width: 1440, height: 900 };
const rounds = Number(process.env.SQL_TUNING_BENCH_ROUNDS ?? 5);
const warmup = Number(process.env.SQL_TUNING_BENCH_WARMUP ?? 2);
const paired = process.argv[3];
const output = process.argv[2];
if (!output) throw new Error('Provide a local JSON output path.');
const baselineOnly = process.env.SQL_TUNING_BENCH_BASELINE === '1';
const panel = page => page.getByRole('region', { name: '프로시저 구조 분석' });
const button = (region, name) => region.getByRole('button', { name, exact: true });
const retain = ms => Math.round(ms * 100) / 100;
const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function sample(label, statements, objectCount, batches, extraJoins = 1) {
  const body = i => {
    if (i % 13 === 0)
      return 'WITH q AS (SELECT a.Id FROM dbo.Src0 a) UPDATE #q SET Id = x.Id FROM #q t JOIN q x ON x.Id=t.Id;';
    const joins = Array.from({ length: extraJoins }, (_entry, j) =>
      ' JOIN dbo.Src' + ((i + j) % objectCount) + ' s' + j + ' ON s' + j + '.Id = a.Id').join('');
    const select = 'SELECT a.Id FROM dbo.Src' + (i % objectCount) + ' a' + joins + ' WHERE EXISTS' +
      ' (SELECT 1 FROM #q q WHERE q.Id = a.Id);';
    if (i % 17 === 0) return 'WHILE 1=0 BEGIN IF 1=1 ' + select + ' BREAK; END;';
    return i % 5 === 0 ? 'INSERT INTO #q ' + select : select;
  };
  const sql = Array.from({ length: batches }, (_, batch) =>
    'CREATE PROC dbo.P' + batch + ' AS BEGIN\nCREATE TABLE #q(Id int);\n' +
    (statements >= 50 ? 'CREATE TABLE #buffer(Id int);\n' : '') +
    Array.from({ length: Math.floor((statements + batches - 1 - batch) / batches) }, (_, i) => body(i + batch)).join('\n') +
    '\nIF 1=1 SELECT Id FROM #q; ELSE SELECT Id FROM dbo.Src0;\nEND;').join('\nGO\n');
  return { label, sql };
}
const samples = [
  sample('small', 5, 4, 1), sample('medium', 37, 18, 1, 2), sample('large', 314, 65, 3, 3),
  sample('near-limit', 405, 95, 4, 9),
];
const nearly = samples.at(-1);
assert.ok(nearly.sql.length < 200000);
nearly.sql += '\n/*' + ' sample'.repeat(Math.floor((199900 - nearly.sql.length) / 7) - 1) + '*/';

// Pass these files to the local parser benchmark with SQL_TUNING_STRUCTURE_INPUTS_DIR to use identical text.
if (process.env.SQL_TUNING_STRUCTURE_INPUTS_DIR) {
  const directory = process.env.SQL_TUNING_STRUCTURE_INPUTS_DIR;
  await Promise.all(samples.map(({ label, sql }) => writeFile(directory + '/' + label + '.sql', sql)));
}

async function measure(page, action, ready) {
  const started = performance.now();
  await action();
  if (ready) await ready();
  await page.evaluate(settle);
  return retain(performance.now() - started);
}

async function analyzeInput(page, sql, expectedCount) {
  await enterBenchmarkSql(page, sql);
  const response = page.waitForResponse(endpoint('/api/analyze'));
  const started = performance.now();
  await analyze(page);
  const received = await response;
  assert.equal(received.status(), 200);
  const headers = performance.now();
  const raw = await received.text();
  const textReady = performance.now();
  const json = JSON.parse(raw);
  assert.equal(json.parseSucceeded, true);
  if (expectedCount !== undefined)
    assert.equal(json.findings.length, expectedCount);
  const analysis = page.locator('#analysis-heading').locator('..').locator('..');
  await analysis.getByText('검토 항목 ' + json.findings.length + '개', { exact: true }).waitFor();
  await page.evaluate(settle);
  const { structure, rewrites: _rewrites, ...legacy } = json;
  return { structure, timings: { analyze: retain(performance.now() - started), headers: retain(headers - started),
    transferAndRead: retain(textReady - headers), bytes: Buffer.byteLength(raw), legacyHash: hash(legacy) } };
}

function stats(rows) {
  return Object.fromEntries(Object.keys(rows[0] ?? {}).flatMap(key => {
    const values = rows.map(row => row[key]).filter(Number.isFinite).sort((a, b) => a - b);
    if (!values.length) return [];
    const middle = Math.floor(values.length / 2);
    return [[key, { median: retain(values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2),
      min: values[0], max: values.at(-1), n: values.length }]];
  }));
}

async function collectStructure(page, { label, sql }) {
  const rows = [];
  let shape;
  for (let round = 0; round < warmup + rounds; round++) {
    const { structure, timings } = await analyzeInput(page, sql);
    assert.ok(structure);
    const count = structure.statements.length;
    const model = panel(page);
    const full = () => model.getByRole('list', { name: '구조 문장 목록' }).getByRole('button');
    const first = await measure(page, () => model.locator('#procedure-heading').click(), () => full().first().waitFor());
    assert.equal(await full().count(), Math.min(count, 25));
    const select = await measure(page, () => full().first().press('Enter'),
      () => page.locator('.monaco-editor .selected-text').first().waitFor());
    if (count > 25) timings.page = await measure(page, () => button(model, '다음 페이지').press('Enter'),
      () => model.getByText(new RegExp('26.* / ' + count)).waitFor());
    await button(model, '객체 및 임시 객체').click();
    const filter = await measure(page, () => model.getByLabel('객체 유형').selectOption('local-temp'));
    await button(model, '데이터 흐름').click();
    const rendered = model.getByText('관계 그래프 열기', { exact: true });
    if (!await rendered.count()) {
      const fallback = model.getByText(/한도|2,500개를 넘습니다/);
      await fallback.waitFor();
      // The procedure definition itself has no edges, so pick a referenced statement to render a focused graph.
      await button(model, '문장 목록').click();
      const candidate = structure.statements.find(item => item.kind === 'CreateTableStatement');
      await button(model, '문장 ' + candidate.lexicalOrder + ' · CREATE TABLE').click();
      await button(model, '데이터 흐름').click();
      timings.fallback = await measure(page, () => model.getByLabel('관계 범위').selectOption(candidate.key),
        () => rendered.waitFor());
    }
    timings.graph = await measure(page, () => rendered.click(), () => model.locator('.structure-graph-node').first().waitFor());
    const preview = report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
    const reportMs = await measure(page, () => button(report(page), '보고서 미리보기').click(),
      () => preview.getByRole('table', { name: '프로시저 구조 요약', exact: true }).waitFor());
    await button(report(page), '미리보기 닫기').click();
    const local = project(page);
    await button(local, '프로젝트 저장').click();
    await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
    const saveAt = performance.now();
    const { bytes } = await download(page, button(local, '프로젝트 JSON 다운로드'), /\.sqltuning\.json$/);
    const saved = JSON.parse(bytes.toString());
    assert.equal(saved.content.snapshot.sql.structure.statementCount, count);
    if (round >= warmup) rows.push({ ...timings, first, select, filter, report: reportMs,
      json: retain(performance.now() - saveAt), jsonBytes: bytes.length });
    shape = { chars: sql.length, statements: count, objects: structure.objects.length, edges: structure.edges.length,
      reviews: structure.reviews.length, references: structure.references.length };
  }
  return { label, shape, results: stats(rows) };
}

async function planUpload(page, file, ready) {
  const received = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
  await planInput(page).setInputFiles(file);
  assert.equal((await received).status(), 200);
  await ready();
}

async function commonWorkflow(page) {
  const input = predicateBenchmarkInputs().at(-1).sql;
  const rows = [];
  let legacyHash;
  for (let round = 0; round < warmup + rounds; round++) {
    const analysis = await analyzeInput(page, input, 1088);
    if (legacyHash) assert.equal(legacyHash, analysis.timings.legacyHash);
    legacyHash = analysis.timings.legacyHash;
    const plan = single(page);
    const diagnostics = plan.getByRole('region', { name: '계획 진단', exact: true });
    const planMs = await measure(page, () => planUpload(page, payload('dense.sqlplan', planWithNodes(500, 'many')), () =>
      diagnostics.getByText('PLAN001 1000건 · PLAN002 500건 · PLAN003 500건', { exact: true }).waitFor()));
    await planUpload(page, payload('index.sqlplan', indexScalePlan(500, 500, 5)), () =>
      plan.getByText('index.sqlplan 분석이 완료되었습니다.', { exact: true }).waitFor());
    const index = await measure(page, () => plan.getByText('인덱스 설계 분석', { exact: true }).click(),
      () => plan.getByText(/원본 제안 500개 · XML 그룹 5개/).waitFor());
    await planUpload(page, payload('graph.sqlplan', indexScalePlan(0, 500, 1)), () =>
      plan.getByText('graph.sqlplan 분석이 완료되었습니다.', { exact: true }).waitFor());
    const graph = await measure(page, () => button(plan, '그래프 보기').click(),
      () => plan.getByRole('group', { name: '연산자 그래프' }).waitFor());
    if (round >= warmup) rows.push({ ...analysis.timings, plan: planMs, index, graph });
  }
  return { chars: input.length, legacyHash, results: stats(rows) };
}

const stack = await startStack();
try {
  const common = await withPage(stack, commonWorkflow, viewport);
  const report = { chrome: stack.browser.version(), processor: cpus()[0]?.model, memoryBytes: totalmem(), viewport,
    warmup, rounds, common, procedure: [] };
  if (paired) {
    const baseline = JSON.parse(await readFile(paired, 'utf8'));
    assert.equal(common.legacyHash, baseline.common.legacyHash, 'legacy diagnostic, ranges, guidance and suggestions');
  }
  if (!baselineOnly)
    for (const sample of samples) report.procedure.push(await withPage(stack, page => collectStructure(page, sample), viewport));
  assert.doesNotMatch(stack.apiLog(), /CREATE PROC dbo\.P|SELECT a\.Id FROM dbo\.Src/);
  await writeFile(output, JSON.stringify(report, null, 2));
  console.info(JSON.stringify(report));
} finally {
  await stack.stop();
}
