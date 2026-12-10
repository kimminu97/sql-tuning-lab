import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { applyDdl, schemaPanel, schemaPlan } from './schema-workflow.mjs';
import { confirmScope, selectRun, showIntegration } from './correlation-workflow.mjs';
import { analyze, download, endpoint, enterSql, fixture, holdResponse, payload, planInput, project, projectInput,
  report, runSql, single, uploadPair, withPage } from './support.mjs';

const panel = page => page.locator('.integrated-panel');
export async function openTuning(page) {
  if (await panel(page).getAttribute('open') === null)
    await panel(page).locator(':scope > summary').press('Enter');
  await panel(page).locator('.integrated-body').waitFor();
}
const detail = page => panel(page).getByRole('region', { name: '종합 검토 상세', exact: true });
const rows = page => panel(page).getByRole('list', { name: '종합 검토 목록' });
const ddl = (type = 'int') => 'USE SchemaLab; CREATE TABLE dbo.INTEGRATED_PRIVATE_T (Id int NOT NULL, K ' + type + ' NULL, D datetime2 NOT NULL);';
const query = 'SELECT Id FROM dbo.INTEGRATED_PRIVATE_T WHERE ISNULL(K,0)=0;';
const time = (cpu, elapsed, reads, ahead = 0) => 'SQL Server Execution Times:\n CPU time = ' + cpu + ' ms, elapsed time = ' + elapsed +
  " ms.\nTable 'INTEGRATED_PRIVATE_METRIC'. Scan count 1, logical reads " + reads + ', physical reads 0, read-ahead reads ' + ahead + '.';

const openRow = (page, name) => rows(page).getByRole('button', { name }).first().press('Enter');
const showDraft = async page => {
  await detail(page).getByText(/^조건부 개선 SQL ·/).press('Enter');
  await detail(page).getByText('SQL 초안 검토 열기', { exact: true }).press('Enter');
};
async function uploadText(page, xml, name = 'integrated.sqlplan') {
  const response = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
  await planInput(page).setInputFiles(payload(name, xml));
  assert.equal((await response).status(), 200);
  await single(page).getByText(name + ' 분석이 완료되었습니다.', { exact: true }).waitFor();
}
async function selectManual(page, key = 'b1/s1') {
  await page.getByLabel('연결할 실행계획 문장').selectOption(key);
  await page.getByRole('button', { name: '사용자 지정 연결 저장' }).press('Enter');
}

export async function integratedOverview(page) {
  await runSql(page, 'SELECT Id FROM dbo.T WHERE YEAR(D)=2026;');
  await uploadText(page, schemaPlan());
  await applyDdl(page, 'USE SchemaLab; CREATE TABLE dbo.T (Id int NOT NULL, D datetime2 NOT NULL, K int NULL, V varchar(30));');
  await selectManual(page);
  await selectRun(page, time(200, 600, 1000), '전');
  await openTuning(page);
  const source = panel(page).getByLabel('종합 분석 자료 현황');
  await source.getByText('SQL · 분석 완료').waitFor();
  await source.getByText('문장 연결 · 확인된 범위').waitFor();
  await openRow(page, /SQL002/);
  await detail(page).getByText(/변경 후 계획 재분석 권장/).waitFor();
  await detail(page).getByText(/스키마 · 컬럼 자료형/).waitFor();
  await detail(page).getByRole('button', { name: '스키마 객체 확인' }).press('Enter');
  await schemaPanel(page).getByRole('button', { name: 'SchemaLab.dbo.T' }).evaluate(el => {
    if (el !== document.activeElement) throw new Error('The resolved schema object did not receive focus.');
  });
  await detail(page).getByRole('button', { name: 'Monaco 원문으로 이동' }).press('Enter');
  await page.locator('.monaco-editor .selected-text').first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 3), true);
}

export async function integratedRewrite(page) {
  const statement = 'SELECT Id FROM dbo.INTEGRATED_PRIVATE_T WHERE YEAR(D)=2026;';
  await applyDdl(page, ddl());
  await runSql(page, statement);
  await openTuning(page);
  await openRow(page, /SQL002/);
  await showDraft(page);
  const generated = page.waitForResponse(endpoint('/api/analyze/rewrite'));
  await detail(page).getByRole('button', { name: '개선 SQL 생성 및 검증' }).press('Enter');
  const data = await (await generated).json();
  assert.equal(data.validation, 'passed');
  await detail(page).getByText(/ScriptDom 구문·AST 검증 통과/).waitFor();
  await detail(page).getByRole('button', { name: '개선 조건식 복사' }).press('Enter');
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /20260101/);
  await detail(page).getByText(/동일 데이터·파라미터/).waitFor();
  const pending = page.waitForResponse(endpoint('/api/analyze'));
  await analyze(page);
  assert.equal(JSON.parse((await pending).request().postData()).sql, statement);
}

