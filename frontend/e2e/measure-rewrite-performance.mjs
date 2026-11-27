import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { cpus, totalmem } from 'node:os';
import { analyze, endpoint, report, startStack, withPage } from './support.mjs';
import { enterBenchmarkSql, predicateBenchmarkInputs } from './search-predicate-workflow.mjs';

const [output, nearLimit] = process.argv.slice(2);
if (!output || !nearLimit) throw new Error('Provide summary JSON and 11-B near-limit SQL paths.');
const warmup = Number(process.env.SQL_TUNING_BENCH_WARMUP ?? 3);
const rounds = Number(process.env.SQL_TUNING_BENCH_ROUNDS ?? 10);
const viewport = { width: 1440, height: 900 };
const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const tick = () => performance.now();
const dense = predicateBenchmarkInputs().at(-1).sql;
const dates = count => Array.from({ length: count }, (_, i) =>
  "SELECT Id FROM dbo.Sample WHERE CAST(D AS date)='20261126' AND Id=" + i + ';').join('\n');
const nullable = count => Array.from({ length: count }, (_, i) =>
  'SELECT Id FROM dbo.Sample WHERE ISNULL(Id,0)=0 AND K=' + i + ';').join('\n');
const held = Array.from({ length: 150 }, () => "SELECT Id FROM dbo.Sample WHERE CAST(D AS date)='99991231';").join('\n');
const complex = 'CREATE PROC dbo.Bench AS BEGIN\nCREATE TABLE #T (Id int);\n' +
  Array.from({ length: 80 }, (_, i) => 'IF 1=1 UPDATE #T SET Id=' + i + '; SELECT * FROM #T WHERE ISNULL(Id,0)=0;').join('\n') + '\nEND;';
const samples = [
  ['one', dates(1)], ['hundred', dates(100)], ['legacy-1088', dense], ['dates', dates(500)],
  ['nullable', nullable(500)], ['held', held], ['procedure', complex], ['near-limit', await readFile(nearLimit, 'utf8')],
];
const region = page => page.getByRole('region', { name: '분석 결과', exact: true });

function stats(rows) {
  return Object.fromEntries(Object.keys(rows[0] ?? {}).flatMap(key => {
    const values = rows.map(row => row[key]).filter(Number.isFinite).sort((a, b) => a - b);
    if (!values.length) return [];
    const mid = Math.floor(values.length / 2);
    const round = value => Number(value.toFixed(2));
    return [[key, { median: round(values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2),
      min: round(values[0]), max: round(values.at(-1)), n: values.length }]];
  }));
}

async function post(api, suffix, values) {
  const started = tick();
  const response = await fetch(api + '/api/analyze' + suffix, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dialect: 'tsql', ...values }) });
  const raw = await response.text();
  const ms = tick() - started;
  assert.equal(response.status, 200);
  return { value: JSON.parse(raw), bytes: Buffer.byteLength(raw), ms };
}

async function compareStructure(api) {
  const cases = [['default', {}], ['false', { includeStructure: false }], ['true', { includeStructure: true }],
    ['rewrites', { includeStructure: true, includeRewrites: true }]];
  const data = new Map(cases.map(([key]) => [key, []]));
  for (let i = 0; i < warmup + rounds; i++) {
    const offset = i % cases.length;
    const ordered = [...cases.slice(offset), ...cases.slice(0, offset)];
    for (const [name, options] of ordered) {
      const result = await post(api, '', { sql: dense, ...options });
      assert.equal(result.value.findings.length, 1088);
      assert.equal(!!result.value.structure, options.includeStructure === true);
      assert.equal(!!result.value.rewrites, options.includeRewrites === true);
      if (i >= warmup) data.get(name).push({ bytes: result.bytes, roundTrip: result.ms });
    }
  }
  assert.equal(data.get('default')[0].bytes, data.get('false')[0].bytes);
  return Object.fromEntries(Array.from(data, ([name, rows]) => [name, stats(rows)]));
}

