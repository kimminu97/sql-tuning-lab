import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { analyze, endpoint, enterSql, finding, graph, isLoopback, payload, planInput, project, report, runSql,
  single, startStack, withPage } from './support.mjs';
import { applyDdl, schemaPanel, schemaPlan } from './schema-workflow.mjs';
import { openTuning } from './integrated-workflow.mjs';
import { planWithNodes } from './plan-diagnostics-workflow.mjs';
import { enterBenchmarkSql, predicateBenchmarkInputs } from './search-predicate-workflow.mjs';

const [dist, output, procedureFile] = process.argv.slice(2);
assert.ok(dist && output, 'Specify the Release asset directory and a local evidence directory.');
await mkdir(output, { recursive: true });
const sample = 'SELECT Id FROM dbo.T WHERE YEAR(D)=2026;';
const ddl = 'USE SchemaLab; CREATE TABLE dbo.T(Id int NOT NULL, K int NOT NULL, V int NULL, D datetime2 NOT NULL);';
const data = { timings: {}, screens: [], checks: {}, sizes: [] };
const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
const total = await startStack({ dist });
data.chrome = total.browser.version();

async function capture(page, name, target) {
  if (target) await target.evaluate(element => element.scrollIntoView({ block: 'start' }));
  await page.evaluate(frame);
  await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' });
  data.screens.push(name);
}

async function timed(name, work) {
  const start = performance.now();
  await work();
  data.timings[name] = Math.round((performance.now() - start) * 10) / 10;
}

async function upload(page, text, name) {
  const received = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
  await planInput(page).setInputFiles(payload(name, text));
  await received;
}

async function overflow(page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    return { width, scrollWidth: document.documentElement.scrollWidth,
      fileInputs: [...document.querySelectorAll('input[type=file]:not([hidden])')].filter(node => node.offsetWidth)
        .map(node => ({ id: node.id, right: Math.round(node.getBoundingClientRect().right) })) };
  });
}

async function contrastSamples(page) {
  return page.evaluate(() => {
    const luminance = color => color.match(/\d+(?:\.\d+)?/g).slice(0, 3).reduce((sum, channel, i) => {
      const value = Number(channel) / 255;
      return sum + [0.2126, 0.7152, 0.0722][i] * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    }, 0);
    const probes = [['intro', '.intro p', ':root'], ['links', '.workspace-links a', ':root'],
      ['analyze', '.workspace .analyze', '.workspace .analyze'], ['planError', '.plan-panel .error', '.plan-panel'],
      ['filter', '.integrated-filters select', '.integrated-filters select']];
    return Object.fromEntries(probes.flatMap(([name, ink, fill]) => {
      const text = document.querySelector(ink), background = document.querySelector(fill);
      if (!text || !background) return [];
      const colors = [getComputedStyle(text).color, getComputedStyle(background).backgroundColor];
      const [dark, light] = colors.map(luminance).sort((a, b) => a - b);
      return [[name, { colors, ratio: Math.round((light + 0.05) / (dark + 0.05) * 100) / 100 }]];
    }));
  });
}

async function checkBrowserZoom() {
  const profile = await mkdtemp(join(output, 'chrome-profile-'));
  const position = process.env.SQL_TUNING_CHROME ? { executablePath: process.env.SQL_TUNING_CHROME } : { channel: 'chrome' };
  const context = await chromium.launchPersistentContext(profile, { ...position, headless: true, viewport: null,
    args: ['--window-size=1366,900'] });
  try {
    const settings = context.pages()[0];
    await settings.goto('chrome://settings/appearance');
    const zoom = settings.locator('select#zoomLevel, settings-dropdown-menu#pageZoom select');
    await zoom.waitFor();
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await page.route('**/*', route => isLoopback(route.request().url()) ? route.continue() : route.abort());
    await page.goto(total.url);
    const initialRatio = await page.evaluate(() => devicePixelRatio);
    data.zoom = [];
    for (const percent of [125, 150, 200]) {
      await zoom.selectOption({ label: percent + '%' });
      await page.bringToFront();
      await page.waitForFunction(ratio => Math.abs(devicePixelRatio - ratio) < 0.01, initialRatio * percent / 100);
      await runSql(page, sample);
      await finding(page, 'SQL002').waitFor();
      await openTuning(page);
      const panel = page.locator('.integrated-panel');
      await panel.getByRole('list', { name: '종합 검토 목록' }).getByRole('button', { name: /SQL002/ }).press('Enter');
      await panel.getByRole('region', { name: '종합 검토 상세', exact: true }).waitFor();
      data.zoom.push({ percent, devicePixelRatio: await page.evaluate(() => devicePixelRatio), ...await overflow(page) });
      await panel.evaluate(element => element.scrollIntoView({ block: 'start' }));
      await page.evaluate(frame);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const name = 'zoom-' + percent;
      await writeFile(join(output, name + '.png'), Buffer.from(shot.data, 'base64'));
      data.screens.push(name);
      await page.reload();
    }
    await cdp.detach();
  } finally { await context.close(); }
}

