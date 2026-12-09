import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { indexScalePlan } from './index-workflow.mjs';
import { analyze, download, endpoint, enterSql, finding, holdResponse, payload, planInput, project, projectInput, report,
  runSql, single, withPage } from './support.mjs';

export const schemaPanel = page => page.locator('.schema-panel');
const textBox = page => schemaPanel(page).getByRole('textbox', { name: '스키마 텍스트' });
const chooseFile = page => schemaPanel(page).getByLabel('스키마 파일 적용');
const importPath = '/api/schema/import';
const card = (page, rule) => page.locator('.finding').filter({ has: finding(page, rule) });
const proposalButtons = page => single(page).locator('.index-review button').filter({ hasText: '제안 상세 보기' });
const ddl = type => 'USE SCHEMA_PRIVATE_DB;\nCREATE TABLE dbo.SCHEMA_PRIVATE_TABLE (Id int, SCHEMA_PRIVATE_KEY ' +
  type + ' NOT NULL, Memo nvarchar(20) NULL DEFAULT N\'SCHEMA_PRIVATE_VALUE\', CONSTRAINT PK_Schema PRIMARY KEY(Id));\n' +
  'CREATE INDEX SCHEMA_PRIVATE_INDEX ON dbo.SCHEMA_PRIVATE_TABLE (SCHEMA_PRIVATE_KEY DESC) INCLUDE (Memo);';
const query = 'SELECT Id FROM dbo.SCHEMA_PRIVATE_TABLE WHERE ISNULL(SCHEMA_PRIVATE_KEY,0)=0;';
const jsonFixture = () => readFile(new URL('../../backend/SqlTuningLab.Tests/Fixtures/Golden/schema-metadata.json', import.meta.url));

export async function openSchema(page) {
  if (await schemaPanel(page).getAttribute('open') === null)
    await schemaPanel(page).locator(':scope > summary').press('Enter');
}
export async function applyDdl(page, source) {
  await openSchema(page);
  await schemaPanel(page).getByRole('combobox', { name: '스키마 형식' }).selectOption('ddl');
  await textBox(page).fill(source);
  const response = page.waitForResponse(endpoint(importPath));
  await schemaPanel(page).getByRole('button', { name: '스키마 적용', exact: true }).press('Enter');
  const received = await response;
  assert.equal(received.status(), 200);
  await schemaPanel(page).getByText('오프라인 스키마를 적용했습니다.', { exact: true }).waitFor();
  return received;
}
async function applyJson(page, source) {
  await openSchema(page);
  const response = page.waitForResponse(endpoint(importPath));
  await chooseFile(page).setInputFiles(payload('offline.json', source, 'application/json'));
  return response;
}
const scopedCandidate = page => card(page, 'SQL009').getByRole('region', { name: 'ISNULL 정수 비교' });
const buildCandidate = scope => scope.getByRole('button', { name: '개선 SQL 생성 및 검증' });
const overview = page => report(page).getByRole('region', { name: '보고서 미리보기', exact: true });

export async function schemaDdl(page) {
  await applyDdl(page, ddl('int') + '\n' + Array.from({ length: 31 }, (_, i) =>
    'CREATE TABLE ' + (i === 30 ? 'other' : 'dbo') + '.[Long_' + i + '_' + '한'.repeat(100) + '](Id int);').join('\n'));
  await schemaPanel(page).getByText(/객체 32개 · 컬럼 34개 · 인덱스 1개/).waitFor();
  await schemaPanel(page).getByRole('button', { name: '다음 객체' }).press('Enter');
  await schemaPanel(page).getByText('26–32 / 32', { exact: true }).waitFor();
  await schemaPanel(page).getByRole('combobox', { name: '객체 스키마 필터' }).selectOption('other');
  await schemaPanel(page).getByText('1–1 / 1', { exact: true }).waitFor();
  await schemaPanel(page).getByRole('combobox', { name: '객체 스키마 필터' }).selectOption('');
  await schemaPanel(page).getByRole('searchbox', { name: '객체 검색' }).fill('PRIVATE_TABLE');
  await schemaPanel(page).getByRole('button', { name: 'SCHEMA_PRIVATE_DB.dbo.SCHEMA_PRIVATE_TABLE' }).press('Enter');
  await schemaPanel(page).getByText(/int · 선언 NOT NULL/).first().waitFor();
  await schemaPanel(page).getByText('기존 인덱스 1개', { exact: true }).press('Enter');
  await schemaPanel(page).getByText(/Key 1\. SCHEMA_PRIVATE_KEY DESC/).waitFor();
  await schemaPanel(page).getByText('SSMS에서 메타데이터 추출', { exact: true }).press('Enter');
  await schemaPanel(page).getByRole('button', { name: '메타데이터 추출 SQL 복사' }).press('Enter');
  await page.waitForFunction(async () => (await navigator.clipboard.readText()).includes('FROM sys.columns'));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 3), true);
}

