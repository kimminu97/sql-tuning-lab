import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { download, endpoint, finding, fixture, graph, payload, planInput, project, report, runSql, single } from './support.mjs';
import { planWithNodes } from './plan-diagnostics-workflow.mjs';

const planApi = '/api/execution-plan/analyze';
const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const planDiagnostics = page => single(page).getByRole('region', { name: '계획 진단', exact: true });
const rounded = value => Number(value.toFixed(1));

export async function verifyGoldenNavigation(page) {
  const { mixed } = JSON.parse(await readFile(new URL(
    '../../backend/SqlTuningLab.Tests/Fixtures/Golden/static-sql.json', import.meta.url), 'utf8'));
  const response = await runSql(page, mixed.sql);
  assert.equal((await response.json()).findings.length, mixed.expected.length);
  const positions = new Map();
  for (const { rule, token } of mixed.expected) {
    const index = positions.get(rule) ?? 0;
    positions.set(rule, index + 1);
    await page.evaluate(() => navigator.clipboard.writeText('WAIT_FOR_SELECTED_SQL'));
    await finding(page, rule).nth(index).focus();
    await page.keyboard.press('Enter');
    await page.locator('.monaco-editor .selected-text').first().waitFor();
    await page.keyboard.press('Control+c');
    await page.waitForFunction(async text => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n') === text, token);
  }

  const xml = (await readFile(fixture('diagnostics-2022.sqlplan'), 'utf8')).replace(' ActualEndOfScans="1"', '');
  const planResponse = page.waitForResponse(endpoint(planApi));
  await planInput(page).setInputFiles(payload('partial-counters.sqlplan', xml));
  const result = await (await planResponse).json();
  const first = result.statements[0];
  assert.equal(first.operators[0].actualToEstimatedRatio, 10);
  assert.equal(first.operators[0].cardinalityHoldReason, 'missing-end-scans');
  assert.equal(first.diagnostics.some(diagnostic => diagnostic.ruleId === 'PLAN003'), false);
  await planDiagnostics(page).getByText('PLAN001 3건 · PLAN002 4건 · PLAN003 1건', { exact: true }).waitFor();
  await single(page).getByRole('button', { name: '그래프 보기', exact: true }).click();
  await graph(single(page)).getByRole('button', { name: /Table Scan.*NodeId 0/, pressed: true }).waitFor();
  const detail = single(page).getByRole('region', { name: '선택 연산자', exact: true });
  await detail.getByText('10배 · 참고값', { exact: true }).waitFor();
  await detail.getByText('스캔 종료 횟수 미기록', { exact: true }).waitFor();
  assert.equal(await detail.getByText('행 수 차이 검토', { exact: true }).count(), 0);
}

export async function measureDenseDiagnostics(page, context, t) {
  const cdp = await context.newCDPSession(page);
  const used = async () => (await cdp.send('Runtime.getHeapUsage')).usedSize;
  try {
    const heapBefore = await used();
    const start = performance.now();
    const response = page.waitForResponse(endpoint(planApi));
    await planInput(page).setInputFiles(payload('golden-500.sqlplan', planWithNodes(500, 'many')));
    assert.equal((await response).status(), 200);
    const diagnostics = planDiagnostics(page);
    await diagnostics.getByText('PLAN001 1000건 · PLAN002 500건 · PLAN003 500건', { exact: true }).waitFor();
    await page.evaluate(frames);
    const visible = rounded(performance.now() - start);

    const cards = diagnostics.locator('.plan-diagnostic-list > li');
    assert.equal(await cards.count(), 30);
    const next = diagnostics.getByRole('button', { name: '다음 계획 진단' });
    const pageStart = performance.now();
    await next.focus();
    await page.keyboard.press('Enter');
    await diagnostics.getByText('31–60 / 2000', { exact: true }).waitFor();
    await page.evaluate(frames);
    const pageMs = rounded(performance.now() - pageStart);

    const card = cards.first().getByRole('button').first();
    await card.focus();
    const graphStart = performance.now();
    await page.keyboard.press('Enter');
    await graph(single(page)).getByRole('button', { pressed: true }).waitFor();
    await page.evaluate(frames);
    const graphMs = rounded(performance.now() - graphStart);

    const reportStart = performance.now();
    await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
    const preview = report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
    await preview.getByRole('table', { name: '계획 진단 요약' }).getByRole('row', { name: /PLAN001.*1000/ }).waitFor();
    await page.evaluate(frames);
    const reportMs = rounded(performance.now() - reportStart);

    const local = project(page);
    await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
    await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
    const saveStart = performance.now();
    const saved = await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
    const snapshot = JSON.parse(saved.bytes.toString()).content.snapshot.plan.diagnostics.rules;
    assert.deepEqual(snapshot.map(item => item.count), [1000, 500, 500]);
    assert.doesNotMatch(saved.bytes.toString(), /<ShowPlanXML|StatementText|CONVERT_IMPLICIT\(/);
    const heapAfter = await used();
    t.diagnostic('dense plan UI ' + JSON.stringify({ visibleMs: visible, nextPageMs: pageMs, graphMs, reportMs,
      jsonDownloadMs: rounded(performance.now() - saveStart), bytes: saved.bytes.length,
      heapBeforeMiB: rounded(heapBefore / 2 ** 20), heapAfterMiB: rounded(heapAfter / 2 ** 20) }));
  } finally { await cdp.detach(); }
}
