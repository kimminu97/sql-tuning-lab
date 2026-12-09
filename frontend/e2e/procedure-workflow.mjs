import assert from 'node:assert/strict';
import { analyze, download, enterSql, finding, holdResponse, payload, project, projectInput, report, runSql, single,
  uploadPlan, withPage } from './support.mjs';

const panel = page => page.getByRole('region', { name: '프로시저 구조 분석' });
const summary = page => panel(page).locator('#procedure-heading');
const detail = page => panel(page).getByLabel('선택한 문장 상세');
const tab = (page, name) => panel(page).getByRole('button', { name, exact: true });
const rows = page => panel(page).getByRole('list', { name: '구조 문장 목록' });

export async function procedureHierarchy(page) {
  const sql = "-- 한글 🧪\r\nCREATE PROCEDURE dbo.Sample AS\r\nBEGIN\r\n SELECT N'😀'; SELECT * FROM dbo.Input;\r\nEND;";
  const result = await (await runSql(page, sql)).json();
  assert.equal(result.structure.statements.length, 4);
  assert.deepEqual(result.structure.statements[3].findingIndexes, [0]);
  await summary(page).focus();
  await summary(page).press('Enter');
  await tab(page, '문장 트리').click();
  await tab(page, '하위 문장 1개 보기').click();
  await tab(page, '하위 문장 2개 보기').click();
  await panel(page).getByRole('button', { name: '문장 4 · SELECT', exact: true }).press('Enter');
  await detail(page).getByRole('button', { name: /읽기 · \[dbo\].\[Input\]/ }).waitFor();
  await page.locator('.monaco-editor .selected-text').first().waitFor();
  await page.keyboard.press('Control+c');
  await page.waitForFunction(async () => (await navigator.clipboard.readText()) === 'SELECT * FROM dbo.Input;');
  const card = page.locator('.finding').filter({ has: finding(page, 'SQL001') });
  await card.getByRole('button', { name: '구조에서 문장 열기' }).press('Enter');
  await detail(page).getByText('관련 SQL 진단 1개').click();
  await detail(page).getByRole('button', { name: /^SQL001/ }).press('Enter');
  await page.keyboard.press('Control+c');
  await page.waitForFunction(async () => (await navigator.clipboard.readText()) === '*');
  assert.equal(await page.locator('.monaco-editor').count(), 1);
  assert.equal(await page.getByRole('textbox', { name: 'T-SQL 입력' }).count(), 1);
}

