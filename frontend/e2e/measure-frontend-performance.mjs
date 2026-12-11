import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { analyze, endpoint, finding, graph, payload, planInput, report, runSql, single, startStack, withPage } from './support.mjs';
import { indexScalePlan } from './index-workflow.mjs';
import { planWithNodes } from './plan-diagnostics-workflow.mjs';
import { openSchema, schemaPanel } from './schema-workflow.mjs';

const [dist, output] = process.argv.slice(2);
assert.ok(dist && output, 'Specify a Release frontend directory and a JSON output file.');
const warmups = Number(process.env.SQL_TUNING_BENCH_WARMUP ?? 4);
const rounds = Number(process.env.SQL_TUNING_BENCH_ROUNDS ?? 24);
assert.ok(Number.isSafeInteger(warmups) && warmups >= 0 && Number.isSafeInteger(rounds) && rounds > 0);
const filters = new RegExp(process.env.SQL_TUNING_FRONTEND_CASES ?? '.');
const result = { warmups, rounds, samples: {}, fingerprints: {}, assets: {} };
const active = label => filters.test(label);
const record = (label, index, fields) => {
  if (index >= warmups) (result.samples[label] ??= []).push(fields);
};
const frame = () => new Promise((done, fail) => {
  const timeout = setTimeout(() => fail(new Error('Two browser frames did not complete.')), 8000);
  requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timeout); done(); }));
});
const hash = value => createHash('sha256').update(value).digest('hex');

function instrument() {
  const telemetry = window.__frontendBenchmark = { commits: 0, render: [], longTasks: [], json: [] };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    inject: () => 1,
    onCommitFiberRoot: () => { telemetry.commits++; },
  };
  window.addEventListener('sqltl-profile-render', event => telemetry.render.push(event.detail));
  if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
    new PerformanceObserver(list => telemetry.longTasks.push(...list.getEntries().map(event => event.duration)))
      .observe({ type: 'longtask', buffered: true });
  }
  const json = Response.prototype.json;
  Response.prototype.json = async function () {
    const start = performance.now();
    try { return await json.call(this); }
    finally {
      if (this.url && new URL(this.url).pathname.startsWith('/api/'))
        telemetry.json.push(performance.now() - start);
    }
  };
}

async function withProfile(stack, work) {
  return withPage(stack, async (page, context) => {
    const session = await context.newCDPSession(page);
    await session.send('Performance.enable');
    const snapshot = async () => Object.fromEntries((await session.send('Performance.getMetrics')).metrics
      .map(({ name, value }) => [name, value]));
    const telemetry = () => page.evaluate(() => {
      const { commits, render, longTasks, json } = window.__frontendBenchmark;
      return { commits, render: render.length, longTasks: longTasks.length, json: json.length };
    });
    const measure = async (label, index, action, scope) => {
      const before = await snapshot();
      const initial = await telemetry();
      const start = performance.now();
      const details = await action();
      await page.evaluate(frame);
      const elapsed = performance.now() - start;
      const after = await snapshot();
      const final = await page.evaluate(({ taskOffset, jsonOffset, renderOffset }) => {
        const { commits, render, longTasks, json } = window.__frontendBenchmark;
        return { commits, longTasks: longTasks.slice(taskOffset), json: json.slice(jsonOffset), render: render.slice(renderOffset) };
      }, { taskOffset: initial.longTasks, jsonOffset: initial.json, renderOffset: initial.render });
      const deltas = Object.fromEntries(['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration',
        'LayoutCount', 'RecalcStyleCount'].filter(key => before[key] !== undefined)
        .map(key => [key, (after[key] - before[key]) * (key.endsWith('Duration') ? 1000 : 1)]));
      record(label, index, { elapsed, ...details, ...deltas, commits: final.commits - initial.commits,
        reactRenderMs: final.render.length ? final.render.reduce((total, ms) => total + ms, 0) : undefined,
        dom: scope ? await scope.evaluate(el => el.querySelectorAll('*').length) : after.Nodes,
        heap: after.JSHeapUsedSize, longTasks: final.longTasks, responseJsonMs: final.json });
    };
    await work(page, measure, session);
  }, { width: 1440, height: 900 }, instrument);
}