export async function integratedIndex(page) {
  // Phase 12-B's fixture has one matching INCLUDE and one extension.
  const catalog = await readFile(new URL('../../backend/SqlTuningLab.Tests/Fixtures/Golden/schema-metadata.json', import.meta.url));
  await schemaPanel(page).locator(':scope > summary').press('Enter');
  await schemaPanel(page).getByLabel('스키마 파일 적용').setInputFiles(payload('integrated-schema.json', catalog, 'application/json'));
  await schemaPanel(page).getByText('오프라인 스키마를 적용했습니다.', { exact: true }).waitFor();
  const xml = schemaPlan().replace('PhysicalOp="Index Scan" LogicalOp="Index Scan"', 'PhysicalOp="Clustered Index Seek" LogicalOp="Key Lookup"')
    .replace('<IndexScan Ordered="false">', '<IndexScan Ordered="false" Lookup="true">');
  await uploadText(page, xml);
  await schemaPanel(page).getByRole('checkbox', { name: /현재 단일 실행계획과 스키마/ }).check();
  await openTuning(page);
  await openRow(page, /^반복 Lookup/);
  await detail(page).getByText(/같은 QueryPlan의 대상 개체 기록/).waitFor();
  await detail(page).getByRole('button', { name: '해당 계획 범위로 이동' }).first().press('Enter');
  await single(page).getByRole('group', { name: '연산자 그래프' }).waitFor();
  await panel(page).getByLabel('검토 유형').selectOption('index');
  await rows(page).getByRole('button', { name: /^인덱스 설계/ }).last().press('Enter');
  await detail(page).getByRole('button', { name: '해당 계획 범위로 이동' }).press('Enter');
  await single(page).getByText(/IX_K_V · 후보 INCLUDE 확장/).waitFor();
  await detail(page).getByText(/^검토용 인덱스 초안 ·/).press('Enter');
  await detail(page).getByText('인덱스 정의 및 초안 열기', { exact: true }).press('Enter');
  await detail(page).getByText(/IX_K_V · 후보 INCLUDE 확장/).waitFor();
  const submitted = page.waitForResponse(response => endpoint('/api/schema/index')(response) && JSON.parse(response.request().postData()).generate);
  await detail(page).getByRole('button', { name: '검토용 SQL 생성' }).press('Enter');
  const result = await (await submitted).json();
  assert.match(result.draft.sql, /CREATE NONCLUSTERED INDEX/);
}

export async function integratedBlocked(page) {
  await applyDdl(page, ddl());
  await runSql(page, query);
  await openTuning(page);
  await openRow(page, /SQL009/);
  await showDraft(page);
  const delayed = await holdResponse(page, '/api/analyze/rewrite');
  try {
    await detail(page).getByRole('button', { name: '개선 SQL 생성 및 검증' }).press('Enter');
    assert.equal(await delayed.ready, 200);
    await applyDdl(page, ddl('varchar(20)'));
    await detail(page).getByText('조건부 개선 SQL · 생성 차단', { exact: true }).waitFor();
    await delayed.finish();
    const button = detail(page).getByRole('button', { name: '개선 SQL 생성 및 검증' });
    assert.equal(await button.isDisabled(), true);
    assert.equal(await detail(page).locator('.rewrite-diff').count(), 0);
    await detail(page).getByLabel('사용자 검토 진행 상태').selectOption('verified');
    assert.equal(await button.isDisabled(), true);
  } finally { delayed.release(); }
}

