import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { checkSelection, xmlAttribute } from './conversion-workflow.mjs';
import { analyze, download, endpoint, enterSql, finding, fixture, holdResponse, payload, planInput, project,
  projectInput, report, runSql, single, withPage } from './support.mjs';

const card = (page, rule) => page.locator('.finding').filter({ has: finding(page, rule) });
const rewrite = (row, label) => row.getByRole('region', { name: label, exact: true });
const open = row => row.locator('details.rewrite-details > summary').press('Enter');
const generate = item => item.getByRole('button', { name: '개선 SQL 생성 및 검증', exact: true }).press('Enter');
const compare = item => item.getByLabel('변경 전후 비교');
const confirm = item => item.getByText('ScriptDom 구문·AST 검증 통과 · 결과 동등성 미검증 · 실제 성능 미측정', { exact: true }).waitFor();
const summary = page => page.getByLabel('개선 후보 전체 집계');

async function verifyClipboard(page, expected) {
  await page.waitForFunction(async text => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n') === text, expected);
}

export async function rewriteDates(page) {
  const atom = 'YEAR(A.Stamp) = 2026 AND MONTH(A.Stamp) = 12';
  const sql = "-- 한글 🚀\r\nSELECT N'한글🚀' AS Label FROM dbo.Sample A WHERE " + atom + ' AND A.Id > 0;';
  const data = await (await runSql(page, sql)).json();
  const loaded = data.rewrites.find(option => option.pattern === 'month-range');
  assert.equal(loaded.range.startLine, 2);
  assert.equal(loaded.overlapsAnother, true);
  await summary(page).filter({ hasText: /구문 검증 완료 0개/ }).waitFor();
  const row = card(page, 'SQL002').first();
  await open(row);
  const item = rewrite(row, 'YEAR·MONTH 월 범위');
  assert.equal(await item.getByRole('button', { name: '개선 조건식 복사' }).count(), 0);
  await generate(item);
  await confirm(item);
  const after = "(A.Stamp >= '20261201' AND A.Stamp < '20270101')";
  assert.equal(await compare(item).locator('del').textContent(), atom);
  assert.equal(await compare(item).locator('ins').textContent(), after);
  await item.getByRole('button', { name: '개선 조건식 복사' }).press('Enter');
  await verifyClipboard(page, after);
  await item.getByRole('button', { name: '전체 문장 비교' }).click();
  const whole = sql.split('\r\n')[1].replace(atom, after);
  assert.equal(await item.getByLabel('전체 문장 전후 비교').locator('code').last().textContent(), whole);
  await item.getByRole('button', { name: '검토용 전체 문장 복사' }).press('Enter');
  await verifyClipboard(page, whole);
  await checkSelection(page, item.getByRole('button', { name: '변경 범위로 이동' }), atom);
  await summary(page).filter({ hasText: /구문 검증 완료 1개/ }).waitFor();
  assert.equal(await page.locator('.monaco-editor').count(), 1);
  const next = page.waitForResponse(endpoint('/api/analyze'));
  await analyze(page);
  assert.equal(JSON.parse((await next).request().postData()).sql, sql.replaceAll('\r\n', '\n'));
}

export async function rewriteNullAndAntiJoin(page) {
  const sql = [
    'SELECT A.Id FROM dbo.Sample A WHERE A.Id NOT IN (SELECT B.Id FROM dbo.Omit B WHERE B.Flag=1 OR B.Flag=2);',
    'SELECT Id FROM dbo.Sample WHERE ISNULL(Id, 0)=0;',
    'SELECT Id FROM dbo.Sample WHERE COALESCE(Id, 0)=0;',
    'SELECT Id FROM dbo.Sample WHERE ISNULL(Id, 0)=1;',
    'SELECT A.Id FROM dbo.Sample A WHERE A.Id NOT IN (SELECT TOP(1) B.Id FROM dbo.Omit B);',
  ].join('\n');
  await runSql(page, sql);
  await open(card(page, 'SQL004').first());
  const anti = rewrite(card(page, 'SQL004').first(), 'NOT IN → NOT EXISTS');
  await generate(anti);
  await confirm(anti);
  await anti.getByText(/외부 비교 컬럼과 내부 결과가 모두 NULL/).waitFor();
  await anti.getByText(/외부 NULL은 내부 집합이 비어 있을 때/).waitFor();
  assert.match(await compare(anti).locator('ins').textContent(), /WHERE \(B.Flag=1 OR B.Flag=2\) AND B.Id = A.Id/);
  for (const [index, label] of [[0, 'ISNULL 정수 비교'], [1, 'COALESCE 정수 비교']]) {
    const row = card(page, 'SQL009').nth(index);
    await open(row);
    const current = rewrite(row, label);
    await generate(current);
    await confirm(current);
    await current.getByText('이 컬럼의 실제 자료형이 int인지 확인하세요.').waitFor();
    assert.equal(await compare(current).locator('ins').textContent(), '(Id = 0 OR Id IS NULL)');
  }
  await open(card(page, 'SQL004').last());
  await card(page, 'SQL004').last().getByText(/별칭, 비교 컬럼 또는 내부 SELECT/).waitFor();
  assert.equal(await card(page, 'SQL004').last().getByRole('button', { name: '개선 SQL 생성 및 검증' }).count(), 0);
  await open(card(page, 'SQL009').last());
  await card(page, 'SQL009').last().getByText(/지원하는 AST 패턴/).waitFor();
}

export async function rewriteOptional(page) {
  const sql = [
    'SELECT TOP(5) A.Id FROM dbo.Sample A WHERE A.Flag=1 AND (A.Id=@p OR @p IS NULL) ORDER BY A.Id;',
    'SELECT Id FROM dbo.Sample WHERE @p=0 OR Id=@p;',
    'SELECT Id FROM dbo.Sample WHERE (@p IS NULL OR Id=@p) AND (@q IS NULL OR Flag=@q);',
  ].join('\n');
  await runSql(page, sql);
  const row = card(page, 'SQL011').first();
  await open(row);
  const item = rewrite(row, 'NULL 기반 IF/ELSE');
  await generate(item);
  await confirm(item);
  const after = await compare(item).locator('ins').textContent();
  assert.match(after, /^IF @p IS NULL/);
  assert.equal((after.match(/SELECT TOP\(5\)/g) ?? []).length, 2);
  assert.equal((after.match(/ORDER BY A.Id/g) ?? []).length, 2);
  assert.match(after, /WHERE A.Flag=1 ORDER BY/);
  assert.match(after, /WHERE A.Flag=1 AND \(A.Id=@p\) ORDER BY/);
  await item.getByRole('button', { name: '분기 초안 복사' }).click();
  await verifyClipboard(page, after);
  await open(card(page, 'SQL011').nth(1));
  await card(page, 'SQL011').nth(1).getByText(/센티널은 NULL 기반/).waitFor();
  await open(card(page, 'SQL011').nth(2));
  await card(page, 'SQL011').nth(2).getByText(/여러 선택 조건/).waitFor();
}

export async function rewriteProcedureAndPlan(page) {
  const main = 'SELECT * FROM dbo.SyntheticIndexReview WHERE ISNULL(Id,0)=0;';
  await runSql(page, [main, 'GO', 'CREATE PROC dbo.P AS BEGIN', 'CREATE TABLE #T (Id int);',
    'UPDATE #T SET Id=Id+1;', 'UPDATE #T SET Id=Id+2;', 'SELECT * FROM #T;', 'SELECT Id FROM #T;', 'END;'].join('\n'));
  const panel = page.getByRole('region', { name: '프로시저 구조 분석' });
  await panel.locator('#procedure-heading').click();
  await panel.getByRole('button', { name: '구조 검토 후보' }).click();
  const heading = panel.getByText('임시 테이블 반복 UPDATE · 근거 2개', { exact: true });
  await heading.click();
  const group = heading.locator('..');
  await group.getByText(/앞선 변경 의존성, 트리거/).waitFor();
  assert.equal(await group.getByRole('button', { name: /병합/ }).count(), 0);
  await group.getByRole('button', { name: /문장 5.*UPDATE/ }).press('Enter');
  await page.locator('.monaco-editor .selected-text').first().waitFor();
  const xml = (await readFile(fixture('index-candidates-2022.sqlplan'), 'utf8'))
    .replace('SELECT * FROM dbo.SyntheticIndexReview;', xmlAttribute(main));
  const uploaded = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
  await planInput(page).setInputFiles(payload('rewrite-link.sqlplan', xml));
  assert.equal((await uploaded).status(), 200);
  const rule = card(page, 'SQL009');
  await rule.getByText(/자동 확인된 일치/).waitFor();
  await rule.getByRole('button', { name: '연결 문장 병목 근거' }).click();
  await single(page).locator('.bottleneck-panel[open]').waitFor();
  await rule.getByRole('button', { name: '연결 문장 인덱스 근거' }).click();
  await single(page).getByText(/연결된 계획 문장 1의 근거만/).waitFor();
}

export async function rewriteExport(stack, page) {
  const sql = "SELECT Id FROM dbo.REWRITE_PRIVATE_TABLE WHERE ISNULL(REWRITE_PRIVATE_COLUMN,0)=0;";
  await runSql(page, sql);
  const row = card(page, 'SQL009');
  await open(row);
  const item = rewrite(row, 'ISNULL 정수 비교');
  await generate(item);
  await confirm(item);
  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  const preview = report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
  await preview.getByRole('table', { name: '개선 SQL 후보 요약' }).getByRole('row', { name: '구문·AST 검증 완료 1' }).waitFor();
  await preview.getByRole('checkbox').check();
  for (const [format, ext] of [['Markdown', 'md'], ['HTML', 'html']]) {
    const file = await download(page, preview.getByRole('button', { name: format + ' 다운로드' }), 'sql-tuning-report.' + ext);
    assert.match(file.bytes.toString(), /개선 SQL 후보 요약/);
    assert.doesNotMatch(file.bytes.toString(), /REWRITE_PRIVATE_|sourceStart|candidateSql/i);
  }
  const local = project(page);
  await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const { bytes } = await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
  assert.doesNotMatch(bytes.toString(), /REWRITE_PRIVATE_|sourceStart|candidateSql/i);
  assert.equal(JSON.parse(bytes).content.snapshot.sql.rewrites.validated, 1);
  await withPage(stack, async fresh => {
    await projectInput(fresh).setInputFiles(payload('rewrite.sqltuning.json', bytes, 'application/json'));
    await project(fresh).getByText(/파일에서 불러옴/).waitFor();
    await report(fresh).getByText('이전 분석 스냅샷', { exact: true }).click();
    await report(fresh).getByRole('table', { name: '이전 스냅샷 · 개선 SQL 후보 요약' }).waitFor();
    assert.equal(await fresh.locator('.rewrite-details').count(), 0);
  });
}

export async function rewriteStaleAndScale(page) {
  const sql = Array.from({ length: 101 }, (_, index) => 'SELECT Id FROM dbo.T WHERE CAST(D AS date)=\'20260101\' AND Id=' + index + ';').join('\n');
  const data = await (await runSql(page, sql)).json();
  assert.equal(data.rewrites.filter(option => option.state === 'eligible').length, 101);
  await summary(page).filter({ hasText: /생성 가능 진단 101개/ }).waitFor();
  assert.equal(await page.locator('.rewrite-diff').count(), 0);
  await page.getByRole('button', { name: '다음 진단 페이지' }).press('Enter');
  await page.getByText('51–100 / 101', { exact: true }).waitFor();
  const row = card(page, 'SQL002').first();
  const delayed = await holdResponse(page, '/api/analyze/rewrite');
  try {
    await open(row);
    await generate(rewrite(row, 'CAST 날짜 범위'));
    assert.equal(await delayed.ready, 200);
    await enterSql(page, 'SELECT Id FROM dbo.LatestSample;');
    await delayed.finish();
    assert.equal(await page.locator('.rewrite-details').count(), 0);
    await runSql(page, 'SELECT Id FROM dbo.LatestSample;');
    await summary(page).filter({ hasText: /구문 검증 완료 0개/ }).waitFor();
    assert.equal(await page.locator('.rewrite-diff').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 3), true);
  } finally { delayed.release(); }
}