const summaries = rows => Object.fromEntries(Object.keys(rows[0]).flatMap(key => {
  const data = rows.map(row => row[key]).filter(Number.isFinite).sort((a, b) => a - b);
  if (data.length !== rows.length) return [];
  const mean = data.reduce((total, value) => total + value, 0) / data.length;
  return [[key, { n: data.length, mean, min: data[0], max: data.at(-1),
    median: (data[Math.floor((data.length - 1) / 2)] + data[Math.floor(data.length / 2)]) / 2,
    p95: data[Math.ceil(data.length * .95) - 1],
    deviation: Math.sqrt(data.reduce((total, value) => total + (value - mean) ** 2, 0) / data.length) }]];
}));

async function upload(page, xml, name) {
  const pending = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
  await planInput(page).setInputFiles(payload(name, xml));
  const response = await pending;
  assert.equal(response.status(), 200);
  await single(page).getByText(name + ' 분석이 완료되었습니다.', { exact: true }).waitFor();
  const raw = await response.body();
  result.fingerprints[name] = hash(raw);
  return JSON.parse(raw);
}

async function pasteSql(page, sql) {
  await page.evaluate(text => navigator.clipboard.writeText(text), sql);
  await page.getByRole('textbox', { name: 'T-SQL 입력' }).focus();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+v');
}

async function traceSelection(session, path, select) {
  const completed = new Promise(resolve => session.once('Tracing.tracingComplete', resolve));
  await session.send('Tracing.start', { categories: 'devtools.timeline,blink.user_timing,v8.execute',
    transferMode: 'ReturnAsStream' });
  try { await select(); }
  finally { await session.send('Tracing.end'); }
  const { stream } = await completed;
  const chunks = [];
  try {
    let part;
    do {
      part = await session.send('IO.read', { handle: stream });
      chunks.push(Buffer.from(part.data, part.base64Encoded ? 'base64' : 'utf8'));
    } while (!part.eof);
  } finally { await session.send('IO.close', { handle: stream }); }
  await writeFile(path, Buffer.concat(chunks));
}