export async function integratedRewriteTargetDatabase(page) {
  const source = 'USE RewriteGood; CREATE TABLE dbo.INTEGRATED_PRIVATE_T(Id int, K int NULL);' +
    ' USE RewriteOther; CREATE TABLE dbo.INTEGRATED_PRIVATE_T(Id int, K varchar(10) NULL);';
  await applyDdl(page, source);
  const database = schemaPanel(page).getByRole('combobox', { name: '대상 DB', exact: true });
  await database.selectOption('RewriteGood');
  await runSql(page, query);
  const card = page.locator('.finding').filter({ has: page.getByRole('button', { name: /^SQL009\b/ }) });
  const standard = card.getByRole('region', { name: 'ISNULL 정수 비교' });
  const button = area => area.getByRole('button', { name: '개선 SQL 생성 및 검증', exact: true });
  const copy = area => area.getByRole('button', { name: '개선 조건식 복사', exact: true });
  await card.getByText('개선 SQL 검토 · 확인한 전제조건 충족', { exact: true }).press('Enter');
  await standard.getByText('컬럼 자료형 · 충족', { exact: true }).waitFor();
  await openTuning(page);
  await openRow(page, /SQL009/);
  await showDraft(page);
  const combined = detail(page);
  await combined.getByText('컬럼 자료형 · 충족', { exact: true }).waitFor();
  const delayed = await holdResponse(page, '/api/analyze/rewrite');
  try {
    await button(combined).press('Enter');
    assert.equal(await delayed.ready, 200);
    await database.selectOption('RewriteOther');
    for (const area of [standard, combined]) {
      await area.getByText('컬럼 자료형 · 불충족', { exact: true }).waitFor();
      assert.equal(await button(area).isDisabled(), true);
    }
    await delayed.finish();
    assert.equal(await copy(standard).count() + await copy(combined).count(), 0);
  } finally { delayed.release(); }

  await schemaPanel(page).getByRole('button', { name: '스키마 제거' }).press('Enter');
  await card.getByText('개선 SQL 검토 · 조건부 생성 가능', { exact: true }).waitFor();
  await combined.getByText('조건부 개선 SQL · 조건부 생성 가능', { exact: true }).waitFor();
  assert.equal(await copy(standard).count() + await copy(combined).count(), 0);
  const submitted = page.waitForResponse(endpoint('/api/analyze/rewrite'));
  await button(standard).press('Enter');
  const receipt = await submitted;
  assert.equal(JSON.parse(receipt.request().postData()).sql, query);
  const preview = await receipt.json();
  assert.equal(preview.equivalence, 'unverified');
  assert.equal(preview.isPerformanceMeasured, false);
  assert.equal(preview.schemaAssessment, undefined);
  await copy(standard).waitFor();
}

export async function integratedScope(page) {
  await runSql(page, 'SELECT Id FROM dbo.T WHERE YEAR(D)=2026;');
  await uploadText(page, schemaPlan());
  await selectManual(page);
  await openTuning(page);
  await openRow(page, /SQL002/);
  await detail(page).getByText(/변경 후 계획 재분석 권장/).waitFor();
  await detail(page).getByLabel('사용자 검토 진행 상태').selectOption('reviewing');
  await page.getByRole('button', { name: '수동 연결 해제' }).press('Enter');
  await panel(page).getByText('문장 연결 · 연결 미확인', { exact: true }).waitFor();
  assert.equal(await detail(page).getByText(/변경 후 계획 재분석 권장/).count(), 0);
  assert.equal(await detail(page).getByLabel('사용자 검토 진행 상태').inputValue(), 'unreviewed');
  await panel(page).getByLabel('검토 유형').selectOption('index');
  assert.equal(await rows(page).getByRole('button').count(), 2);
}

export async function integratedRelinkFinal(page) {
  await runSql(page, 'SELECT Id FROM dbo.T WHERE YEAR(D)=2026;\nSELECT * FROM dbo.Other;');
  await uploadText(page, schemaPlan());
  await selectManual(page);
  await openTuning(page);
  await openRow(page, /SQL001/);
  await detail(page).getByLabel('사용자 검토 진행 상태').selectOption('reviewed');
  await openRow(page, /SQL002/);
  await detail(page).getByText(/변경 후 계획 재분석 권장/).waitFor();
  await detail(page).getByLabel('사용자 검토 진행 상태').selectOption('reviewing');
  await page.getByRole('button', { name: '수동 연결 해제' }).press('Enter');
  await panel(page).getByText('문장 연결 · 연결 미확인', { exact: true }).waitFor();
  await selectManual(page);
  await detail(page).getByText(/변경 후 계획 재분석 권장/).waitFor();
  assert.equal(await detail(page).getByLabel('사용자 검토 진행 상태').inputValue(), 'unreviewed');
  assert.equal(await rows(page).getByRole('button', { name: /SQL001.*개선안 검토 완료/ }).count(), 1);
}

