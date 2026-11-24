
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { totalmem } from 'node:os';
import { readFile, writeFile } from 'node:fs/promises';
import { analyze, download, endpoint, planInput, payload, project, report, runSql, single, startStack, withPage } from './support.mjs';
import { enterBenchmarkSql, predicateBenchmarkInputs } from './search-predicate-workflow.mjs';
import { planWithNodes } from './plan-diagnostics-workflow.mjs';

const rounds = Number(process.env.SQL_TUNING_BENCH_ROUNDS || 10);
const warmup = Number(process.env.SQL_TUNING_BENCH_WARMUP || 3);
const inspectDetached = process.env.SQL_TUNING_BENCH_DETACHED !== '0';
const viewport = { width: 360, height: 850 };
const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const marker = /<ShowPlanXML|BENCH_PRIVATE|StatementText/;
const sqlPanel = page => page.getByRole('region', { name: '분석 결과', exact: true });
const cards = page => sqlPanel(page).locator('.findings > li');
const larger = predicateBenchmarkInputs().at(-1).sql;
const denseSql = count => Array.from({ length: Math.ceil(count / 25) }, (_, group) =>
  'SELECT Id FROM dbo.Sample WHERE\n' + Array.from({ length: Math.min(25, count - group * 25) },
    (_, index) => 'Qty + ' + (group * 25 + index + 1) + ' > 0').join('\nAND ') + ';').join('\n');
const ranges = [[0,'SELECT 1;'], ...[1,10,50,100,500].map(count => [count,denseSql(count)]), [1088,larger]];
const planFile = () => payload('synthetic-500.sqlplan', planWithNodes(500, 'many'));
const now = () => performance.now();
const hash = value => createHash('sha256').update(value).digest('hex');

async function timedAnalysis(page, expected) {
  const request = page.waitForResponse(endpoint('/api/analyze'));
  const start = now();
  await analyze(page);
  const result = await request;
  const headers = now();
  assert.equal(result.status(), 200);
  const raw = await result.text();
  const body = now();
  const json = JSON.parse(raw);
  const parsed = now();
  assert.equal(json.findings.length, expected);
  await page.waitForFunction(count => {
    const section = document.getElementById('analysis-heading')?.closest('section');
    const next = section?.querySelector('.finding-pages button:nth-child(3)');
    return section?.querySelector('.count')?.textContent === '검토 항목 ' + count + '개' &&
      (!count || section.querySelector('.findings > li')) && document.querySelector('.monaco-editor .view-lines') &&
      (!next || next.getAttribute('aria-disabled') === String(count <= 50));
  }, expected);
  const network = await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const entry = performance.getEntriesByName(location.origin + '/api/analyze').at(-1);
    return entry ? { ttfb: entry.responseStart - entry.startTime, transfer: entry.responseEnd - entry.responseStart,
      browserAfterResponse: performance.now() - entry.responseEnd } : {};
  });
  return { total: now() - start, headers: headers - start, read: body - headers, parse: parsed - body,
    postResponse: now() - body, ...network, bytes: Buffer.byteLength(raw), hash: hash(raw), data: json.findings };
}

