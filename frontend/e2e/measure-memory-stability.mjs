import assert from 'node:assert/strict';
import { closeSync, openSync, writeSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { freemem } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { analyze, download, endpoint, enterSql, finding, graph, holdResponse, payload, planInput, project, projectInput,
  report, single, startStack, withPage } from './support.mjs';
import { applyDdl, schemaPanel, schemaPlan } from './schema-workflow.mjs';
import { integratedIndex, openTuning } from './integrated-workflow.mjs';
import { planWithNodes } from './plan-diagnostics-workflow.mjs';
import { selectRun } from './correlation-workflow.mjs';

const [dist, output, mode = 'natural', count = '30', scenario = 'mixed'] = process.argv.slice(2);
const rounds = Number(count);
assert.ok(dist && output && ['natural', 'diagnostic'].includes(mode));
assert.ok(Number.isSafeInteger(rounds) && rounds > 0 && rounds <= 100);
const retentionCases = ['retention', 'index-retention', 'integrated-index-retention'];
assert.ok(['mixed', 'stress', 'download-recovery', ...retentionCases].includes(scenario));
await assert.rejects(stat(output), { code: 'ENOENT' });
const snapshotPoints = new Set((process.env.SQL_TUNING_MEMORY_SNAPSHOTS ?? '').split(',').filter(Boolean).map(Number));
assert.ok(!snapshotPoints.size || mode === 'diagnostic');
const isDiagnostic = mode === 'diagnostic';
const probeConsole = process.env.SQL_TUNING_MEMORY_TEST_CONSOLE === '1';
const fileEvents = process.env.SQL_TUNING_MEMORY_FILE_EVENTS === '1';
assert.ok(!probeConsole || isDiagnostic);
const data = { mode, rounds, scenario, started: new Date().toISOString(), checkpoints: [], samples: [], traffic: {},
  limits: { availableSystemMiB: 1536, jsHeapMiB: 1024 }, process: {}, stopped: {}, console: {}, fileEvents };
const anchor = 'SELECT 1;';
const anchorXml = planWithNodes(10, 'none');
const query = 'SELECT Id FROM dbo.T WHERE YEAR(D)=2026;';
const marker = /MEMORY_PRIVATE_B10|ShowPlanXML|memoryProbeTag/;
const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const click = locator => locator.evaluate(node => node.click());
const integrated = page => page.locator('.integrated-panel');
const controls = page => single(page).getByRole('group', { name: '연산자 보기', exact: true });

function instrument() {
  self.MonacoEnvironment = { globalAPI: true };
  const state = window.memoryBenchmark = { step: 0, weak: [], long: [], created: 0, revoked: 0, active: new Map(),
    observers: { started: 0, stopped: 0 } };
  const original = Response.prototype.json;
  Response.prototype.json = async function () {
    const value = await original.call(this);
    if (!this.url || !this.ok || typeof value !== 'object' || value === null) return value;
    const path = new URL(this.url).pathname;
    const tracked = path === '/api/analyze' ? value : path === '/api/execution-plan/analyze' ? value :
      path === '/api/schema/import' ? value.snapshot : undefined;
    if (tracked) {
      Object.defineProperty(tracked, 'memoryProbeTag', { value: 'B10 ' + state.step + ' ' + path });
      state.weak.push({ step: state.step, path, reference: new WeakRef(tracked) });
    }
    return value;
  };
  const make = URL.createObjectURL.bind(URL), release = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = blob => {
    const url = make(blob);
    if (/^(application\/json|text\/(markdown|html))\b/i.test(blob.type)) {
      state.created++;
      state.active.set(url, blob.size);
    }
    return url;
  };
  URL.revokeObjectURL = url => {
    if (state.active.delete(url)) state.revoked++;
    release(url);
  };
  const observer = window.ResizeObserver;
  window.ResizeObserver = class extends observer {
    #active = false;
    observe(...args) {
      if (!this.#active) { state.observers.started++; this.#active = true; }
      return super.observe(...args);
    }
    disconnect() {
      if (this.#active) { state.observers.stopped++; this.#active = false; }
      return super.disconnect();
    }
  };
  if (PerformanceObserver.supportedEntryTypes.includes('longtask'))
    new PerformanceObserver(list => { state.long.push(...list.getEntries().map(entry => entry.duration)); })
      .observe({ type: 'longtask', buffered: true });
}

async function changeSql(page, sql, large = false) {
  if (large) {
    await page.evaluate(value => navigator.clipboard.writeText(value), sql);
    await page.getByRole('textbox', { name: 'T-SQL 입력' }).focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+v');
    await page.evaluate(frame);
  } else await enterSql(page, sql);
  const start = performance.now();
  const response = page.waitForResponse(endpoint('/api/analyze'));
  await click(page.getByRole('button', { name: 'SQL 분석', exact: true }));
  const result = await response;
  assert.equal(result.status(), 200);
  if (large) assert.equal(JSON.parse(result.request().postData()).sql === sql, true);
  await result.body();
  await page.evaluate(frame);
  return performance.now() - start;
}

async function selectFile(locator, name, text, type = 'application/xml') {
  if (!fileEvents) return locator.setInputFiles(payload(name, text, type));
  // The benchmark's fixtures here are UTF-8. Dispatch the same file input events
  // without creating an element handle through Playwright's file upload action.
  await locator.evaluate((element, file) => {
    const input = new DataTransfer();
    input.items.add(new File([file.text], file.name, { type: file.type }));
    element.files = input.files;
    element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }, { name, text: text.toString(), type });
}

async function upload(page, xml, name) {
  const start = performance.now();
  const pending = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
  await selectFile(planInput(page), name, xml);
  assert.equal((await pending).status(), 200);
  await single(page).getByText(name + ' 분석이 완료되었습니다.', { exact: true }).waitFor();
  return performance.now() - start;
}

async function review(page, planOnly = false) {
  const tick = performance.now();
  await openTuning(page);
  const pane = integrated(page);
  const row = pane.getByRole('list', { name: '종합 검토 목록' }).getByRole('button', { name: planOnly ? /PLAN001/ : /SQL002/ }).first();
  await click(row);
  const detail = pane.getByRole('region', { name: '종합 검토 상세', exact: true });
  await detail.getByLabel('사용자 검토 진행 상태').selectOption('verified');
  await click(pane.locator(':scope > summary'));
  await detail.waitFor({ state: 'hidden' });
  return performance.now() - tick;
}

async function useGraph(page, count) {
  const start = performance.now();
  await click(controls(page).getByRole('button', { name: '그래프 보기', exact: true }));
  const pane = graph(single(page));
  if (count > 500) await single(page).getByText(/계획당 최대 500개 연산자/).waitFor();
  else {
    await pane.getByRole('button').last().waitFor();
    assert.equal(await pane.getByRole('button').count(), count);
    await click(pane.getByRole('button').last());
    await click(single(page).getByRole('button', { name: '확대', exact: true }));
    await click(single(page).getByRole('button', { name: '화면 맞춤', exact: true }));
  }
  const elapsed = performance.now() - start;
  await click(controls(page).getByRole('button', { name: '목록 보기', exact: true }));
  await pane.waitFor({ state: 'hidden' });
  return elapsed;
}

async function useProcedureGraph(page) {
  const panel = page.getByRole('region', { name: '프로시저 구조 분석' });
  await panel.locator('#procedure-heading').press('Enter');
  const flow = panel.getByRole('button', { name: '데이터 흐름', exact: true });
  await flow.press('Enter');
  if (await panel.getByText(/표시 한도 500개를 넘습니다/).isVisible()) {
    await panel.getByRole('button', { name: '문장 목록', exact: true }).press('Enter');
    await panel.getByRole('list', { name: '구조 문장 목록' }).getByRole('button', { name: /SELECT/ }).first().press('Enter');
    await flow.press('Enter');
    await panel.getByRole('combobox', { name: '관계 범위' }).selectOption({ index: 1 });
  }
  const open = panel.getByText('관계 그래프 열기', { exact: true });
  const graph = panel.getByLabel('객체와 문장 데이터 흐름 그래프');
  const start = performance.now();
  await open.press('Enter');
  await graph.waitFor();
  const elapsed = performance.now() - start;
  await open.press('Enter');
  await graph.waitFor({ state: 'hidden' });
  return elapsed;
}

async function rewrite(page) {
  const card = page.locator('.finding').filter({ has: finding(page, 'SQL002') }).first();
  const toggle = card.locator('details.rewrite-details > summary');
  await click(toggle);
  const run = card.getByRole('button', { name: '개선 SQL 생성 및 검증' }).first();
  await run.waitFor();
  const pending = page.waitForResponse(endpoint('/api/analyze/rewrite'));
  const started = performance.now();
  await run.click();
  assert.equal((await (await pending).json()).validation, 'passed');
  await card.locator('.rewrite-diff').first().waitFor();
  const resources = await page.evaluate(() => ({
    editors: document.querySelectorAll('.monaco-editor').length, models: self.monaco?.editor.getModels().length,
  }));
  assert.deepEqual(resources, { editors: 1, models: 1 });
  const elapsed = performance.now() - started;
  await click(toggle);
  await card.locator('.rewrite-diff').first().waitFor({ state: 'hidden' });
  return elapsed;
}

async function indexDraft(page) {
  await schemaPanel(page).getByRole('checkbox', { name: /현재 단일 실행계획과 스키마/ }).check();
  const toggle = single(page).getByText('인덱스 설계 분석', { exact: true });
  await click(toggle);
  await click(single(page).getByRole('button', { name: '제안 상세 보기' }).first());
  const draft = single(page).getByRole('region', { name: '검토용 인덱스 SQL' });
  const start = performance.now();
  const pending = page.waitForResponse(response => endpoint('/api/schema/index')(response) && JSON.parse(response.request().postData()).generate);
  await draft.getByRole('button', { name: '검토용 SQL 생성' }).click();
  assert.match((await (await pending).json()).draft.sql, /CREATE NONCLUSTERED INDEX/);
  await draft.locator('.index-draft').waitFor();
  await click(toggle);
  return performance.now() - start;
}

async function cancelAnalysis(page) {
  const delayed = await holdResponse(page, '/api/analyze');
  try {
    await enterSql(page, 'SELECT * FROM dbo.CancelledSynthetic;');
    const started = analyze(page);
    assert.equal(await delayed.ready, 200);
    await started;
    await enterSql(page, anchor);
    await delayed.finish();
  } finally { delayed.release(); }
}

async function exportsForCycle(page, restore = false) {
  const pane = report(page);
  const open = pane.getByRole('button', { name: '보고서 미리보기', exact: true });
  const start = performance.now();
  await click(open);
  const preview = pane.getByRole('region', { name: '보고서 미리보기', exact: true });
  await preview.getByRole('checkbox').check();
  const reportMs = performance.now() - start;
  for (const [kind, extension] of [['Markdown', 'md'], ['HTML', 'html']]) {
    const result = await download(page, preview.getByRole('button', { name: kind + ' 다운로드' }), new RegExp('\\.' + extension + '$'));
    assert.ok(result.bytes.length > 0);
    assert.doesNotMatch(result.bytes.toString('utf8'), marker);
    await result.file.delete();
  }
  await click(pane.getByRole('button', { name: '미리보기 닫기', exact: true }));
  const local = project(page);
  await click(local.getByRole('button', { name: '프로젝트 저장', exact: true }));
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const saved = await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
  assert.doesNotMatch(saved.bytes.toString('utf8'), marker);
  await saved.file.delete();
  if (restore) {
    await selectFile(projectInput(page), 'memory-stability.sqltuning.json', saved.bytes, 'application/json');
    await click(local.getByRole('button', { name: '프로젝트 교체', exact: true }));
    await local.getByText(/파일에서 불러옴/).waitFor();
  }
  await page.waitForFunction(() => window.memoryBenchmark.active.size === 0);
  return reportMs;
}

async function retryDownload(page) {
  const local = project(page);
  await click(local.getByRole('button', { name: '프로젝트 저장', exact: true }));
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const save = local.getByRole('button', { name: '프로젝트 JSON 다운로드' });
  await page.evaluate(() => {
    const create = URL.createObjectURL;
    URL.createObjectURL = () => {
      URL.createObjectURL = create;
      throw new Error('Synthetic Object URL creation failure');
    };
  });
  await click(save);
  await local.getByText('프로젝트 다운로드를 준비하지 못했습니다.', { exact: true }).waitFor();
  const result = await download(page, save, /\.sqltuning\.json$/);
  assert.doesNotMatch(result.bytes.toString('utf8'), marker);
  await result.file.delete();
  await page.waitForFunction(() => window.memoryBenchmark.active.size === 0);
}

async function snapshot(cdp, path) {
  const file = openSync(path, 'wx');
  const write = ({ chunk }) => writeSync(file, chunk);
  cdp.on('HeapProfiler.addHeapSnapshotChunk', write);
  try { await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false }); }
  finally { cdp.off('HeapProfiler.addHeapSnapshotChunk', write); closeSync(file); }
}

const stack = await startStack({ dist, environment: { Logging__LogLevel__Default: 'Warning' } });
try {
  data.chrome = stack.browser.version();
  data.process = { api: stack.pid, runner: process.pid, port: Number(new URL(stack.api).port),
    previewPort: Number(new URL(stack.url).port) };
  await withPage(stack, async (page, context) => {
    const cdp = await context.newCDPSession(page);
    page.on('console', message => {
      const type = message.type();
      data.console[type] = (data.console[type] ?? 0) + 1;
    });
    const pending = new Set();
    const track = req => {
      if (new URL(req.url()).pathname.startsWith('/api/')) {
        pending.add(req);
        data.traffic.started = (data.traffic.started ?? 0) + 1;
      }
    };
    const finish = (req, field) => { if (pending.delete(req)) data.traffic[field] = (data.traffic[field] ?? 0) + 1; };
    page.on('request', track);
    page.on('requestfinished', req => finish(req, 'finished'));
    page.on('requestfailed', req => finish(req, 'failed'));
    const pause = async () => {
      for (let i = 0; pending.size && i < 40; i++) await delay(100);
      assert.equal(pending.size, 0, 'All API requests must be settled at a checkpoint.');
      await page.evaluate(frame);
    };
    const read = async () => {
      const [heap, dom, ui] = await Promise.all([cdp.send('Runtime.getHeapUsage'), cdp.send('Memory.getDOMCounters'),
        page.evaluate(() => {
          const state = window.memoryBenchmark;
          const live = state.weak.flatMap(row => row.reference.deref() ? [{ step: row.step, path: row.path }] : []);
          return { live, activeUrls: state.active.size, activeBlobBytes: [...state.active.values()].reduce((total, n) => total + n, 0),
            urlsCreated: state.created, urlsRevoked: state.revoked, long: state.long.length, observers: { ...state.observers },
            editors: document.querySelectorAll('.monaco-editor').length,
            models: self.monaco?.editor.getModels().length ?? null,
            markers: self.monaco?.editor.getModelMarkers({}).length ?? null,
            decorations: self.monaco?.editor.getModels().map(model => model.getAllDecorations().length) ?? null };
        })]);
      const availableBytes = freemem();
      if (availableBytes < data.limits.availableSystemMiB * 1024 ** 2 || heap.usedSize > data.limits.jsHeapMiB * 1024 ** 2) {
        data.limitSample = { availableBytes, jsHeapBytes: heap.usedSize };
        throw new Error('Stopped at the browser test memory limit.');
      }
      return { heap, dom, ...ui, availableBytes, workers: page.workers().length };
    };
    const checkpoint = async index => {
      await pause();
      const natural = await read();
      let afterGc;
      if (isDiagnostic) {
        await cdp.send('HeapProfiler.collectGarbage');
        afterGc = await read();
        try {
          await cdp.send('DOM.enable');
          const detached = await cdp.send('DOM.getDetachedDomNodes');
          afterGc.detachedRoots = detached.detachedNodes.length;
        } catch (error) {
          if (!String(error).includes("wasn't found")) throw error;
          afterGc.detachedRoots = null;
        } finally { await cdp.send('DOM.disable'); }
      }
      if (snapshotPoints.has(index)) await snapshot(cdp, output + '.' + index + '.heapsnapshot');
      data.checkpoints.push({ index, natural, afterGc });
      assert.equal(natural.activeUrls, 0, 'Downloads must release their Object URLs.');
      assert.equal(natural.editors, 1);
      assert.equal(natural.models, 1);
      assert.equal(natural.observers.started - natural.observers.stopped, 1, 'Only the editor layout observer should remain.');
      console.log(scenario, mode, 'checkpoint', index);
    };
    const stable = async () => {
      const schema = schemaPanel(page);
      if (await schema.getAttribute('open') !== null) {
        const remove = schema.getByRole('button', { name: '스키마 제거', exact: true });
        if (await remove.count()) await click(remove);
        await click(schema.locator(':scope > summary'));
      }
      await changeSql(page, anchor);
      await upload(page, anchorXml, 'anchor.sqlplan');
      await pause();
    };
    const mark = step => page.evaluate(step => { window.memoryBenchmark.step = step; }, step);
    const procedure = scenario === 'stress' && process.env.SQL_TUNING_BENCH_PROCEDURE
      ? await readFile(process.env.SQL_TUNING_BENCH_PROCEDURE, 'utf8') : null;
    const mixedCycle = async (index, restore) => {
      const last = index <= 5 ? 0 : index;
      const start = performance.now();
      const sql = await changeSql(page, query + '\n-- MEMORY_PRIVATE_B10 ' + last);
      await finding(page, 'SQL002').first().press('Enter');
      const plan = await upload(page, schemaPlan().replace('Impact="60"', 'Impact="' + (60 + last % 20) + '"'), 'plan-' + last + '.sqlplan');
      const graph = await useGraph(page, 1);
      const atSchema = performance.now();
      await applyDdl(page, 'USE SchemaLab; CREATE TABLE dbo.T(Id int NOT NULL, K int NOT NULL, V int NULL, D datetime2 NOT NULL);' +
        ' CREATE TABLE dbo.B' + last + '(K int);');
      const schema = performance.now() - atSchema;
      const rewriteMs = await rewrite(page);
      const indexMs = await indexDraft(page);
      const integratedMs = await review(page);
      const reports = await exportsForCycle(page, restore);
      if (index > 0 && index % 5 === 0) await cancelAnalysis(page);
      await stable();
      return { sql, plan, graph, schema, rewriteMs, indexMs, integratedMs, reports, elapsed: performance.now() - start };
    };
    await page.getByRole('textbox', { name: 'T-SQL 입력' }).waitFor();
    data.initial = await read();
    await mark(-1);
    if (scenario === 'mixed') {
      await selectRun(page, 'SQL Server Execution Times:\n CPU time = 10 ms, elapsed time = 20 ms.', '전', false);
      await mixedCycle(-1, false);
    }
    else {
      await changeSql(page, query);
      await upload(page, planWithNodes(10, 'many'), 'warm.sqlplan');
      await useGraph(page, 10);
      await openTuning(page);
      await click(integrated(page).locator(':scope > summary'));
      await stable();
    }
    await mark(0);
    await checkpoint(0);
    for (let cycle = 1; cycle <= rounds; cycle++) {
      await mark(cycle);
      if (scenario === 'mixed') {
        data.samples.push({ cycle, ...await mixedCycle(cycle, cycle % 10 === 0) });
      } else if (scenario === 'download-recovery') {
        await retryDownload(page);
        await stable();
      } else if (retentionCases.includes(scenario)) {
        if (cycle === rounds) {
          if (scenario === 'retention') {
            await upload(page, planWithNodes(500, 'many'), 'retained-plan.sqlplan');
            await review(page, true);
          } else if (scenario === 'index-retention') {
            await upload(page, schemaPlan(), 'retained-index.sqlplan');
            await applyDdl(page, 'USE SchemaLab; CREATE TABLE dbo.T(Id int NOT NULL, K int NOT NULL, V int NULL, D datetime2 NOT NULL);');
            await indexDraft(page);
          } else {
            await integratedIndex(page);
            await click(integrated(page).locator(':scope > summary'));
            await click(controls(page).getByRole('button', { name: '목록 보기', exact: true }));
          }
        }
        await mark(1000 + cycle);
        await stable();
        await changeSql(page, anchor + ' -- checkpoint');
        await changeSql(page, anchor);
      } else {
        const size = [10, 100, 500, 501][(cycle - 1) % 4];
        const text = cycle % 4 === 0 && procedure ? procedure : query + '\n-- ' + 'x'.repeat(199800);
        const sql = await changeSql(page, text, true);
        const procedureGraph = text === procedure ? await useProcedureGraph(page) : undefined;
        const plan = await upload(page, planWithNodes(size, 'many'), 'stress-' + cycle + '.sqlplan');
        const graph = await useGraph(page, size);
        data.samples.push({ cycle, sql, plan, graph, procedureGraph, size, chars: text.length });
        await stable();
      }
      if ([10, 25, 50].includes(cycle) || cycle === rounds) await checkpoint(cycle);
      if (cycle % 5 === 0) console.log(scenario, mode, 'cycles', cycle, 'of', rounds);
    }
    await delay(2000);
    await checkpoint(-1);
    if (probeConsole) {
      await cdp.send('Runtime.discardConsoleEntries');
      await checkpoint(-2);
    }
    if (isDiagnostic && retentionCases.includes(scenario) && process.env.SQL_TUNING_MEMORY_EXPECT_RELEASE === '1') {
      for (const row of data.checkpoints.filter(row => row.index === rounds || row.index === -1)) {
        assert.ok(!row.afterGc.live.some(item => item.step === rounds),
          'The replaced analysis, plan and schema must be collectible.');
      }
    }
    await cdp.detach();
  }, { width: 1440, height: 900 }, instrument);
} catch (error) {
  data.failure = error.message;
  throw error;
} finally {
  await stack.stop();
  const released = address => fetch(address, { signal: AbortSignal.timeout(1000) })
    .then(() => false, error => error.cause?.code === 'ECONNREFUSED');
  data.stopped = { portReleased: await released(stack.api), previewPortReleased: await released(stack.url) };
  data.privacy = { sourceLogMarkerFound: marker.test(stack.apiLog()) };
  data.ended = new Date().toISOString();
  await writeFile(output, JSON.stringify(data, null, 2), { flag: 'wx' });
  assert.equal(data.stopped.portReleased, true);
  assert.equal(data.stopped.previewPortReleased, true);
  assert.equal(data.privacy.sourceLogMarkerFound, false);
}