export async function procedureTemps(page) {
  const sql = [
    'CREATE TABLE #work (Id int PRIMARY KEY);', 'SELECT Id INTO #copy FROM dbo.Input;',
    'INSERT #work SELECT Id FROM #copy;', 'INSERT #work VALUES (42);',
    'UPDATE #work SET Id = Id + 1;', 'UPDATE #work SET Id = Id + 2;', 'SELECT Id FROM #work;',
    'DROP TABLE IF EXISTS #work;', 'SELECT Id FROM #caller;',
  ].join('\n');
  await runSql(page, sql);
  await summary(page).click();
  await tab(page, '객체 및 임시 객체').click();
  await panel(page).getByRole('combobox', { name: '객체 유형' }).selectOption('local-temp');
  await panel(page).getByText('3개 객체', { exact: true }).waitFor();
  await tab(page, '#work').click();
  await panel(page).getByText('INSERT 대상 · 문장 2개', { exact: true }).waitFor();
  await panel(page).getByRole('button', { name: /삭제 · #work · 8:22/ }).press('Enter');
  await page.locator('.monaco-editor .selected-text').first().waitFor();
  await tab(page, '#caller').click();
  await panel(page).getByText(/외부 배치가 준비했을 수 있습니다/).waitFor();
  await tab(page, '구조 검토 후보').click();
  await panel(page).getByText('임시 테이블 반복 UPDATE · 근거 2개', { exact: true }).click();
  await panel(page).getByText(/컬럼 의존성, NULL/).waitFor();
  await tab(page, '문장 5 · UPDATE').click();
  await detail(page).getByRole('heading', { name: '문장 5 · UPDATE' }).waitFor();
}

export async function procedureFinalAccuracy(page) {
  const update = 'UPDATE t SET t.Id=s.Id FROM dbo.Source s JOIN #t t ON t.Id=s.Id;';
  const data = await (await runSql(page, [
    '-- 한글 🧪', 'CREATE TABLE #t(Id int);', update, 'DROP TABLE #t;', 'CREATE TABLE #t(Id bigint);',
    'IF @Flag=1 UPDATE #t SET Id=2; ELSE UPDATE #t SET Id=3;',
    'DELETE t FROM dbo.Source s JOIN #t t ON t.Id=s.Id;',
  ].join('\r\n'))).json();
  const temp = data.structure.objects.find(object => object.name === '#t');
  assert.equal(temp.columns, null);
  assert.equal(data.structure.reviews.filter(review => review.kind === 'temp-repeated-update').length, 0);
  await summary(page).press('Enter');
  await rows(page).getByRole('button', { name: '문장 2 · UPDATE', exact: true }).press('Enter');
  await detail(page).getByRole('button', { name: /^UPDATE 대상 · #t/ }).waitFor();
  await page.keyboard.press('Control+c');
  await page.waitForFunction(async expected => (await navigator.clipboard.readText()) === expected, update);
  await tab(page, '객체 및 임시 객체').press('Enter');
  await tab(page, '#t').press('Enter');
  await panel(page).getByText(/이름 재사용에 따른 실제 생존 범위 미확인/).waitFor();
  await tab(page, '데이터 흐름').press('Enter');
  const list = panel(page).locator('.structure-flow ul');
  await list.getByText(/문장 2 · UPDATE → #t · 쓰기/).waitFor();
  await list.getByText(/문장 8 · DELETE → #t · 쓰기/).waitFor();
  await panel(page).getByText('관계 그래프 열기', { exact: true }).press('Enter');
  await panel(page).getByLabel('객체와 문장 데이터 흐름 그래프').getByRole('button', { name: '문장 8 · DELETE' }).press('Enter');
  await detail(page).getByRole('heading', { name: '문장 8 · DELETE' }).waitFor();
}

export async function procedureControls(page) {
  const sql = [
    'DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT Id FROM dbo.Input;', 'OPEN c;',
    'BEGIN TRY', ' WHILE 1=1', ' BEGIN', '  IF 2=2 FETCH NEXT FROM c;', "  ELSE EXEC (N'PROCEDURE_PRIVATE_LOOP_TEXT');",
    '  BREAK;', ' END', 'END TRY', 'BEGIN CATCH', ' THROW;', 'END CATCH;', 'CLOSE c;', 'DEALLOCATE c;',
  ].join('\n');
  const data = await (await runSql(page, sql)).json();
  const fetch = data.structure.statements.find(node => node.kind === 'FetchCursorStatement');
  assert.deepEqual(fetch.context.map(frame => frame.kind), ['try', 'while', 'if']);
  assert.doesNotMatch(JSON.stringify(data.structure), /PROCEDURE_PRIVATE_/);
  await summary(page).click();
  await rows(page).getByRole('button', { name: / · FETCH$/ }).click();
  await detail(page).getByRole('button', { name: /^WHILE 내부/ }).waitFor();
  await detail(page).getByRole('button', { name: /^IF 분기/ }).waitFor();
  await rows(page).getByRole('button', { name: / · EXECUTE$/ }).click();
  await detail(page).getByText(/상수 문자열 동적 호출/).waitFor();
  await rows(page).getByRole('button', { name: / · THROW$/ }).click();
  await detail(page).getByRole('button', { name: /^CATCH/ }).waitFor();
  await tab(page, '객체 및 임시 객체').click();
  await tab(page, 'c').click();
  await panel(page).getByText(/커서 옵션 · Local, FastForward/).waitFor();
  await panel(page).getByText('구조 해석의 한계', { exact: true }).click();
  await panel(page).getByText(/실제 실행 경로, 횟수/).waitFor();
}

export async function procedureFlow(page) {
  const sql = 'SELECT Id INTO #work FROM dbo.Input; UPDATE w SET Id=s.Id FROM #work AS w JOIN dbo.Input AS s ON w.Id=s.Id; SELECT Id FROM #work;';
  await runSql(page, sql);
  await summary(page).click();
  await tab(page, '데이터 흐름').click();
  const list = panel(page).locator('.structure-flow ul');
  await list.getByText(/\[dbo\].\[Input\] → 문장 1 · SELECT INTO · 읽기/).waitFor();
  await list.getByText(/#work → 문장 2 · UPDATE · 읽기/).waitFor();
  await list.getByText(/문장 2 · UPDATE → #work · 쓰기/).waitFor();
  await list.getByText(/문장 3.*→.*결과 반환 가능/).waitFor();
  await panel(page).getByText('관계 그래프 열기', { exact: true }).click();
  await panel(page).getByLabel('객체와 문장 데이터 흐름 그래프').getByRole('button', { name: '문장 2 · UPDATE' }).click();
  await detail(page).getByRole('heading', { name: '문장 2 · UPDATE' }).waitFor();

  const long = Array.from({ length: 251 }, (_, i) => 'SELECT Id FROM dbo.Table' + i + ';').join('\n');
  await runSql(page, long);
  await summary(page).click();
  await tab(page, '데이터 흐름').click();
  await panel(page).getByText(/표시 한도 500개를 넘습니다/).waitFor();
  await tab(page, '다음 페이지').press('Enter');
  await panel(page).getByText('26–50 / 502', { exact: true }).waitFor();
  await tab(page, '문장 목록').click();
  await rows(page).getByRole('button', { name: '문장 1 · SELECT', exact: true }).click();
  await tab(page, '데이터 흐름').click();
  await panel(page).getByRole('combobox', { name: '관계 범위' }).selectOption('stmt-1');
  await panel(page).getByText(/노드 3개 · 관계 2개/).waitFor();
}

export async function procedureLinksExports(stack, page) {
  const sql = "SELECT * FROM dbo.SyntheticIndexReview;\nSELECT Id FROM dbo.OnlyLocal;\nGO\nCREATE OR ALTER PROC dbo.PROCEDURE_PRIVATE_NAME AS EXEC(N'PROCEDURE_PRIVATE_BODY');";
  const analysis = await (await runSql(page, sql)).json();
  const plan = await uploadPlan(page, 'index-candidates-2022.sqlplan');
  await summary(page).click();
  await rows(page).getByRole('button', { name: '문장 1 · SELECT', exact: true }).click();
  await detail(page).getByText(/연결된 실행계획 근거 · 기존 자동 연결/).click();
  await detail(page).getByText(/QueryPlan 1 · CPU/).waitFor();
  await detail(page).getByRole('button', { name: '연결된 병목·읽기 근거 열기' }).click();
  await single(page).locator('.bottleneck-panel[open]').waitFor();
  await detail(page).getByRole('button', { name: '연결된 인덱스 검토 열기' }).click();
  await single(page).getByText(/연결된 계획 문장 1의 근거만/).waitFor();
  await rows(page).getByRole('button', { name: / · EXECUTE$/ }).click();
  assert.equal(await detail(page).getByText(/연결된 실행계획 근거/).count(), 0);
  await rows(page).getByRole('button', { name: '문장 2 · SELECT', exact: true }).click();
  assert.equal(await detail(page).getByText(/연결된 실행계획 근거/).count(), 0);
  const links = page.getByRole('region', { name: 'SQL · 실행계획 문장 연결' });
  await links.getByLabel('SQL 문장 선택').selectOption(analysis.statements[1].statementKey);
  await links.getByLabel('연결할 실행계획 문장').selectOption(plan.statements[1].statementKey);
  await links.getByRole('button', { name: '사용자 지정 연결 저장' }).click();
  await detail(page).getByText('연결된 실행계획 근거 · 사용자 확인', { exact: true }).waitFor();

  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  const preview = report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
  await preview.getByRole('table', { name: '프로시저 구조 요약', exact: true }).getByRole('row', { name: '문장 노드 4' }).waitFor();
  await preview.getByText('구조 문장과 실행계획 연결 · 자동 1개 · 사용자 확인 1개').waitFor();
  await preview.getByRole('checkbox').check();
  for (const [format, ext] of [['Markdown', 'md'], ['HTML', 'html']]) {
    const { bytes } = await download(page, preview.getByRole('button', { name: format + ' 다운로드' }), 'sql-tuning-report.' + ext);
    assert.match(bytes.toString(), /프로시저 구조 요약/);
    assert.doesNotMatch(bytes.toString(), /PROCEDURE_PRIVATE_|SyntheticIndexReview|OnlyLocal|stmt-[0-9]/i);
  }
  const local = project(page);
  await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const { bytes } = await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
  assert.doesNotMatch(bytes.toString(), /PROCEDURE_PRIVATE_|SyntheticIndexReview|OnlyLocal|stmt-[0-9]/i);
  assert.equal(JSON.parse(bytes.toString()).content.snapshot.sql.structure.statementCount, 4);
  await withPage(stack, async fresh => {
    await projectInput(fresh).setInputFiles(payload('structure.sqltuning.json', bytes, 'application/json'));
    await project(fresh).getByText(/파일에서 불러옴/).waitFor();
    await report(fresh).getByText('이전 분석 스냅샷', { exact: true }).click();
    await report(fresh).getByRole('table', { name: /이전 스냅샷 · 프로시저 구조 요약/ }).waitFor();
    assert.equal(await panel(fresh).count(), 0);
  });
  await uploadPlan(page, 'bottleneck-2022.sqlplan');
  assert.equal(await detail(page).getByText(/연결된 실행계획 근거/).count(), 0);
}

export async function procedureRace(page) {
  const held = await holdResponse(page, '/api/analyze');
  const name = 'LatestSample' + 'LongIdentifier'.repeat(7);
  const currentSql = 'SELECT Id FROM dbo.' + name + ';';
  try {
    await enterSql(page, 'SELECT * FROM dbo.PROCEDURE_PRIVATE_STALE;');
    await analyze(page);
    assert.equal(await held.ready, 200);
    await enterSql(page, currentSql);
    assert.equal(await panel(page).count(), 0);
    await held.finish();
    const latest = await (await runSql(page, currentSql)).json();
    assert.equal(latest.parseSucceeded, true);
    assert.equal(latest.structure.objects[0].name, '[dbo].[' + name + ']');
    await summary(page).waitFor();
    await summary(page).click();
    await tab(page, '객체 및 임시 객체').click();
    await tab(page, '[dbo].[' + name + ']').press('Enter');
    assert.equal(await panel(page).getByText(/PROCEDURE_PRIVATE_STALE/).count(), 0);
    assert.equal(await page.locator('.monaco-editor').count(), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 3), true);
  } finally { held.release(); }
}