async function checkRecovery() {
  await withPage(total, async page => {
    const editor = page.getByRole('textbox', { name: 'T-SQL 입력' });
    const suffix = ' -- 합성😀';
    const submittedSql = async () => {
      const pending = page.waitForResponse(endpoint('/api/analyze'));
      await analyze(page);
      return (await pending).request().postDataJSON().sql;
    };
    await enterSql(page, sample);
    await editor.press('End');
    await page.evaluate(text => navigator.clipboard.writeText(text), suffix);
    await editor.press('Control+v');
    assert.equal(await submittedSql(), sample + suffix);
    await editor.press('Control+z');
    assert.equal(await submittedSql(), sample);
    await editor.press('Control+y');
    assert.equal(await submittedSql(), sample + suffix);
    await editor.press('Control+m');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => !document.activeElement.closest('.monaco-editor')), true);
    await page.keyboard.press('Shift+Tab');
    assert.equal(await editor.evaluate(node => node === document.activeElement), true);
    await editor.press('Control+m');
    data.checks.editor = 'undo, redo, tab and reverse tab';

    await page.route('**/api/analyze', route => route.abort('connectionrefused'), { times: 1 });
    await analyze(page);
    await page.getByRole('alert').filter({ hasText: 'API 실행 상태를 확인하세요' }).waitFor();
    assert.equal(await submittedSql(), sample + suffix);
    await finding(page, 'SQL002').waitFor();
    data.checks.connectionRecovery = true;

    const badPlans = [
      ['bad-encoding', '<?xml version="1.0" encoding="synthetic-unknown"?><ShowPlanXML />'],
      ['bad-format', '<ShowPlanXML xmlns="urn:synthetic:unsupported" />'],
    ];
    for (const [name, xml] of badPlans) {
      await upload(page, xml, name + '.sqlplan');
      await single(page).getByRole('alert').filter({ hasText: name }).waitFor();
      await capture(page, name, single(page));
    }
    await upload(page, schemaPlan(), 'workspace.sqlplan');
    await single(page).getByText('workspace.sqlplan 분석이 완료되었습니다.', { exact: true }).waitFor();
    data.checks.planRecovery = true;

    const longName = 'Synthetic_' + 'LongObject'.repeat(11);
    await applyDdl(page, 'USE SchemaLab; CREATE TABLE dbo.' + longName + ' (Id int NOT NULL);');
    const schema = schemaPanel(page);
    await schema.getByRole('button', { name: 'SchemaLab.dbo.' + longName }).waitFor();
    const ddl = 'USE SchemaLab;\n' + Array.from({ length: 2001 }, (_, n) => 'CREATE TABLE dbo.Limit' + n + '(Id int);').join('\n');
    await schema.getByRole('textbox', { name: '스키마 텍스트' }).fill(ddl);
    const pending = page.waitForResponse(endpoint('/api/schema/import'));
    await schema.getByRole('button', { name: '스키마 적용', exact: true }).click();
    assert.equal((await pending).status(), 400);
    await schema.getByRole('alert').filter({ hasText: /기존 스키마를 유지합니다/ }).waitFor();
    await schema.getByRole('button', { name: 'SchemaLab.dbo.' + longName }).waitFor();
    const size = await overflow(page);
    assert.equal(size.scrollWidth, size.width);
    data.checks.schemaLimit = { retained: true, nameLength: longName.length, width: size.width };
    await capture(page, 'schema-limit', schema);
  }, { width: 360, height: 800 });
}

