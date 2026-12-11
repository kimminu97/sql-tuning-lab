import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'vite';
import { analyze, download, endpoint, enterSql, fixture, graph, payload, planInput, project, report, runSql, single,
  startStack, uploadPair, withPage } from './support.mjs';
import { applyDdl } from './schema-workflow.mjs';
import { openTuning } from './integrated-workflow.mjs';
import { indexScalePlan } from './index-workflow.mjs';
import { planWithNodes } from './plan-diagnostics-workflow.mjs';
import { confirmScope, selectRun } from './correlation-workflow.mjs';

const resultFile = process.argv[2];
if (!resultFile) throw new Error('Specify the local performance output file.');
const baseline = process.argv.includes('--baseline');
const fullOnly = process.argv.includes('--full-input-only');
const modelOnly = process.argv.includes('--model-only');
const uiOnly = process.argv.includes('--ui-only');
const rounds = Number(process.env.SQL_TUNING_BENCH_ROUNDS ?? 10);
const warmup = Number(process.env.SQL_TUNING_BENCH_WARMUP ?? 3);
const settle = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
const fmt = n => Number(n.toFixed(2));
const heap = () => performance.memory?.usedJSHeapSize ?? null;
const stats = (rows) => Object.fromEntries([...new Set(rows.flatMap(row => Object.keys(row)))].flatMap(key => {
  const values = rows.map(row => row[key]).filter(Number.isFinite).sort((a, b) => a - b);
  if (!values.length) return [];
  const mean = values.reduce((total, value) => total + value, 0) / values.length;
  return [[key, { n: values.length, median: fmt((values[Math.floor(values.length / 2)] + values[Math.floor((values.length - 1) / 2)]) / 2),
    min: fmt(values[0]), max: fmt(values.at(-1)), mean: fmt(mean),
    p95: fmt(values[Math.ceil(values.length * .95) - 1]),
    deviation: fmt(Math.sqrt(values.reduce((total, value) => total + (value - mean) ** 2, 0) / values.length)) }]];
}));
const sql = Array.from({ length: 1088 }, (_, i) => 'SELECT * FROM dbo.SampleT WHERE Id=' + i + ';').join('\n');
const procedure = ['CREATE PROCEDURE dbo.BenchmarkProc AS BEGIN',
  ...Array.from({ length: 520 }, (_, i) => 'SELECT Id FROM dbo.SampleT WHERE Id=' + i + ';'), 'END;'].join('\n');
const candidates = Array.from({ length: 120 }, () =>
  'SELECT A.Id FROM dbo.SampleT AS A WHERE YEAR(A.D) = 2026 AND MONTH(A.D) = 12 AND ISNULL(A.K, 0) = 0;').join('\n');
const schemaText = size => 'USE DemoLab;\nCREATE TABLE dbo.SampleT(Id int NOT NULL, D datetime2 NOT NULL, K int NULL);\n' +
  Array.from({ length: size - 1 }, (_, i) => 'CREATE TABLE dbo.Sample' + i + ' (Id int NOT NULL, D datetime2, K int NULL);').join('\n');
const dense = planWithNodes(500, 'many');
const indexes = indexScalePlan(500, 500, 5);
const target = page => page.locator('.integrated-panel');

async function request(stack, path, body, contentType = 'application/json') {
  const begin = performance.now();
  const response = await fetch(stack.api + path, { method: 'POST', headers: { 'Content-Type': contentType },
    body: contentType === 'application/json' ? JSON.stringify(body) : body, signal: AbortSignal.timeout(30_000) });
  assert.equal(response.status, 200, path);
  const text = await response.text();
  return { value: JSON.parse(text), bytes: Buffer.byteLength(text), elapsed: performance.now() - begin };
}
const analyzeSql = (stack, source) => request(stack, '/api/analyze', { sql: source, dialect: 'tsql', includeStructure: true, includeRewrites: true });
const readPlan = (stack, xml) => request(stack, '/api/execution-plan/analyze', xml, 'application/xml');