export async function integratedAutomaticLinkFinal(page) {
  const sql = 'SELECT Id FROM dbo.T WHERE YEAR(D)=2026;';
  await runSql(page, sql);
  await uploadText(page, schemaPlan().replace('StatementText="SELECT Id FROM dbo.T;"', 'StatementText="' + sql + '"'));
  await openTuning(page);
  await panel(page).getByText('문장 연결 · 확인된 범위', { exact: true }).waitFor();
  await openRow(page, /SQL002/);
  await detail(page).getByText(/변경 후 계획 재분석 권장/).waitFor();
  await detail(page).getByLabel('사용자 검토 진행 상태').selectOption('reviewing');
  await panel(page).locator(':scope > summary').press('Enter');
  await panel(page).locator('.integrated-body').waitFor({ state: 'detached' });
  await selectManual(page);
  await page.getByRole('button', { name: '수동 연결 해제' }).press('Enter');
  await openTuning(page);
  await panel(page).getByText('문장 연결 · 확인된 범위', { exact: true }).waitFor();
  await openRow(page, /SQL002/);
  assert.equal(await detail(page).getByLabel('사용자 검토 진행 상태').inputValue(), 'unreviewed');
}

export async function integratedRelationNavigationFinal(page) {
  const sql = 'SELECT T.Id FROM dbo.Sample AS T WHERE (T.Id = @p OR @p IS NULL) AND (YEAR(T.Stamp) = 2026 AND MONTH(T.Stamp) = 12);';
  await runSql(page, sql);
  await openTuning(page);
  await openRow(page, /SQL011/);
  assert.equal(await detail(page).getByText(/SQL 변경 범위 중복/).count(), 2);
  const navigation = detail(page).getByRole('button', { name: /관련 검토 열기/ });
  assert.equal(await navigation.count(), 1);
  await navigation.press('Enter');
  await detail(page).getByText(/SQL002/).first().waitFor();
  await detail(page).getByRole('button', { name: 'Monaco 원문으로 이동' }).press('Enter');
  await page.keyboard.press('Control+c');
  await page.waitForFunction(async () => (await navigator.clipboard.readText()).includes('YEAR(T.Stamp)'));
}

export async function integratedOverlapLimitFinal(page) {
  let injected = false;
  await page.route('**/api/analyze', async route => {
    const response = await route.fetch();
    const model = await response.json();
    const option = model.rewrites.find(row => row.state === 'eligible');
    assert.ok(option);
    // Inject model-only edits. This case does not claim ScriptDom generated 36 overlapping drafts.
    model.rewrites = Array.from({ length: 36 }, () => ({ ...option, overlapsAnother: true }));
    injected = true;
    await route.fulfill({ response, json: model });
  });
  await runSql(page, 'SELECT Id FROM dbo.T WHERE YEAR(D)=2026;');
  assert.equal(injected, true);
  await openTuning(page);
  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).press('Enter');
  const preview = report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
  const omitted = preview.getByRole('row', { name: /관계.*한도.*(?:초과|보류)/ }).first();
  assert.match(await omitted.textContent(), /6$/);
  await preview.getByRole('checkbox').check();
  for (const [format, extension, expected] of [
    ['Markdown', 'md', /관계 검사 한도 보류 \| 6 \|/],
    ['HTML', 'html', /관계 검사 한도 보류<\/th><td>6<\/td>/],
  ]) {
    const file = await download(page, preview.getByRole('button', { name: format + ' 다운로드' }), 'sql-tuning-report.' + extension);
    assert.match(file.bytes.toString(), expected);
    assert.doesNotMatch(file.bytes.toString(), /YEAR\(D\)|sourceStart|actionKey/i);
  }
  const local = project(page);
  await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const data = await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
  assert.equal(JSON.parse(data.bytes).content.snapshot.integrated.counts.relationshipsHeld, 6);
  assert.doesNotMatch(data.bytes.toString(), /YEAR\(D\)|sourceStart|actionKey/i);
}