async function checkDeepGraph() {
  await withPage(total, async page => {
    const node = (index, physical, children) => '<RelOp NodeId="' + index + '" PhysicalOp="' + physical + '" LogicalOp="' +
      physical + '" EstimateRows="1" EstimatedTotalSubtreeCost="1"><OutputList/>' + children + '</RelOp>';
    let tree = node(39, 'Table Scan', '<TableScan Ordered="false"><Object Table="[Synthetic]"/></TableScan>');
    for (let i = 38; i >= 0; i--) tree = node(i, 'Compute Scalar', '<ComputeScalar>' + tree + '</ComputeScalar>');
    const xml = '<ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan" Version="1.571" Build="16.0.1000.6">' +
      '<BatchSequence><Batch><Statements><StmtSimple StatementId="1" StatementType="SELECT"><QueryPlan>' +
      tree + '</QueryPlan></StmtSimple></Statements></Batch></BatchSequence></ShowPlanXML>';
    await upload(page, xml, 'deep-workspace.sqlplan');
    const pane = single(page);
    await pane.getByRole('button', { name: '그래프 보기', exact: true }).press('Enter');
    const canvas = graph(pane);
    const scan = canvas.getByRole('button', { name: /Table Scan.*39/ });
    await scan.press('Enter');
    await pane.getByRole('region', { name: '선택 연산자' }).getByRole('heading', { name: /Table Scan/ }).waitFor();
    assert.equal(await canvas.getByRole('button').count(), 40);
    await pane.getByRole('button', { name: '확대', exact: true }).press('Enter');
    await canvas.scrollIntoViewIfNeeded();
    const point = await canvas.evaluate(element => {
      const box = element.getBoundingClientRect();
      for (const x of [box.left + 12, box.right - 48]) {
        for (const y of [box.top + 12, box.bottom - 48]) {
          const target = document.elementFromPoint(x, y);
          if (element.contains(target) && !target.closest('[data-graph-index]')) return { x, y };
        }
      }
      return null;
    });
    assert.ok(point);
    const stage = canvas.locator('.plan-graph-stage');
    const before = await stage.getAttribute('style');
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(point.x + 36, point.y + 24, { steps: 6 });
    await page.mouse.up();
    await page.evaluate(frame);
    assert.notEqual(await stage.getAttribute('style'), before);
    await capture(page, 'deep-plan', canvas);
    await pane.getByRole('button', { name: '목록 보기', exact: true }).press('Enter');
    assert.equal(await canvas.count(), 0);
    data.checks.deepGraph = { nodes: 40, pointerDrag: true, returnedToList: true };
  });
}