async function inChrome(stack) {
  const rows = [];
  let contentHash;
  let planHash;
  let sizes;
  for (let round = 0; round < warmup + rounds; round++) {
    const result = await withPage(stack, async page => {
      await enterSql(page, sql);
      const response = page.waitForResponse(endpoint('/api/analyze'));
      let start = performance.now();
      await analyze(page);
      const received = await response;
      assert.equal(received.status(), 200);
      await page.getByText('검토 항목 1088개', { exact: true }).waitFor();
      await page.evaluate(settle);
      const sqlUi = performance.now() - start;
      const sqlRaw = await received.text();
      contentHash = createHash('sha256').update(sqlRaw).digest('hex');

      const planResponse = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
      start = performance.now();
      await planInput(page).setInputFiles(payload('integrated-dense.sqlplan', dense));
      assert.equal((await planResponse).status(), 200);
      await single(page).getByText('integrated-dense.sqlplan 분석이 완료되었습니다.', { exact: true }).waitFor();
      await page.evaluate(settle);
      const planUi = performance.now() - start;
      const planText = await (await planResponse).text();
      planHash = createHash('sha256').update(planText).digest('hex');
      const planBytes = Buffer.byteLength(planText);
      const operatorModes = single(page).getByRole('group', { name: '연산자 보기', exact: true });
      start = performance.now();
      await operatorModes.getByRole('button', { name: '그래프 보기', exact: true }).press('Enter');
      await graph(single(page)).waitFor();
      await page.evaluate(settle);
      const graphUi = performance.now() - start;
      await operatorModes.getByRole('button', { name: '목록 보기', exact: true }).press('Enter');
      const result = { sqlUi, planUi, graphUi, sqlBytes: Buffer.byteLength(sqlRaw), planBytes, heapBefore: await page.evaluate(heap) };

      if (!baseline) {
        const pane = target(page);
        if (await pane.getAttribute('open') !== null) await pane.locator(':scope > summary').press('Enter');
        const elapsed = async (run, check) => {
          const tick = performance.now();
          await run();
          await check?.();
          await page.evaluate(settle);
          return performance.now() - tick;
        };
        result.first = await elapsed(() => openTuning(page), () => pane.getByLabel('종합 분석 전체 집계').waitFor());
        result.analyzeAndOpen = sqlUi + planUi + result.first;
        assert.equal(await pane.getByRole('list', { name: '종합 검토 목록' }).getByRole('button').count(), 25);
        result.domFirst = await pane.evaluate(el => el.querySelectorAll('*').length);
        result.heapOpened = await page.evaluate(heap);
        result.page = await elapsed(() => pane.getByRole('button', { name: '다음 검토 페이지' }).press('Enter'),
          () => pane.getByText(/^26–50/).waitFor());
        result.filter = await elapsed(() => pane.getByLabel('검토 유형').selectOption('predicate'));
        await pane.getByLabel('검토 유형').selectOption('');
        result.details = await elapsed(() => pane.getByRole('list', { name: '종합 검토 목록' }).getByRole('button').first().press('Enter'),
          () => pane.getByRole('region', { name: '종합 검토 상세' }).waitFor());
        const link = pane.getByRole('button', { name: '해당 계획 범위로 이동', exact: true }).first();
        result.navigation = await elapsed(() => link.press('Enter'), () => graph(single(page)).waitFor());
        const preview = report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
        result.report = await elapsed(() => report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click(),
          () => preview.getByRole('heading', { name: '종합 튜닝 분석', exact: true }).waitFor());
        await report(page).getByRole('button', { name: '미리보기 닫기', exact: true }).click();
        const local = project(page);
        await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
        await local.getByRole('checkbox', { name: '분석 요약 스냅샷 포함' }).check();
        await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
        start = performance.now();
        const file = await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
        result.project = performance.now() - start;
        result.projectBytes = file.bytes.length;
        result.dom = await pane.evaluate(el => el.querySelectorAll('*').length);
        // JS heap is a whole-page, coarse Chrome observation.
        result.heap = await page.evaluate(heap);
        await pane.locator(':scope > summary').press('Enter');
      }
      sizes = { sqlFindings: JSON.parse(sqlRaw).findings.length, planOperatorCount: 500,
        planFindings: JSON.parse(planText).statements.reduce((total, row) => total + row.diagnostics.length, 0) };
      assert.equal(sizes.sqlFindings, 1088);
      assert.equal(sizes.planFindings, 2000);
      return result;
    });
    if (round >= warmup) rows.push(result);
    console.log('Large Chrome input', round + 1, '/', warmup + rounds, 'complete');
  }
  return { sizes, contentHash, planHash, statistics: stats(rows), samples: rows };
}