async function measureSample(page, [name, sql]) {
  const rows = [];
  let model;
  for (let i = 0; i < warmup + rounds; i++) {
    await enterBenchmarkSql(page, sql);
    const posted = page.waitForResponse(endpoint('/api/analyze'));
    const start = tick();
    await analyze(page);
    const result = await posted;
    const body = await result.text();
    model = JSON.parse(body);
    assert.equal(model.parseSucceeded, true, name);
    assert.ok(model.rewrites);
    const panel = region(page);
    await panel.locator('.count').filter({ hasText: '검토 항목 ' + model.findings.length + '개' }).waitFor();
    await page.evaluate(settle);
    const sample = { initial: tick() - start, bytes: Buffer.byteLength(body) };
    const first = model.rewrites.find(item => item.state === 'eligible');
    if (first) {
      await panel.getByLabel('개선 후보 상태').selectOption('eligible');
      const details = panel.locator('details.rewrite-details').first();
      let at = tick();
      await details.locator('summary').press('Enter');
      await details.getByRole('button', { name: '개선 SQL 생성 및 검증' }).first().waitFor();
      await page.evaluate(settle);
      sample.open = tick() - at;
      const requested = page.waitForResponse(endpoint('/api/analyze/rewrite'));
      at = tick();
      await details.getByRole('button', { name: '개선 SQL 생성 및 검증' }).first().press('Enter');
      const response = await requested;
      const previewText = await response.text();
      sample.generateValidateApi = tick() - at;
      const preview = JSON.parse(previewText);
      assert.equal(preview.validation, 'passed', name);
      const candidate = details.locator('.rewrite-diff ins');
      await candidate.waitFor();
      await page.evaluate(settle);
      sample.diffWithRequest = tick() - at;
      sample.generatedBytes = Buffer.byteLength(previewText);
      at = tick();
      await details.getByRole('button', { name: /^(개선 조건식|분기 초안) 복사$/ }).click();
      await page.waitForFunction(expected => navigator.clipboard.readText().then(value => value.replaceAll('\r\n', '\n') === expected),
        preview.candidateSql);
      sample.copy = tick() - at;
      at = tick();
      await details.getByRole('button', { name: '변경 범위로 이동' }).first().press('Enter');
      await page.locator('.monaco-editor .selected-text').first().waitFor();
      await page.evaluate(settle);
      sample.locate = tick() - at;
    }
    const started = tick();
    const output = report(page);
    await output.getByRole('button', { name: '보고서 미리보기', exact: true }).click();
    await output.getByRole('table', { name: '개선 SQL 후보 요약', exact: true }).waitFor();
    await page.evaluate(settle);
    sample.report = tick() - started;
    await output.getByRole('button', { name: '미리보기 닫기', exact: true }).click();
    if (i >= warmup) rows.push(sample);
  }
  return { name, chars: sql.length, diagnostics: model.findings.length, statements: model.structure?.statements.length,
    eligible: model.rewrites.filter(item => item.state === 'eligible').length,
    held: model.rewrites.filter(item => item.state === 'held').length, results: stats(rows) };
}

const stack = await startStack();
try {
  const modes = await compareStructure(stack.api);
  const measured = [];
  for (const sample of samples) {
    const result = await withPage(stack, page => measureSample(page, sample), viewport);
    measured.push(result);
    console.info(result.name + ' ' + result.diagnostics + ' diagnostics ' + result.results.initial.median + ' ms');
  }
  assert.doesNotMatch(stack.apiLog(), /CREATE PROC dbo.Bench|SELECT Id FROM dbo.Sample WHERE CAST/);
  await writeFile(output, JSON.stringify({ chrome: stack.browser.version(), processor: cpus()[0]?.model, memoryBytes: totalmem(),
    viewport, warmup, rounds, modes, samples: measured }, null, 2));
} finally { await stack.stop(); }