async function runWorkspaceAudit() {
  await withPage(total, async (page, context, start) => {
    const editor = page.getByRole('textbox', { name: 'T-SQL 입력' });
    await editor.waitFor();
    data.timings.editorReady = Math.round(performance.now() - start);
    const cdp = await context.newCDPSession(page);
    const ax = await cdp.send('Accessibility.getFullAXTree');
    data.checks.headings = ax.nodes.filter(node => node.role?.value === 'heading' && !node.ignored)
      .map(node => node.name?.value);
    await cdp.detach();
    await capture(page, '01-start');
    await editor.focus();
    await editor.press('Control+m');
    await page.keyboard.press('Tab');
    data.checks.monacoTabExit = await page.evaluate(() => !document.activeElement.closest('.monaco-editor'));
    await editor.press('Control+m');
    await timed('sql', async () => {
      await runSql(page, sample);
      await finding(page, 'SQL002').waitFor();
    });
    await capture(page, '02-sql');
    await finding(page, 'SQL002').press('Enter');
    await page.locator('.monaco-editor .selected-text').first().waitFor();
    await timed('schema', () => applyDdl(page, ddl));
    await capture(page, '04-schema', schemaPanel(page));
    const card = page.locator('.finding').filter({ has: finding(page, 'SQL002') });
    await card.locator('details.rewrite-details > summary').press('Enter');
    await card.getByRole('button', { name: '개선 SQL 생성 및 검증' }).first().press('Enter');
    await card.locator('.rewrite-diff').first().waitFor();
    await capture(page, '05-rewrite', card.locator('.rewrite-diff').first());
    await upload(page, planWithNodes(500, 'many'), 'workspace-500.sqlplan');
    await timed('graph500', async () => {
      await single(page).getByRole('button', { name: '그래프 보기', exact: true }).press('Enter');
      await graph(single(page)).getByRole('button').last().waitFor();
      await page.evaluate(frame);
    });
    await capture(page, '03-graph', graph(single(page)));
    await upload(page, schemaPlan(), 'workspace.sqlplan');
    await timed('integrated', () => openTuning(page));
    const panel = page.locator('.integrated-panel');
    const row = panel.getByRole('list', { name: '종합 검토 목록' }).getByRole('button', { name: /SQL002/ }).first();
    await row.press('Enter');
    const detail = panel.getByRole('region', { name: '종합 검토 상세', exact: true });
    await detail.waitFor();
    data.checks.detailFocus = await detail.evaluate(el => el === document.activeElement);
    await capture(page, '06-integrated', panel);
    const writeup = report(page);
    await timed('report', async () => {
      await writeup.getByRole('button', { name: '보고서 미리보기', exact: true }).press('Enter');
      await writeup.getByRole('region', { name: '보고서 미리보기', exact: true }).waitFor();
    });
    const preview = writeup.getByRole('region', { name: '보고서 미리보기', exact: true });
    data.checks.previewFocus = await preview.evaluate(el => el === document.activeElement);
    await capture(page, '07-report', preview);
    await upload(page, '<invalid', 'invalid.sqlplan');
    const error = single(page).getByRole('alert');
    await error.waitFor();
    data.checks.contrast = await contrastSamples(page);
    await capture(page, '08-plan-error', single(page));
    data.checks.planRetained = await single(page).getByRole('heading', { name: '계획 요약', exact: true }).count() === 1;
    await upload(page, schemaPlan(), 'small.sqlplan');
    for (const [width, height] of [[1920,1080],[1366,768],[1280,800],[1024,800],[768,800],[360,800],[320,800]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(frame);
      data.sizes.push(await overflow(page));
      if (width === 360) {
        await page.evaluate(() => scrollTo(0, 0));
        await capture(page, '09-small');
        await capture(page, '10-small-integrated', panel);
        data.checks.listBelowSummaryPx = await panel.evaluate(el => {
          const list = el.querySelector('.integrated-items');
          return Math.round(list.getBoundingClientRect().top - el.getBoundingClientRect().top);
        });
        await capture(page, '11-small-project', project(page));
      }
    }
  }, { width: 1366, height: 768 });

  await withPage(total, async page => {
    const cases = predicateBenchmarkInputs();
    const dense = cases.at(-1);
    await enterBenchmarkSql(page, dense.sql);
    const pending = page.waitForResponse(endpoint('/api/analyze'));
    await timed('dense', async () => {
      await analyze(page);
      const json = await (await pending).json();
      data.checks.denseFindings = json.findings.length;
      await finding(page, json.findings[0].ruleId).first().waitFor();
    });
    await capture(page, '12-dense', page.getByRole('heading', { name: '분석 결과', exact: true }));
    if (!procedureFile) return;
    const large = await readFile(procedureFile, 'utf8');
    await enterBenchmarkSql(page, large);
    await timed('procedure', async () => {
      const pending = page.waitForResponse(endpoint('/api/analyze'));
      await analyze(page);
      const json = await (await pending).json();
      data.checks.procedure = { chars: large.length, statements: json.structure?.statements.length };
    });
    const proc = page.getByRole('region', { name: '프로시저 구조 분석' });
    await proc.locator('#procedure-heading').press('Enter');
    await capture(page, '13-procedure', proc);
  });
}

try {
  if (process.env.SQL_TUNING_AUDIT_ZOOM === '1') await checkBrowserZoom();
  else if (process.env.SQL_TUNING_AUDIT_RECOVERY === '1') await checkRecovery();
  else if (process.env.SQL_TUNING_AUDIT_GRAPH === '1') await checkDeepGraph();
  else await runWorkspaceAudit();
} finally {
  await total.stop();
  await writeFile(join(output, 'observations.json'), JSON.stringify(data, null, 2));
}