async function candidateInChrome(stack, size) {
  return withPage(stack, async page => {
    const query = 'SELECT Id FROM dbo.SampleT WHERE YEAR(D)=2026;';
    await applyDdl(page, schemaText(size));
    await enterSql(page, query);
    const sql = page.waitForResponse(endpoint('/api/analyze'));
    await analyze(page);
    await sql;
    let details;
    if (baseline) {
      details = page.locator('.finding').filter({ has: page.getByRole('button', { name: /^SQL002\b/ }) });
      await details.getByText(/^개선 SQL 검토 ·/).press('Enter');
    } else {
      await openTuning(page);
      const pane = target(page);
      await pane.getByRole('list', { name: '종합 검토 목록' }).getByRole('button', { name: /SQL002/ }).press('Enter');
      details = pane.getByRole('region', { name: '종합 검토 상세' });
      await details.getByText(/^조건부 개선 SQL ·/).press('Enter');
      await details.getByText('SQL 초안 검토 열기', { exact: true }).press('Enter');
    }
    await details.getByText('컬럼 자료형 · 충족', { exact: true }).waitFor();
    const button = details.getByRole('button', { name: '개선 SQL 생성 및 검증', exact: true });
    const copy = details.getByRole('button', { name: '개선 조건식 복사', exact: true });
    const rows = [];
    for (let round = 0; round < warmup + rounds; round++) {
      const response = page.waitForResponse(endpoint('/api/analyze/rewrite'));
      const start = performance.now();
      await button.press('Enter');
      const received = await response;
      const headers = performance.now() - start;
      const raw = await received.text();
      assert.equal(JSON.parse(raw).validation, 'passed');
      await copy.waitFor();
      await page.evaluate(settle);
      if (round >= warmup) rows.push({ generated: performance.now() - start, headers, bytes: Buffer.byteLength(raw),
        requestBytes: Buffer.byteLength(received.request().postData()) });
    }
    return { size, statistics: stats(rows), samples: rows };
  });
}

async function fullInputInChrome(stack) {
  return withPage(stack, async page => {
    const query = 'SELECT Id FROM dbo.SampleT WHERE YEAR(D)=2026;';
    const create = 'CREATE PROCEDURE dbo.BenchmarkProc AS BEGIN SELECT Id FROM dbo.SampleT; SELECT Id FROM dbo.SampleT; END;';
    await applyDdl(page, schemaText(500));
    assert.equal((await runSql(page, query + '\nGO\n' + create)).status(), 200);
    const response = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
    const plan = dense.replace('StatementText="SELECT 66"', 'StatementText="' + query + '"');
    await planInput(page).setInputFiles(payload('full-input.sqlplan', plan));
    assert.equal((await response).status(), 200);
    await single(page).getByText('full-input.sqlplan 분석이 완료되었습니다.', { exact: true }).waitFor();
    await uploadPair(page, fixture('comparison-before.sqlplan'), fixture('comparison-after.sqlplan'));
    const time = (cpu, elapsed, reads) => 'SQL Server Execution Times:\nCPU time = ' + cpu + ' ms, elapsed time = ' + elapsed +
      " ms.\nTable 'SampleT'. Scan count 1, logical reads " + reads + ', physical reads 0, read-ahead reads 3.';
    await selectRun(page, time(240, 500, 70), '전');
    await selectRun(page, time(120, 250, 100), '후');
    await confirmScope(page);

    const pane = target(page);
    const inputStatus = pane.getByLabel('종합 분석 자료 현황');
    const rows = [];
    let status, counts;
    for (let i = 0; i < warmup + rounds; i++) {
      const start = performance.now();
      await openTuning(page);
      await inputStatus.getByText('SQL · 분석 완료', { exact: true }).waitFor();
      await inputStatus.getByText('단일 실행계획 · 분석 완료', { exact: true }).waitFor();
      await inputStatus.getByText(/^전후 Showplan · (분석 완료|일부 분석)$/).waitFor();
      await inputStatus.getByText(/^SSMS 실측 · (분석 완료|일부 분석)$/).waitFor();
      await page.evaluate(settle);
      if (i >= warmup) rows.push({ first: performance.now() - start });
      status = await inputStatus.getByRole('listitem').allTextContents();
      counts = await pane.getByLabel('종합 분석 전체 집계').textContent();
      await pane.locator(':scope > summary').press('Enter');
    }
    return { status, counts, statistics: stats(rows), samples: rows };
  });
}

