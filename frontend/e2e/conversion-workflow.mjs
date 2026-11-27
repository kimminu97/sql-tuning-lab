import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { analyze, download, endpoint, enterSql, finding, fixture, holdResponse, payload, planInput, project, projectInput,
  report, runSql, withPage } from './support.mjs';

const privateMarker = /E2E_PRIVATE_CONVERSION|SYNTHETIC_EXPRESSION_MARKER|StatementText|<ShowPlanXML/;
const preview = page => report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
const cardFor = (page, locator) => page.locator('.finding').filter({ has: locator });
const activate = async (page, locator) => {
  await locator.focus();
  await page.keyboard.press('Enter');
};
export const xmlAttribute = sql => sql.replace(/[&<>"\r\n]/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\r': '&#13;', '\n': '&#10;' }[c]));
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

export async function checkSelection(page, button, expected) {
  await page.evaluate(() => navigator.clipboard.writeText('waiting for editor selection'));
  const start = performance.now();
  await activate(page, button);
  await page.locator('.monaco-editor .selected-text').first().waitFor();
  const displayed = performance.now() - start;
  await page.keyboard.press('Control+c');
  await page.waitForFunction(async text => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n') === text, expected);
  return displayed;
}

export async function conversionWorkflow(stack, page, t) {
  const joinCall = 'CONVERT(int, (A.Code))';
  const whereCall = 'CAST(B.Alt AS int)';
  const sql = [
    'SELECT A.Id FROM dbo.E2E_PRIVATE_CONVERSION_TABLE AS A',
    'JOIN dbo.SampleB B ON /* 한글 🚀 */ ' + joinCall + ' = B.Id',
    'WHERE CONVERT(int, A.Code) > @E2E_PRIVATE_CONVERSION_VALUE',
    '  AND CONVERT(int, A.Code) < 500',
    '  AND ' + whereCall + ' > 2 AND ' + whereCall + ' < 9;',
  ].join('\n');
  const response = await runSql(page, sql);
  const responseData = await response.json();
  const { structure, ...legacy } = responseData;
  assert.doesNotMatch(JSON.stringify(legacy), privateMarker);
  assert.equal(structure.objects.filter(item => item.name === '[dbo].[E2E_PRIVATE_CONVERSION_TABLE]').length, 1);
  const withoutLocalObjectName = { ...structure, objects: structure.objects.map(item =>
    item.name === '[dbo].[E2E_PRIVATE_CONVERSION_TABLE]' ? { ...item, name: null } : item) };
  assert.doesNotMatch(JSON.stringify(withoutLocalObjectName), privateMarker);
  assert.equal(responseData.parseSucceeded, true);
  const counts = Object.fromEntries(['SQL002', 'SQL007', 'SQL008'].map(id =>
    [id, responseData.findings.filter(f => f.ruleId === id).length]));
  assert.deepEqual(counts, { SQL002: 4, SQL007: 1, SQL008: 2 });
  const joined = responseData.findings.find(f => f.ruleId === 'SQL007');
  assert.deepEqual([joined.startLine, joined.startColumn, joined.endColumn],
    [2, sql.split('\n')[1].indexOf(joinCall) + 1, sql.split('\n')[1].indexOf(joinCall) + joinCall.length + 1]);
  const [joinGroup, whereGroup] = responseData.findings.filter(f => f.ruleId === 'SQL008');
  assert.deepEqual([joinGroup.startLine, joinGroup.startColumn], [joined.startLine, joined.startColumn]);
  assert.equal(whereGroup.startLine, 5);
  assert.match(joinGroup.message, /3회/);
  assert.match(whereGroup.message, /2회/);

  const seventh = finding(page, 'SQL007');
  const eighth = finding(page, 'SQL008');
  const navigation = await checkSelection(page, seventh, joinCall);
  await checkSelection(page, eighth.first(), joinCall);
  await checkSelection(page, eighth.last(), whereCall);
  t.diagnostic('keyboard finding to Monaco highlight ms=' + navigation.toFixed(1));

  const joinGroupCard = cardFor(page, eighth).filter({ hasText: /동일한 CONVERT.*3회/ });
  const whereGroupCard = cardFor(page, eighth).filter({ hasText: /동일한 CAST.*2회/ });
  for (const card of [cardFor(page, seventh), joinGroupCard, whereGroupCard]) {
    await card.getByText('적용 조건과 검증 체크리스트', { exact: true }).click();
    await card.getByText(/구문 패턴 인식 신뢰도.*실행 성능 미측정/).waitFor();
    await card.getByText('의미 변경 위험', { exact: true }).waitFor();
    assert.equal(await card.getByRole('button', { name: '후보 SQL 복사' }).count(), 0);
  }

  // Showplan matching uses exact statement text, including internal whitespace.
  const statement = sql.split('\n').join(' ').slice(0, -1);
  await runSql(page, statement);
  const sourcePlan = await readFile(fixture('comparison-before.sqlplan'), 'utf8');
  const plan = sourcePlan.replace('StatementText="SELECT Id FROM dbo.Sample"', 'StatementText="' + xmlAttribute(statement) + '"');
  assert.notEqual(plan, sourcePlan);
  const links = page.waitForResponse(endpoint('/api/sql-plan-links'));
  await planInput(page).setInputFiles(payload('conversion-join.sqlplan', plan));
  const linkResponse = await links;
  assert.equal(linkResponse.status(), 200);
  const card = cardFor(page, seventh);
  await card.getByText(/자동 확인된 일치/).waitFor();
  await card.getByRole('button', { name: '관련 실행계획 열기', exact: true }).click();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'plan-heading');

  const start = performance.now();
  await activate(page, report(page).getByRole('button', { name: '보고서 미리보기', exact: true }));
  const summary = preview(page).getByRole('table', { name: 'SQL 진단', exact: true });
  await summary.waitFor();
  t.diagnostic('conversion report preview ms=' + (performance.now() - start).toFixed(1));
  await summary.getByRole('row', { name: /SQL007.*1 미측정/ }).waitFor();
  await summary.getByRole('row', { name: /SQL008.*2 미측정/ }).waitFor();
  await preview(page).getByRole('checkbox').check();
  for (const [type, ext] of [['Markdown', 'md'], ['HTML', 'html']]) {
    const result = await download(page, preview(page).getByRole('button', { name: type + ' 다운로드' }), 'sql-tuning-report.' + ext);
    const content = result.bytes.toString('utf8').replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
    for (const claim of ['SQL007', 'SQL008', '미측정', 'Seek Predicate', '논리적 읽기']) assert.ok(content.includes(claim), claim);
    assert.doesNotMatch(content, privateMarker);
    assert.ok(!content.includes(joinCall));
  }
  const local = project(page);
  await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const saved = (await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/)).bytes;
  assert.doesNotMatch(saved.toString(), privateMarker);
  assert.equal(JSON.parse(saved.toString()).schemaVersion, 1);
  assert.deepEqual(JSON.parse(saved.toString()).content.snapshot.sql.diagnostics,
    [{ name: 'SQL002', count: 4 }, { name: 'SQL007', count: 1 }, { name: 'SQL008', count: 2 }]);

  await withPage(stack, async restored => {
    await projectInput(restored).setInputFiles(payload('conversion-check.sqltuning.json', saved, 'application/json'));
    await project(restored).getByText(/파일에서 불러옴/).waitFor();
    await report(restored).getByText('이전 분석 스냅샷', { exact: true }).click();
    const old = report(restored).getByRole('table', { name: '이전 SQL 진단 건수', exact: true });
    await old.getByRole('row', { name: 'SQL007 1', exact: true }).waitFor();
    assert.equal(await finding(restored, 'SQL007').count(), 0);
    const result = await runSql(restored, 'SELECT A.Id FROM dbo.SampleA A JOIN dbo.SampleB B ON TRY_CAST(A.Code AS int) = B.Id;');
    assert.equal((await result.json()).findings[0].ruleId, 'SQL007');
    await finding(restored, 'SQL007').waitFor();
    await old.getByRole('row', { name: 'SQL008 2', exact: true }).waitFor();
    assert.equal(await finding(restored, 'SQL008').count(), 0);
  });
}

const joinSql = count => ['SELECT A.Id FROM dbo.SampleA A',
  ...Array.from({ length: count }, (_, i) => 'JOIN dbo.SampleB B' + (i + 1) + ' ON CAST(A.Code AS int) = B' + (i + 1) + '.Id'),
  'WHERE CAST(A.Code AS int) > 0;'].join('\n');

export async function conversionScale(page, t) {
  const timings = [];
  for (const size of [2, 30, 120]) {
    const input = joinSql(size);
    const samples = [];
    await enterSql(page, input);
    for (let run = 0; run < 4; run++) {
      const start = performance.now();
      const response = page.waitForResponse(resp => new URL(resp.url()).pathname === '/api/analyze' && resp.request().method() === 'POST');
      await analyze(page);
      const result = await (await response).json();
      await page.getByText('검토 항목 ' + (size + 2) + '개', { exact: true }).waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (run) samples.push(performance.now() - start);
      assert.equal(result.findings.filter(f => f.ruleId === 'SQL007').length, size);
      assert.match(result.findings.find(f => f.ruleId === 'SQL008').message, new RegExp((size + 1) + '회'));
    }
    timings.push({ joins: size, chars: input.length, analysisToUiMs: Number(median(samples).toFixed(1)) });
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.getByRole('button', { name: '마지막 진단 페이지', exact: true }).press('Enter');
  await page.getByText('101–122 / 122', { exact: true }).waitFor();
  const navigation = await checkSelection(page, finding(page, 'SQL007').last(), 'CAST(A.Code AS int)');
  t.diagnostic('conversion UI benchmarks ' + JSON.stringify({ timings, lastOf120HighlightMs: Number(navigation.toFixed(1)) }));

  const held = await holdResponse(page, '/api/analyze');
  try {
    await analyze(page);
    assert.equal(await held.ready, 200);
    const result = await runSql(page, 'SELECT 37;');
    assert.equal((await result.json()).findings.length, 0);
    await held.finish();
    assert.equal(await finding(page, 'SQL007').count(), 0);
    assert.equal(await finding(page, 'SQL008').count(), 0);
  } finally { held.release(); }
}