export async function schemaJson(page) {
  await applyDdl(page, 'USE SchemaLab; CREATE TABLE dbo.T(Id int NOT NULL, K int NULL);');
  const data = await jsonFixture();
  assert.equal((await applyJson(page, data)).status(), 200);
  await schemaPanel(page).getByText(/SSMS 카탈로그 JSON · DB 1개 · 객체 3개/).waitFor();
  await schemaPanel(page).getByText(/객체 부분 수집 · 컬럼 제공됨/).waitFor();
  await schemaPanel(page).getByText(/선택 DB 호환성 수준 160/).waitFor();
  assert.equal((await applyJson(page, '{"schemaVersion":1,"schemaVersion":1}')).status(), 400);
  await schemaPanel(page).getByRole('alert').getByText(/중복 속성/).waitFor();
  await schemaPanel(page).getByText(/SSMS 카탈로그 JSON · DB 1개 · 객체 3개/).waitFor();
  await schemaPanel(page).getByRole('button', { name: 'SchemaLab.dbo.T', exact: true }).press('Enter');
  await schemaPanel(page).getByText(/nvarchar · 선언 NULL 허용 · MAX/).waitFor();
}

export async function schemaRewrite(page) {
  await runSql(page, query);
  await card(page, 'SQL009').locator('details.rewrite-details > summary').press('Enter');
  await applyDdl(page, ddl('int'));
  await scopedCandidate(page).getByText('컬럼 자료형 · 충족', { exact: true }).waitFor();
  const pending = page.waitForResponse(endpoint('/api/analyze/rewrite'));
  await buildCandidate(scopedCandidate(page)).press('Enter');
  assert.equal((await (await pending).json()).validation, 'passed');
  await scopedCandidate(page).getByRole('button', { name: '개선 조건식 복사' }).waitFor();
  await applyDdl(page, ddl('varchar(20)'));
  await scopedCandidate(page).getByText('컬럼 자료형 · 불충족', { exact: true }).waitFor();
  assert.equal(await buildCandidate(scopedCandidate(page)).isDisabled(), true);
  assert.equal(await scopedCandidate(page).getByRole('button', { name: '개선 조건식 복사' }).count(), 0);
  await schemaPanel(page).getByRole('button', { name: '스키마 제거' }).press('Enter');
  await scopedCandidate(page).getByText(/원본 컬럼의 int 자료형과 대체값 확인 · 미확인/).waitFor();
  const rerun = page.waitForResponse(endpoint('/api/analyze'));
  await analyze(page);
  assert.equal(JSON.parse((await rerun).request().postData()).sql, query);
}

export async function schemaNull(page) {
  await applyDdl(page, 'USE SchemaLab; CREATE TABLE dbo.A(Id int NOT NULL); CREATE TABLE dbo.B(Id int NOT NULL);');
  const simple = 'SELECT a.Id FROM dbo.A a WHERE a.Id NOT IN (SELECT b.Id FROM dbo.B b);';
  await runSql(page, simple);
  let findingCard = card(page, 'SQL004');
  await findingCard.locator('details.rewrite-details > summary').press('Enter');
  await findingCard.getByText('피연산자 NULL 불가 · 충족', { exact: true }).waitFor();
  await runSql(page, 'SELECT a.Id FROM dbo.A a LEFT JOIN dbo.B b ON b.Id=a.Id WHERE b.Id NOT IN (SELECT c.Id FROM dbo.A c);');
  findingCard = card(page, 'SQL004');
  await findingCard.getByText(/오프라인 스키마 근거/).press('Enter');
  await findingCard.getByText('피연산자 NULL 불가 · 불충족', { exact: true }).waitFor();
  await findingCard.getByText('바인딩과 NULL 문맥', { exact: true }).press('Enter');
  await findingCard.getByText(/선언 NOT NULL · 쿼리 문맥 NULL 가능/).first().waitFor();
  assert.equal(await finding(page, 'SQL004').count(), 1);
  assert.equal(await buildCandidate(findingCard).count(), 0);

  await runSql(page, 'SELECT a.Id FROM dbo.A a WHERE a.Id+2147483648=0;');
  const arithmetic = card(page, 'SQL010');
  await arithmetic.getByText(/오프라인 스키마 근거/).press('Enter');
  await arithmetic.getByText('리터럴 자료형 분류 · decimal', { exact: true }).waitFor();
}