async function benchmarkModel(stack) {
  const modulePath = '/src/integrated/integratedAnalysis.ts';
  const referencePath = process.env.SQL_TUNING_MODEL_REFERENCE;
  const reference = referencePath ? await readFile(referencePath, 'utf8') : undefined;
  let referenceLoaded = false;
  const plugins = reference ? [{ name: 'integrated-model-reference', enforce: 'pre',
    load(id) {
      if (!id.endsWith(modulePath + '?benchmark-reference')) return;
      referenceLoaded = true;
      return reference;
    } }] : [];
  const server = await createServer({ configFile: false, plugins, server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
  try {
    const current = await server.ssrLoadModule(modulePath);
    const variants = reference ? [current, await server.ssrLoadModule(modulePath + '?benchmark-reference')] : [current];
    if (reference) assert.ok(referenceLoaded, 'Vite must load the reference source in the comparison module.');
    const loadSchema = (size) => request(stack, '/api/schema/import', { kind: 'ddl', text: schemaText(size) });
    const small = await analyzeSql(stack, 'SELECT Id FROM dbo.SampleT WHERE YEAR(D)=2026;');
    const large = await analyzeSql(stack, sql);
    const proc = await analyzeSql(stack, procedure);
    const options = await analyzeSql(stack, candidates);
    const densePlan = await readPlan(stack, dense);
    const largeIndex = await readPlan(stack, indexes);
    const workload = [
      ['small', small, null, 0], ['sql-dense-and-plan-dense', large, densePlan, 0],
      ['procedure-and-indexes-500', proc, largeIndex, 500], ['overlap-and-catalog-1000', options, largeIndex, 1000],
      ['overlap-and-catalog-1950', options, largeIndex, 1950],
    ];
    const output = [];
    for (const [label, analysis, plan, size] of workload) {
      const performanceRows = variants.map(() => []);
      let counts;
      const fingerprints = [];
      for (let i = 0; i < warmup + rounds; i++) {
        const imported = size ? await loadSchema(size) : undefined;
        const schema = imported ? { snapshot: imported.value.snapshot, database: 'DemoLab', defaultSchema: 'dbo', planConfirmed: false } : undefined;
        const checked = schema && (label === 'overlap-and-catalog-1000' || label === 'overlap-and-catalog-1950')
          ? await request(stack, '/api/schema/evaluate', { sql: candidates, schema }) : undefined;
        const assessments = new Map((checked?.value.candidates ?? []).map(row =>
          [row.pattern + '/' + row.sourceStart + '/' + row.sourceLength, row]));
        const input = { analysis: analysis.value, plan: plan?.value ?? null, schema: !!schema, schemaScope: schema, assessments };
        for (let offset = 0; offset < variants.length; offset++) {
          const side = (i + offset) % variants.length;
          const timings = { schemaApi: imported?.elapsed, schemaBytes: imported?.bytes, schemaEvidenceApi: checked?.elapsed,
            schemaEvidenceBytes: checked?.bytes };
          const start = performance.now();
          const model = variants[side].integrateTuning(input, (name, ms) => { timings[name] = ms; });
          timings.integrated = performance.now() - start;
          if (i >= warmup) performanceRows[side].push(timings);
          if (i === warmup + rounds - 1) {
            const result = {
              counts: model.counts, editPairs: model.editPairs, itemKeys: [...model.byKey.keys()],
              items: model.items.map(item => ({ ...item, evidence: item.evidence.map(row => row.key),
                actions: item.actions.map(row => row.key) })),
              evidence: [...model.evidence],
              actions: [...model.actions].map(([key, action]) => [key, { ...action, proposal: action.proposal?.key }]),
            };
            fingerprints[side] = createHash('sha256').update(JSON.stringify(result)).digest('hex');
            counts = { ...model.counts, all: model.items.length, actions: model.actions.size, catalog: size,
              statements: analysis.value.structure?.statements?.length ?? 0, sqlBytes: analysis.bytes, planBytes: plan?.bytes,
              overlapItems: model.items.filter(item => item.related.some(edge => edge.type === 'overlap')).length };
          }
        }
      }
      for (const fingerprint of fingerprints) assert.equal(fingerprint, fingerprints[0], label);
      const [samples, referenceSamples] = performanceRows;
      output.push({ label, counts, fingerprint: fingerprints[0], statistics: stats(samples), samples,
        reference: referenceSamples && { statistics: stats(referenceSamples), samples: referenceSamples } });
    }
    return output;
  } finally { await server.close(); }
}

const stack = await startStack();
try {
  const reportData = { chrome: stack.browser.version(), warmup, rounds, baseline };
  console.log('Performance samples started for Chrome', reportData.chrome, baseline ? 'baseline' : 'integrated');
  if (!fullOnly) {
    reportData.model = baseline || uiOnly ? [] : await benchmarkModel(stack);
    console.log('Model measurement complete');
    await writeFile(resultFile, JSON.stringify(reportData, null, 2));
    if (!modelOnly) {
      reportData.ui = await inChrome(stack);
      console.log('Large Chrome workload complete');
      reportData.candidates = [await candidateInChrome(stack, 500), await candidateInChrome(stack, 1000)];
      console.log('Candidate generation measurement complete');
    }
  }
  if (!baseline && !modelOnly) reportData.fullInput = await fullInputInChrome(stack);
  await writeFile(resultFile, JSON.stringify(reportData, null, 2));
  console.log('Measurements written to', resultFile);
} finally { await stack.stop(); }