const stack = await startStack({ dist });
try {
  result.chrome = stack.browser.version();
  if (active('startup')) {
    console.log('Cold startup');
    for (let i = 0; i < warmups + rounds; i++) {
      await withPage(stack, async (page, _context, start) => {
        await page.getByRole('textbox', { name: 'T-SQL 입력' }).waitFor();
        const ready = performance.now() - start;
        const navigation = await page.evaluate(() => {
          const navigation = performance.getEntriesByType('navigation')[0];
          const assets = performance.getEntriesByType('resource').filter(row => new URL(row.name).pathname.startsWith('/assets/'));
          return { htmlHeaders: navigation.responseStart, domContentLoaded: navigation.domContentLoadedEventEnd,
            load: navigation.loadEventEnd, encodedBytes: assets.reduce((total, asset) => total + asset.encodedBodySize, 0),
            transferBytes: assets.reduce((total, asset) => total + asset.transferSize, 0), resources: assets.length,
            commits: window.__frontendBenchmark.commits, longTasks: window.__frontendBenchmark.longTasks,
            assets: assets.map(row => ({ path: new URL(row.name).pathname, bytes: row.encodedBodySize })) };
        });
        record('startup', i, { ready, ...navigation });
      }, { width: 1440, height: 900 }, instrument);
    }
  }
  if (active('graph')) await withProfile(stack, async (page, measure, session) => {
    console.log('Showplan graph');
    const modes = single(page).getByRole('group', { name: '연산자 보기', exact: true });
    const graphPane = graph(single(page));
    for (const size of [10, 100, 499, 500, 501]) {
      const analysis = await upload(page, planWithNodes(size, 'many'), 'frontend-' + size + '.sqlplan');
      assert.equal(analysis.statements[0].operators.length, size);
      const open = () => modes.getByRole('button', { name: '그래프 보기', exact: true }).press('Enter');
      const close = () => modes.getByRole('button', { name: '목록 보기', exact: true }).press('Enter');
      if (size === 501) {
        await open();
        await single(page).getByText(/계획당 최대 500개 연산자를 표시/).waitFor();
        assert.equal(await graphPane.count(), 0);
        await close();
        break;
      }
      const buttons = graphPane.getByRole('button');
      const target = async () => buttons.nth(await buttons.nth(1).getAttribute('aria-pressed') === 'true' ? 2 : 1);
      const select = async button => {
        await button.evaluate(el => el.click());
        await button.and(page.locator('[aria-pressed="true"]')).waitFor();
      };
      for (let i = 0; i < warmups + rounds; i++) {
        await measure('graph-open-' + size, i, async () => {
          await open();
          await buttons.last().waitFor();
          assert.equal(await buttons.count(), size);
        }, graphPane);
        if (i === 0) {
          const scene = await graphPane.evaluate(el => ({
            paths: Array.from(el.querySelectorAll('svg path'), path => path.getAttribute('d')).join(' '),
            nodes: Array.from(el.querySelectorAll('[data-graph-index]'), button => button.textContent),
          }));
          result.fingerprints['graph-scene-' + size] = hash(JSON.stringify(scene));
        }
        if (size !== 500) { await close(); continue; }
        const button = await target();
        await measure('graph-select-500', i, () => select(button), graphPane);
        const zoom = single(page).getByRole('button', { name: '확대', exact: true });
        await measure('graph-zoom-500', i, () => zoom.press('Enter'), graphPane);
        await button.focus();
        await measure('graph-pan-500', i, () => button.press('Shift+ArrowRight'), graphPane);
        await close();
      }
      if (size === 500 && process.env.SQL_TUNING_FRONTEND_TRACE) {
        await open();
        await buttons.last().waitFor();
        const button = await target();
        await traceSelection(session, process.env.SQL_TUNING_FRONTEND_TRACE, async () => {
          await select(button);
          await page.evaluate(frame);
        });
        await close();
      }
      if (size === 500 && process.env.SQL_TUNING_FRONTEND_DRAG === '1') {
        await open();
        await buttons.last().waitFor();
        await graphPane.scrollIntoViewIfNeeded();
        const point = await graphPane.evaluate(element => {
          const box = element.getBoundingClientRect();
          for (const x of [box.left + 12, box.right - 12]) {
            for (const y of [box.top + 12, box.bottom - 12]) {
              const target = document.elementFromPoint(x, y);
              if (element.contains(target) && !target.closest('[data-graph-index]')) return { x, y };
            }
          }
          return null;
        });
        assert.ok(point, 'The viewport must expose a blank surface for pointer panning.');
        const stage = graphPane.locator('.plan-graph-stage');
        const before = await stage.getAttribute('style');
        await page.mouse.move(point.x, point.y);
        const start = performance.now();
        await page.mouse.down();
        await page.mouse.move(point.x + 48, point.y + 24, { steps: 6 });
        await page.mouse.up();
        await page.evaluate(frame);
        assert.notEqual(await stage.getAttribute('style'), before);
        result.pointerDrag = { elapsed: performance.now() - start, verified: true };
        await close();
      }
    }
  });
  if (active('integrated')) await withProfile(stack, async (page, measure) => {
    console.log('Integrated review and report');
    const sql = Array.from({ length: 1088 }, (_, i) => 'SELECT * FROM dbo.SampleT WHERE Id=' + i + ';').join('\n');
    await runSql(page, sql);
    await upload(page, planWithNodes(500, 'many'), 'frontend-integrated.sqlplan');
    const pane = page.locator('.integrated-panel');
    const toggle = pane.locator(':scope > summary');
    const totals = pane.getByLabel('종합 분석 전체 집계');
    const preview = report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
    const items = pane.getByRole('list', { name: '종합 검토 목록' }).getByRole('button');
    for (let i = 0; i < warmups + rounds; i++) {
      await measure('integrated-open', i, async () => {
        await toggle.press('Enter');
        await totals.waitFor();
      }, pane);
      assert.equal(await items.count(), 25);
      result.fingerprints.integrated = hash(await totals.textContent());
      await measure('integrated-page', i, async () => {
        await pane.getByRole('button', { name: '다음 검토 페이지' }).press('Enter');
        await pane.getByText(/^26–50/).waitFor();
      }, pane);
      await measure('integrated-filter', i, async () => {
        await pane.getByLabel('검토 유형').selectOption('predicate');
      }, pane);
      await pane.getByLabel('검토 유형').selectOption('');
      await measure('integrated-detail', i, async () => {
        await items.first().press('Enter');
        await pane.getByRole('region', { name: '종합 검토 상세' }).waitFor();
      }, pane);
      const progress = pane.getByLabel('사용자 검토 진행 상태');
      const options = await progress.locator('option').evaluateAll(rows => rows.map(row => row.value));
      await measure('integrated-progress', i, () => progress.selectOption(options[i % 2]), pane);
      await measure('report-open', i, async () => {
        await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).press('Enter');
        await preview.getByRole('heading', { name: '종합 튜닝 분석', exact: true }).waitFor();
      }, preview);
      await report(page).getByRole('button', { name: '미리보기 닫기', exact: true }).press('Enter');
      await preview.waitFor({ state: 'detached' });
      await toggle.press('Enter');
      await totals.waitFor({ state: 'detached' });
    }
  });
  if (active('schema')) await withProfile(stack, async (page, measure) => {
    console.log('Schema replacement');
    await openSchema(page);
    const panel = schemaPanel(page);
    const text = panel.getByRole('textbox', { name: '스키마 텍스트' });
    const apply = panel.getByRole('button', { name: '스키마 적용', exact: true });
    for (const size of [10, 100, 500, 1000, 2000]) {
      console.log('Schema objects', size);
      for (let i = 0; i < warmups + rounds; i++) {
        const prefix = i % 2 ? 'ItemA' : 'ItemB';
        const source = 'USE DemoLab;\n' + Array.from({ length: size }, (_, n) =>
          'CREATE TABLE dbo.' + prefix + n + ' (Id int NOT NULL, Stamp datetime2 NULL);').join('\n');
        // Stage the fixture before the apply timer and let React process the same input event as a user edit.
        await text.evaluate((element, value) => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(element, value);
          element.dispatchEvent(new Event('input', { bubbles: true }));
        }, source);
        await measure('schema-' + size, i, async () => {
          const pending = page.waitForResponse(endpoint('/api/schema/import'));
          const start = performance.now();
          await apply.press('Enter');
          const response = await pending;
          const headers = performance.now() - start;
          assert.equal(response.status(), 200);
          assert.equal(JSON.parse(response.request().postData()).text, source);
          const body = await response.body();
          const received = performance.now() - start;
          await panel.getByRole('button', { name: 'DemoLab.dbo.' + prefix + '0', exact: true }).waitFor();
          return { headers, received, visible: performance.now() - start, inputBytes: Buffer.byteLength(source),
            httpBytes: body.length };
        }, panel);
      }
    }
  });
  if (active('monaco')) await withProfile(stack, async (page, measure) => {
    console.log('Monaco input and navigation');
    const core = Array.from({ length: 1088 }, (_, i) => 'SELECT * FROM dbo.SampleT WHERE Id=' + i + ';').join('\n');
    const sql = '-- 한글😀\n' + core + '\n-- ' + 'x'.repeat(199892 - core.length - '-- 한글😀\n\n-- '.length);
    const editor = page.getByRole('textbox', { name: 'T-SQL 입력' });
    for (let i = 0; i < warmups + rounds; i++) {
      await measure('monaco-paste', i, () => pasteSql(page, sql));
      const start = performance.now();
      const pending = page.waitForResponse(endpoint('/api/analyze'));
      await analyze(page);
      const response = await pending;
      assert.equal(response.status(), 200);
      assert.equal(JSON.parse(response.request().postData()).sql, sql);
      const raw = await response.body();
      const analysis = JSON.parse(raw);
      assert.equal(analysis.findings.length, 1088);
      result.fingerprints.sql = hash(raw);
      await page.getByText('검토 항목 1088개', { exact: true }).waitFor();
      await page.evaluate(frame);
      record('monaco-analysis', i, { elapsed: performance.now() - start, responseBytes: raw.length, chars: sql.length });
      await measure('monaco-location', i, () => finding(page, 'SQL001').first().press('Enter'));
      await editor.focus();
      await page.keyboard.press('Control+End');
      await measure('monaco-key', i, () => page.keyboard.insertText('a'));
    }
  });
  if (active('sql-pages')) await withProfile(stack, async (page, measure) => {
    console.log('SQL finding pages');
    const sql = Array.from({ length: 1088 }, (_, i) => 'SELECT * FROM dbo.SampleT WHERE Id=' + i + ';').join('\n');
    const response = await runSql(page, sql);
    const raw = await response.body();
    assert.equal(JSON.parse(raw).findings.length, 1088);
    result.fingerprints.sqlPages = hash(raw);
    const panel = page.getByRole('region', { name: '분석 결과', exact: true });
    for (let i = 0; i < warmups + rounds; i++) {
      await measure('sql-first-results', i, async () => {
        const response = page.waitForResponse(endpoint('/api/analyze'));
        await analyze(page);
        assert.equal((await response).status(), 200);
        await panel.getByText('검토 항목 1088개', { exact: true }).waitFor();
        await panel.getByRole('combobox', { name: '페이지당 진단' }).waitFor();
      }, panel);
    }
    const pageSize = panel.getByRole('combobox', { name: '페이지당 진단' });
    for (const size of [25, 50, 100]) {
      await pageSize.selectOption(String(size));
      const next = panel.getByRole('button', { name: '다음 진단 페이지' });
      for (let i = 0; i < warmups + rounds; i++) {
        await measure('sql-page-' + size, i, async () => {
          await next.press('Enter');
          await panel.getByText(`${size + 1}–${size * 2} / 1088`, { exact: true }).waitFor();
          assert.equal(await panel.locator('ul.findings > li').count(), size);
        }, panel);
        await panel.getByRole('button', { name: '이전 진단 페이지' }).press('Enter');
      }
    }
  });
  if (active('index')) await withProfile(stack, async (page, measure) => {
    console.log('Index review');
    const data = await upload(page, indexScalePlan(501, 501, 1, true), 'frontend-index-501.sqlplan');
    assert.equal(data.statements.reduce((total, item) => total + item.missingIndexes.length, 0), 501);
    const control = single(page).getByText('인덱스 설계 분석', { exact: true });
    const panel = single(page).getByRole('region', { name: '인덱스 후보 검토' });
    for (let i = 0; i < warmups + rounds; i++) {
      await measure('index-open-501', i, async () => {
        await control.press('Enter');
        await panel.getByRole('heading', { name: '인덱스 후보 검토' }).waitFor();
      }, panel);
      await control.press('Enter');
    }
  });
  if (active('procedure')) await withProfile(stack, async (page, measure) => {
    console.log('Procedure graph');
    const source = process.env.SQL_TUNING_BENCH_PROCEDURE
      ? await readFile(process.env.SQL_TUNING_BENCH_PROCEDURE, 'utf8')
      : 'CREATE PROCEDURE dbo.P AS BEGIN\n' +
        Array.from({ length: 519 }, (_, i) => 'SELECT Id FROM dbo.T WHERE Id=' + i + ';').join('\n') + '\nEND;';
    await pasteSql(page, source);
    await page.evaluate(frame);
    const pending = page.waitForResponse(endpoint('/api/analyze'));
    await analyze(page);
    const response = await pending;
    assert.equal(response.status(), 200);
    assert.equal(JSON.parse(response.request().postData()).sql, source);
    const raw = await response.body();
    const analysis = JSON.parse(raw);
    result.fingerprints.procedure = hash(raw);
    result.procedureInput = { chars: source.length, statements: analysis.structure.statements.length };
    const panel = page.getByRole('region', { name: '프로시저 구조 분석' });
    await panel.locator('#procedure-heading').press('Enter');
    await panel.getByRole('button', { name: '데이터 흐름', exact: true }).press('Enter');
    if (await panel.getByText(/표시 한도 500개를 넘습니다/).isVisible()) {
      await panel.getByRole('button', { name: '문장 목록', exact: true }).press('Enter');
      await panel.getByRole('list', { name: '구조 문장 목록' })
        .getByRole('button', { name: /SELECT/ }).first().press('Enter');
      await panel.getByRole('button', { name: '데이터 흐름', exact: true }).press('Enter');
      const range = panel.getByRole('combobox', { name: '관계 범위' });
      await range.selectOption({ index: 1 });
      result.procedureInput.scoped = true;
    }
    const open = panel.getByText('관계 그래프 열기', { exact: true });
    const graph = panel.getByLabel('객체와 문장 데이터 흐름 그래프');
    for (let i = 0; i < warmups + rounds; i++) {
      await measure('procedure-scoped-graph', i, async () => {
        await open.press('Enter');
        await graph.waitFor();
      }, graph);
      await open.press('Enter');
    }
  });
  result.statistics = Object.fromEntries(Object.entries(result.samples).map(([label, rows]) => [label, summaries(rows)]));
  const files = await readdir(dist, { recursive: true, withFileTypes: true });
  const sizes = await Promise.all(files.filter(file => file.isFile()).map(async file => {
    const data = await readFile(join(file.parentPath, file.name));
    return { bytes: data.length, gzip: gzipSync(data).length };
  }));
  result.assets = { files: sizes.length, bytes: sizes.reduce((total, file) => total + file.bytes, 0),
    gzip: sizes.reduce((total, file) => total + file.gzip, 0) };
  await writeFile(output, JSON.stringify(result, null, 2));
} finally { await stack.stop(); }