async function measureSelection(page, expected) {
  await page.evaluate(() => navigator.clipboard.writeText('BENCH_PRIVATE'));
  const start = now();
  await cards(page).first().getByRole('button').first().focus();
  await page.keyboard.press('Enter');
  await page.locator('.monaco-editor .selected-text').first().waitFor();
  await page.evaluate(frames);
  const elapsed = now() - start;
  await page.keyboard.press('Control+c');
  await page.waitForFunction(async text => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n') === text, expected);
  return elapsed;
}

async function reportTimes(page, exports) {
  const controls = report(page);
  const start = now();
  await controls.getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  const preview = controls.getByRole('region', { name: '보고서 미리보기', exact: true });
  await preview.getByRole('table', { name: 'SQL 진단', exact: true }).waitFor();
  await page.evaluate(frames);
  const result = { preview: now() - start };
  if (exports) {
    await preview.getByRole('checkbox').check();
    for (const [type, extension] of [['Markdown','md'], ['HTML','html']]) {
      const started = now();
      const file = await download(page, preview.getByRole('button', { name: type + ' 다운로드' }), 'sql-tuning-report.' + extension);
      result[type] = now() - started;
      assert.doesNotMatch(file.bytes.toString('utf8'), marker);
    }
  }
  await controls.getByRole('button', { name: '미리보기 닫기', exact: true }).click();
  return result;
}

async function domMetrics(page, cdp, collect = false) {
  if (collect) await cdp.send('HeapProfiler.collectGarbage');
  const [heap, dom, visible] = await Promise.all([
    cdp.send('Runtime.getHeapUsage'), cdp.send('Memory.getDOMCounters'),
    page.evaluate(() => ({ elements: document.querySelectorAll('*').length,
      cards: document.querySelectorAll('.findings > li').length,
      editorRoots: document.querySelectorAll('.monaco-editor').length,
      urls: window.downloadUrls.size })),
  ]);
  let detached = null;
  if (inspectDetached) {
    await cdp.send('DOM.enable');
    try {
      const { detachedNodes } = await cdp.send('DOM.getDetachedDomNodes');
      detached = detachedNodes.length;
    } catch (error) {
      if (!String(error).includes('wasn\'t found')) throw error;
    } finally {
      // The DevTools DOM agent can retain inspected nodes while its domain stays enabled.
      await cdp.send('DOM.disable');
    }
  }
  return { heap: heap.usedSize, ...dom, ...visible, detached };
}

async function trace(cdp, work) {
  const events = [];
  const receive = ({ value }) => events.push(...value);
  cdp.on('Tracing.dataCollected', receive);
  const ended = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
  await cdp.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline', transferMode: 'ReportEvents' });
  try { await work(); } finally {
    await cdp.send('Tracing.end');
    await ended;
    cdp.off('Tracing.dataCollected', receive);
  }
  const names = ['RunTask','FunctionCall','UpdateLayoutTree','Layout','Paint','Commit'];
  return Object.fromEntries(names.map(name => {
    const selected = events.filter(event => event.name === name && event.ph === 'X' && event.dur >= 0);
    return [name, { count: selected.length, milliseconds: selected.reduce((sum,event) => sum + event.dur, 0) / 1000,
      max: selected.reduce((max,event) => Math.max(max,event.dur), 0) / 1000 }];
  }));
}

async function switches(page) {
  if (!await page.locator('.finding-pages').count()) return {};
  const next = sqlPanel(page).getByRole('button', { name: '다음 진단 페이지' });
  const previous = sqlPanel(page).getByRole('button', { name: '이전 진단 페이지' });
  const filter = sqlPanel(page).getByRole('combobox', { name: '진단 규칙', exact: true });
  const range = async text => sqlPanel(page).getByText(text, { exact: true }).waitFor();
  let start = now();
  await next.press('Enter');
  await range('51–100 / 1088');
  await page.evaluate(frames);
  const pageMs = now() - start;
  await previous.click();
  start = now();
  await filter.selectOption('SQL011');
  await range('1–50 / 192');
  await page.evaluate(frames);
  const filterMs = now() - start;
  await filter.selectOption('');
  return { page: pageMs, filter: filterMs };
}

async function saveSnapshot(page) {
  const local = project(page);
  await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  const checkbox = local.getByRole('checkbox', { name: /저장할 작성 정보/ });
  await checkbox.check();
  const start = now();
  const file = await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
  const elapsed = now() - start;
  const snapshot = JSON.parse(file.bytes.toString()).content.snapshot;
  assert.deepEqual(snapshot.sql.diagnostics.map(item => item.count), [448,448,192]);
  assert.doesNotMatch(file.bytes.toString('utf8'), marker);
  return { elapsed, bytes: file.bytes };
}


async function attachMemoryFixture(page, selector, file) {
  // Let the browser deliver the change event without retaining a Playwright file-input handle.
  await page.evaluate(({ selector, name, mimeType, content }) => {
    const bytes = Uint8Array.from(atob(content), character => character.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], name, { type: mimeType }));
    const input = document.querySelector(selector);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, { selector, name: file.name, mimeType: file.mimeType, content: file.buffer.toString('base64') });
}