export async function schemaFinalAccuracy(page) {
  const source = 'SELECT Id FROM dbo.T WHERE ISNULL(K,0)=0;';
  await applyDdl(page, 'USE SchemaLab; CREATE TABLE dbo.T(Id int NOT NULL, K int NOT NULL);');
  await runSql(page, source);
  const findingCard = card(page, 'SQL009');
  await findingCard.locator('details.rewrite-details > summary').press('Enter');
  const candidate = scopedCandidate(page);
  await candidate.getByText('컬럼 자료형 · 충족', { exact: true }).waitFor();
  await buildCandidate(candidate).press('Enter');
  const copy = candidate.getByRole('button', { name: '개선 조건식 복사', exact: true });
  await copy.waitFor();

  await applyDdl(page, 'USE SchemaLab; CREATE TABLE dbo.T(Id int, [K] int NOT NULL, [Ｋ] varchar(20));');
  await candidate.getByText('컬럼 바인딩 · 미확인', { exact: true }).waitFor();
  assert.equal(await copy.count(), 0);
  const binding = candidate.locator('li[data-schema-state="unknown"]')
    .filter({ has: page.getByText('컬럼 바인딩 · 미확인', { exact: true }) });
  await binding.getByText('바인딩과 NULL 문맥', { exact: true }).press('Enter');
  await binding.getByText(/바인딩 모호/).waitFor();

  await applyDdl(page, 'USE SchemaLab; CREATE TYPE dbo.SCHEMA_PRIVATE_ALIAS FROM int NOT NULL;\nGO\n' +
    'CREATE TABLE dbo.T(Id int NOT NULL, K dbo.SCHEMA_PRIVATE_ALIAS);');
  await candidate.getByText('컬럼 자료형 · 불충족', { exact: true }).waitFor();
  assert.equal(await buildCandidate(candidate).isDisabled(), true);
  assert.equal(await copy.count(), 0);

  const json = JSON.parse((await jsonFixture()).toString());
  json.objects[0].columns[0].type.name = 'SCHEMA_PRIVATE_CONTRADICTORY';
  const bad = await applyJson(page, JSON.stringify(json));
  assert.equal(bad.status(), 400);
  assert.doesNotMatch(await bad.text(), /SCHEMA_PRIVATE_CONTRADICTORY/);
  assert.equal((await applyJson(page, '{"format":"sql-tuning-lab-schema","objects":[')).status(), 400);
  await candidate.getByText('컬럼 자료형 · 불충족', { exact: true }).waitFor();
  assert.equal(await buildCandidate(candidate).isDisabled(), true);
  const rerun = page.waitForResponse(endpoint('/api/analyze'));
  await analyze(page);
  assert.equal(JSON.parse((await rerun).request().postData()).sql, source);
}

export const schemaPlan = () => {
  const missing = (include, column = 'K', id = 2) => '<MissingIndex Database="[SchemaLab]" Schema="[dbo]" Table="[T]">' +
    '<ColumnGroup Usage="EQUALITY"><Column Name="[' + column + ']" ColumnId="' + id + '"/></ColumnGroup>' +
    (include.length ? '<ColumnGroup Usage="INCLUDE">' + include.map(([name, id]) => '<Column Name="[' + name + ']" ColumnId="' + id + '"/>').join('') + '</ColumnGroup>' : '') +
    '</MissingIndex>';
  return '<ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan" Version="1.571" Build="16.0.1000.6">' +
    '<BatchSequence><Batch><Statements><StmtSimple StatementId="1" StatementType="SELECT" StatementText="SELECT Id FROM dbo.T;">' +
    '<QueryPlan><MissingIndexes><MissingIndexGroup Impact="60">' + missing([['V',3]]) + missing([['V',3],['D',4]]) + '</MissingIndexGroup></MissingIndexes>' +
    '<RelOp NodeId="0" PhysicalOp="Index Scan" LogicalOp="Index Scan" EstimateRows="2" EstimatedTotalSubtreeCost="0.2">' +
    '<OutputList/><IndexScan Ordered="false"><Object Database="[SchemaLab]" Schema="[dbo]" Table="[T]" Index="[IX_K_V]" IndexKind="NonClustered"/>' +
    '</IndexScan></RelOp></QueryPlan></StmtSimple></Statements></Batch></BatchSequence></ShowPlanXML>';
};