export async function integratedSqlFailureFinal(page) {
  await uploadText(page, schemaPlan());
  await openTuning(page);
  await panel(page).getByText('SQL · 미입력', { exact: true }).waitFor();
  const old = await holdResponse(page, '/api/analyze');
  try {
    await enterSql(page, 'SELECT * FROM dbo.INTEGRATED_PRIVATE_OLD;');
    await analyze(page);
    assert.equal(await old.ready, 200);
    await panel(page).getByText('SQL · 분석 대기', { exact: true }).waitFor();
    await runSql(page, 'SELECT FROM;');
    await panel(page).getByText('SQL · 분석 오류', { exact: true }).waitFor();
    await panel(page).getByText(/Missing Index 2건/).waitFor();
    await old.finish();
    assert.equal(await rows(page).getByRole('button', { name: /SQL001/ }).count(), 0);
    await runSql(page, 'SELECT Id FROM dbo.T WHERE YEAR(D)=2026;');
    await panel(page).getByText('SQL · 분석 완료', { exact: true }).waitFor();
    assert.equal(await rows(page).getByRole('button', { name: /SQL002/ }).count(), 1);
    await panel(page).getByText(/Missing Index 2건/).waitFor();
  } finally { old.release(); }
}

export async function integratedMeasurements(page) {
  await uploadPair(page, fixture('comparison-before.sqlplan'), fixture('comparison-after.sqlplan'));
  await selectRun(page, time(3000, 5000, 100000, 3), '전');
  await selectRun(page, time(1500, 1000, 120000), '후');
  await confirmScope(page);
  await showIntegration(page);
  const links = report(page).getByRole('region', { name: '실행계획과 SSMS 통합 분석' });
  const side = links.getByRole('group', { name: '튜닝 후 연결 근거' });
  await side.getByText('튜닝 후 사용자 확인 편집', { exact: true }).click();
  await side.getByLabel('계획 수집 형태').selectOption('actual');
  await side.getByRole('checkbox', { name: /같은 실행에서 수집/ }).check();
  await side.getByRole('button', { name: '튜닝 후 현재 계획·회차 연결' }).click();
  await openTuning(page);
  await openRow(page, /^튜닝 검증/);
  await detail(page).getByText('전후 계획과 실측 수치', { exact: true }).press('Enter');
  await detail(page).getByText(/같은 실행에서 수집했다고 사용자 확인/).waitFor();
  for (const name of [/실행 경과시간.*감소 80%/, /실행 CPU.*감소 50%/, /논리적 읽기.*증가 20%/, /미리 읽기.*감소 100%/])
    await detail(page).getByRole('row', { name }).waitFor();
  await side.getByRole('button', { name: '튜닝 후 연결 확인 해제' }).click();
  await detail(page).getByText(/연결되지 않음 \/ 연결되지 않음/).waitFor();
}

export async function integratedExport(stack, page) {
  await runSql(page, Array.from({ length: 32 }, (_, i) =>
    'SELECT * FROM dbo.INTEGRATED_PRIVATE_T' + i + ' WHERE Id=' + i + ';').join('\n'));
  await openTuning(page);
  await panel(page).getByRole('button', { name: '다음 검토 페이지' }).press('Enter');
  await panel(page).getByText(/26–33 \/ 33/).waitFor();
  await panel(page).getByLabel('검토 유형').selectOption('measurement');
  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  const preview = report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
  await preview.getByRole('checkbox').check();
  for (const [format, extension] of [['Markdown', 'md'], ['HTML', 'html']]) {
    const file = await download(page, preview.getByRole('button', { name: format + ' 다운로드' }), 'sql-tuning-report.' + extension);
    const text = file.bytes.toString();
    assert.match(text, /종합 분석 전체 집계/);
    assert.doesNotMatch(text, /INTEGRATED_PRIVATE_|sql-b1\/s|operatorKey|sourceSession/i);
  }
  const local = project(page);
  await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const data = await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
  assert.doesNotMatch(data.bytes.toString(), /INTEGRATED_PRIVATE_|sql-b1\/s|operatorKey/i);
  assert.equal(JSON.parse(data.bytes).content.snapshot.integrated.counts.sql, 32);
  await withPage(stack, async fresh => {
    await projectInput(fresh).setInputFiles(payload('integrated.sqltuning.json', data.bytes, 'application/json'));
    await project(fresh).getByText(/파일에서 불러옴/).waitFor();
    await panel(fresh).locator(':scope > summary').press('Enter');
    await panel(fresh).getByText(/이전 종합 분석 스냅샷/).waitFor();
    assert.equal(await panel(fresh).getByRole('button', { name: '개선 SQL 생성 및 검증' }).count(), 0);
  });
}