async function measureMemory(stack, page, context, output) {
  const scenario = process.env.SQL_TUNING_BENCH_SCENARIO || 'full';
  assert.ok(['full', 'project', 'sql'].includes(scenario));
  // Monaco's opt-in test-page API exposes actual model and decoration counts without instrumenting the product.
  await context.addInitScript(() => { self.MonacoEnvironment = { globalAPI: true }; });
  await page.reload();
  await page.getByRole('textbox', { name: 'T-SQL 입력' }).waitFor();
  const cdp = await context.newCDPSession(page);
  async function sample(cycle) {
    const model = await page.evaluate(() => {
      const models = self.monaco.editor.getModels();
      return { models: models.length, decorations: models.map(model => model.getAllDecorations().length) };
    });
    await page.waitForFunction(() => window.downloadUrls.size === 0);
    const normal = await domMetrics(page, cdp);
    const gc = await domMetrics(page, cdp, true);
    const apiWorkingSet = process.platform === 'win32' ? Number(execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Id ' + stack.pid + ').WorkingSet64',
    ], { encoding: 'utf8', windowsHide: true }).trim()) : null;
    assert.equal(model.models, 1);
    assert.equal(gc.urls, 0);
    return { cycle, model, normal, gc, apiWorkingSet };
  }
  const observations = [await sample(0)];
  const active = [];
  for (let cycle = 1; cycle <= 20; cycle++) {
    await enterBenchmarkSql(page, larger);
    await timedAnalysis(page, 1088);
    await switches(page);
    await measureSelection(page, 'ISNULL(j1.Code,0)');
    const first = cards(page).first();
    await first.locator('summary').click();
    await first.getByText('의미 변경 위험', { exact: true }).waitFor();
    await reportTimes(page, cycle % 5 === 0);
    if (cycle % 5 === 0 && scenario !== 'sql') {
      const { bytes } = await saveSnapshot(page);
      if (scenario === 'full') {
        const request = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
        await attachMemoryFixture(page, '#plan-file', planFile());
        assert.equal((await request).status(), 200);
        const plan = single(page);
        await plan.getByRole('region', { name: '계획 진단', exact: true })
          .getByText('PLAN001 1000건 · PLAN002 500건 · PLAN003 500건', { exact: true }).waitFor();
        await plan.getByRole('button', { name: '그래프 보기', exact: true }).click();
        await plan.getByRole('group', { name: '연산자 그래프' }).waitFor();
        await plan.getByRole('button', { name: '목록 보기', exact: true }).click();
      }
      active.push({ cycle, ...await domMetrics(page, cdp) });
      await attachMemoryFixture(page, 'input[accept=".sqltuning.json"]', payload('benchmark.sqltuning.json', bytes, 'application/json'));
      await project(page).getByRole('button', { name: '프로젝트 교체', exact: true }).click();
      await project(page).getByText(/파일에서 불러옴/).waitFor();
      await page.getByRole('textbox', { name: 'T-SQL 입력' }).waitFor();
    }
    assert.equal((await runSql(page, 'SELECT 1;')).status(), 200);
    await sqlPanel(page).getByText('검토 항목 0개', { exact: true }).waitFor();
    if (cycle % 5 === 0) {
      observations.push(await sample(cycle));
      console.info('Memory cycles complete', cycle);
    }
  }
  output.memory = { scenario, inspectDetached, observations, active };
  await cdp.detach();
}