export async function schemaIndexes(page) {
  assert.equal((await applyJson(page, await jsonFixture())).status(), 200);
  const upload = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
  const access = page.waitForResponse(endpoint('/api/schema/plan-objects'));
  await planInput(page).setInputFiles(payload('schema-compare.sqlplan', schemaPlan()));
  await single(page).getByText(/schema-compare.sqlplan 분석이 완료/).waitFor();
  assert.doesNotMatch(JSON.stringify(await (await upload).json()), /IX_K_V/);
  assert.equal((await access).status(), 200);
  await single(page).getByText('상세 보기', { exact: true }).press('Enter');
  await single(page).getByText(/실행계획의 스키마 근거 · 이름만 일치/).waitFor();
  await single(page).getByText('인덱스 설계 분석', { exact: true }).press('Enter');
  await proposalButtons(page).first().press('Enter');
  let draft = single(page).getByRole('region', { name: '검토용 인덱스 SQL' });
  await draft.getByText('이름만 일치 · 환경 미확인', { exact: true }).waitFor();
  assert.equal(await draft.getByRole('button', { name: '검토용 SQL 생성' }).isDisabled(), true);
  await schemaPanel(page).getByRole('checkbox', { name: /현재 단일 실행계획과 스키마/ }).check();
  await draft.getByText(/IX_K_V · 명시적 구성 일치/).waitFor();
  await draft.getByText(/선언 최대 4 bytes/).waitFor();
  assert.equal(await draft.getByRole('button', { name: '검토용 SQL 생성' }).isDisabled(), true);
  await proposalButtons(page).last().press('Enter');
  draft = single(page).getByRole('region', { name: '검토용 인덱스 SQL' });
  await draft.getByText(/IX_K_V · 후보 INCLUDE 확장/).waitFor();
  const started = page.waitForResponse(endpoint('/api/schema/index'));
  await draft.getByRole('button', { name: '검토용 SQL 생성' }).press('Enter');
  assert.match((await (await started).json()).draft.sql, /CREATE NONCLUSTERED INDEX/);
}

export async function indexFinalAccuracy(page) {
  const catalog = JSON.parse((await jsonFixture()).toString());
  const owner = catalog.objects.find(object => object.schema === 'dbo' && object.name === 'T');
  const existing = owner.indexes.find(index => index.name === 'IX_K_V');
  existing.disabled = null;
  assert.equal((await applyJson(page, JSON.stringify(catalog))).status(), 200);
  await planInput(page).setInputFiles(payload('index-final.sqlplan', schemaPlan()));
  await single(page).getByText(/index-final.sqlplan 분석이 완료/).waitFor();
  await single(page).getByText('인덱스 설계 분석', { exact: true }).press('Enter');
  await proposalButtons(page).first().press('Enter');
  const draft = single(page).getByRole('region', { name: '검토용 인덱스 SQL' });
  const generate = draft.getByRole('button', { name: '검토용 SQL 생성' });
  const confirm = schemaPanel(page).getByRole('checkbox', { name: /현재 단일 실행계획과 스키마/ });
  await confirm.check();
  await draft.getByText(/IX_K_V · 활성·가상 상태 미확인/).waitFor();
  const response = page.waitForResponse(endpoint('/api/schema/index'));
  await generate.press('Enter');
  assert.match((await (await response).json()).draft.sql, /CREATE NONCLUSTERED INDEX/);
  await draft.getByRole('button', { name: /SQL 복사/ }).waitFor();
  await confirm.uncheck();
  await draft.getByText('이름만 일치 · 환경 미확인', { exact: true }).waitFor();
  assert.equal(await draft.getByRole('button', { name: /SQL 복사/ }).count(), 0);
  assert.equal(await generate.isDisabled(), true);

  existing.disabled = false;
  existing.columns = [existing.columns[0], { name: 'D', keyOrdinal: 2, descending: false, included: false }];
  assert.equal((await applyJson(page, JSON.stringify(catalog))).status(), 200);
  await proposalButtons(page).last().press('Enter');
  await confirm.check();
  await draft.getByText(/IX_K_V · .*접두부/).waitFor();
  await draft.getByText('명시적 구성에 없는 후보 INCLUDE V', { exact: false }).waitFor();
  const remote = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
  await planInput(page).setInputFiles(payload('index-remote.sqlplan',
    schemaPlan().replace('<MissingIndex Database', '<MissingIndex Server="[E2E_PRIVATE_REMOTE]" Database')));
  const remotePlan = await (await remote).json();
  assert.equal(remotePlan.statements[0].missingIndexes[0].review.draft.holdReason, 'unsupported-target');
  await single(page).getByText(/index-remote.sqlplan 분석이 완료/).waitFor();
  const indexPanel = single(page).locator('.index-review');
  if (await indexPanel.getAttribute('open') === null)
    await single(page).getByText('인덱스 설계 분석', { exact: true }).press('Enter');
  await indexPanel.getByRole('combobox', { name: '제안 유형' }).selectOption('held');
  await proposalButtons(page).first().press('Enter');
  await draft.getByText(/원격 또는 일시 개체의 범위/).first().waitFor();
  assert.equal(await generate.isDisabled(), true);
  assert.equal(await draft.getByRole('button', { name: /SQL 복사/ }).count(), 0);

  await planInput(page).setInputFiles(payload('index-final-501.sqlplan', indexScalePlan(501, 501, 1, true)));
  await single(page).getByText(/index-final-501.sqlplan 분석이 완료/).waitFor();
  if (await indexPanel.getAttribute('open') === null)
    await single(page).getByText('인덱스 설계 분석', { exact: true }).press('Enter');
  await indexPanel.getByText(/원본 제안 501개 · XML 그룹 1개/).waitFor();
  await indexPanel.getByRole('combobox', { name: '제안 유형' }).selectOption('all');
  await indexPanel.getByRole('button', { name: '다음 인덱스 제안' }).press('Enter');
  await indexPanel.getByText('21–40 / 501', { exact: true }).waitFor();
}