async function measurePerformance(page, context, output) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  for (const [count, sql] of ranges) {
    await enterBenchmarkSql(page, sql);
    const data = [];
    let group, firstToken;
    for (let index = 0; index < warmup + rounds; index++) {
      const { data: findings, ...sample } = await timedAnalysis(page, count);
      group ??= Object.fromEntries([...new Set(findings.map(f => f.ruleId))].map(id => [id, findings.filter(f => f.ruleId === id).length]));
      if (index >= warmup) data.push(sample);
      if (count === 1088) {
        if (!firstToken) {
          const { startLine, startColumn, endColumn } = findings[0];
          firstToken = sql.split('\n')[startLine - 1].slice(startColumn - 1, endColumn - 1);
        }
        const selection = await measureSelection(page, firstToken);
        const reportSample = await reportTimes(page, true);
        const switchSample = await switches(page);
        const { elapsed: jsonSave } = await saveSnapshot(page);
        if (index >= warmup) output.actions.push({ selection, ...reportSample, ...switchSample, json: jsonSave });
      }
    }
    assert.equal(new Set(data.map(item => item.hash)).size, 1);
    output.sql.push({ count, length: sql.length, group, data });
    console.info('SQL', count, 'measured', data.length);
  }
  if (!process.env.SQL_TUNING_BENCH_NO_PROFILE) {
    await enterBenchmarkSql(page, larger);
    const chromeBefore = await cdp.send('Performance.getMetrics');
    const breakdown = await trace(cdp, () => timedAnalysis(page, 1088));
    const chromeAfter = await cdp.send('Performance.getMetrics');
    const delta = Object.fromEntries(chromeAfter.metrics.filter(metric => /^(Layout|RecalcStyle|Script|Task)Duration$/.test(metric.name))
      .map(metric => [metric.name, (metric.value - chromeBefore.metrics.find(item => item.name === metric.name).value) * 1000]));
    const dom = await domMetrics(page, cdp);
    let selectionMs;
    const selection = await trace(cdp, async () => { selectionMs = await measureSelection(page, 'ISNULL(j1.Code,0)'); });
    output.profile = { breakdown, delta, selection, selectionMs, dom };
  }
  if (!process.env.SQL_TUNING_BENCH_NO_PLAN) {
    assert.equal((await runSql(page, 'SELECT 1;')).status(), 200);
    await sqlPanel(page).getByText('검토 항목 0개', { exact: true }).waitFor();
    for (let index = 0; index < warmup + rounds; index++) {
      const response = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
      const start = now();
      await planInput(page).setInputFiles(planFile());
      assert.equal((await response).status(), 200);
      const diagnostics = single(page).getByRole('region', { name: '계획 진단', exact: true });
      await diagnostics.getByText('PLAN001 1000건 · PLAN002 500건 · PLAN003 500건', { exact: true }).waitFor();
      await diagnostics.locator('.plan-diagnostic-list > li').first().waitFor();
      await page.evaluate(frames);
      if (index >= warmup) output.plan.push({ total: now() - start, cards: await diagnostics.locator('.plan-diagnostic-list > li').count() });
    }
  }
  await cdp.detach();
}

const [destination, comparison] = process.argv.slice(2);
if (!destination) throw new Error('Provide a local JSON output path.');
const stack = await startStack();
try {
  const output = { chrome: stack.browser.version(), memoryBytes: totalmem(), viewport, warmup, rounds,
    sql: [], plan: [], actions: [], profile: null };
  if (comparison === '--memory') {
    await withPage(stack, (page, context) => measureMemory(stack, page, context, output), viewport);
  } else {
    await withPage(stack, (page, context) => measurePerformance(page, context, output), viewport);
    if (comparison) {
      const baseline = JSON.parse(await readFile(comparison, 'utf8'));
      for (const [index, test] of output.sql.entries()) {
        assert.equal(test.data[0].hash, baseline.sql[index].data[0].hash, 'analysis API response ' + test.count);
        assert.deepEqual(test.group, baseline.sql[index].group);
      }
    }
  }
  assert.doesNotMatch(stack.apiLog(), marker);
  await writeFile(destination, JSON.stringify(output, null, 2));
} finally { await stack.stop(); }