export async function schemaExports(stack, page) {
  await applyDdl(page, ddl('int'));
  await runSql(page, query);
  const row = card(page, 'SQL009');
  await row.locator('details.rewrite-details > summary').press('Enter');
  await scopedCandidate(page).getByText('컬럼 자료형 · 충족', { exact: true }).waitFor();
  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  const preview = overview(page);
  await preview.getByRole('heading', { name: '오프라인 스키마 분석 요약' }).waitFor();
  await preview.getByRole('checkbox').check();
  for (const [name, ext] of [['Markdown','md'], ['HTML','html']]) {
    const { bytes } = await download(page, preview.getByRole('button', { name: name + ' 다운로드' }), 'sql-tuning-report.' + ext);
    assert.match(bytes.toString(), /오프라인 스키마 분석 요약/);
    assert.doesNotMatch(bytes.toString(), /SCHEMA_PRIVATE_|schemaVersion|ISNULL\(/i);
  }
  const local = project(page);
  await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const { bytes } = await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
  assert.doesNotMatch(bytes.toString(), /SCHEMA_PRIVATE_|ISNULL\(/i);
  assert.equal(JSON.parse(bytes).content.snapshot.schema.requirements.satisfied, 2);
  await withPage(stack, async fresh => {
    await projectInput(fresh).setInputFiles(payload('schema.sqltuning.json', bytes, 'application/json'));
    await project(fresh).getByText(/파일에서 불러옴/).waitFor();
    await report(fresh).getByText(/전제조건을 재평가하려면 스키마를 다시 입력/).waitFor();
    assert.equal(await schemaPanel(fresh).getByText(/적용됨/).count(), 0);
    await report(fresh).getByText('이전 분석 스냅샷', { exact: true }).click();
    await report(fresh).getByText(/이전 스키마 분석 요약/).waitFor();
  });
}

export async function schemaRace(page) {
  await applyDdl(page, ddl('int'));
  const held = await holdResponse(page, '/api/schema/evaluate');
  try {
    await runSql(page, query);
    assert.equal(await held.ready, 200);
    await applyDdl(page, ddl('varchar(20)'));
    await card(page, 'SQL009').locator('details.rewrite-details > summary').press('Enter');
    await scopedCandidate(page).getByText('컬럼 자료형 · 불충족', { exact: true }).waitFor();
    await held.finish();
    assert.equal(await buildCandidate(scopedCandidate(page)).isDisabled(), true);
  } finally { held.release(); }
  await applyDdl(page, ddl('int'));
  await scopedCandidate(page).getByText('컬럼 자료형 · 충족', { exact: true }).waitFor();
  const rewrite = await holdResponse(page, '/api/analyze/rewrite');
  try {
    await buildCandidate(scopedCandidate(page)).press('Enter');
    assert.equal(await rewrite.ready, 200);
    await applyDdl(page, ddl('varchar(20)'));
    await scopedCandidate(page).getByText('컬럼 자료형 · 불충족', { exact: true }).waitFor();
    await rewrite.finish();
    assert.equal(await page.locator('.rewrite-diff').count(), 0);
  } finally { rewrite.release(); }
  await enterSql(page, 'SELECT 1;');
  assert.equal(await page.locator('.schema-requirements').count(), 0);
}
