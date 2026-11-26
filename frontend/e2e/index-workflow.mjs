import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bottleneckScalePlan } from './bottleneck-workflow.mjs';
import { adopt, confirmScope, selectRun, showIntegration } from './correlation-workflow.mjs';
import { compare, download, endpoint, fixture, graph, holdResponse, payload, planInput, project, projectInput, report,
  runSql, single, uploadPair, uploadPlan, withPage } from './support.mjs';

const file = 'index-candidates-2022.sqlplan';
const draftPath = '/api/execution-plan/index-draft';
const sensitive = /SYNTHETIC_PRIVATE_INDEX11|IX_Incognito_11|88776611|정산\. 내역|고객 번호|금액\]\]|CREATE NONCLUSTERED INDEX\s+\[/i;
const panel = page => single(page).getByRole('region', { name: '인덱스 후보 검토' });
const preview = page => report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const draftSection = page => panel(page).getByRole('region', { name: '검토용 인덱스 SQL' });
const candidate = page => panel(page).locator('article').filter({ hasText: /문장 1 · QueryPlan 1 · 그룹 1 · 제안 1/ });
const xmlSource = () => readFile(fixture(file), 'utf8');

async function openPanel(page) {
  await single(page).getByText('인덱스 설계 분석', { exact: true }).press('Enter');
  await panel(page).getByRole('heading', { name: '인덱스 후보 검토', exact: true }).waitFor();
}

async function uploadText(page, content, name = 'index-synthetic.sqlplan') {
  const pending = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
  await planInput(page).setInputFiles(payload(name, content));
  const result = await pending;
  assert.equal(result.status(), 200);
  await single(page).getByText(name + ' 분석이 완료되었습니다.', { exact: true }).waitFor();
  return result.json();
}

async function generate(page) {
  const pending = page.waitForResponse(endpoint(draftPath));
  await draftSection(page).getByRole('button', { name: '검토용 SQL 생성' }).press('Enter');
  const result = await pending;
  assert.equal(result.status(), 200);
  return result.json();
}

export async function indexSourceWorkflow(page) {
  const data = await uploadPlan(page, file);
  assert.deepEqual(data.statements.map(s => s.missingIndexes.length), [8, 1]);
  assert.deepEqual(data.statements[0].queryPlans[0].missingIndexGroups.map(group => [group.impact, group.suggestionCount]),
    [[87.4, 2], [42, 2], [0, 2], [12, 2]]);
  assert.doesNotMatch(JSON.stringify(data), /IX_Incognito_11|88776611|SYNTHETIC_PRIVATE_INDEX11_PARAM/);
  await openPanel(page);
  await panel(page).getByText(/원본 제안 9개 · XML 그룹 5개 · 확인된 대상 3개 · 동일 구성 그룹 1개/).waitFor();
  await panel(page).getByText(/그룹 Impact 0–87.4%/).waitFor();
  await panel(page).getByRole('combobox', { name: '제안 유형' }).selectOption('same');
  await panel(page).getByText('표시 대상 3개', { exact: true }).waitFor();
  await candidate(page).getByRole('button', { name: '제안 상세 보기' }).press('Enter');
  await panel(page).getByText(/동일한 컬럼 구성을 가진 Missing Index 제안 3건/).waitFor();
  await panel(page).getByText(/87.4% · 그룹 공통 기록 · 소속 제안 2개/).waitFor();
  await panel(page).getByText(/Equality · 등호 Key/).waitFor();
  await panel(page).getByText(/Inequality · 범위 Key/).waitFor();
  await panel(page).getByText(/Include · 비키 컬럼/).waitFor();
  await panel(page).getByRole('button', { name: 'QueryPlan 범위로 이동' }).press('Enter');
  assert.equal(await graph(single(page)).count(), 0);
  await panel(page).getByRole('button', { name: '유사 관계', exact: true }).click();
  for (const name of [/동일 순서 Key의 INCLUDE 포함/, /같은 Key 컬럼 집합, 다른 초안 순서/, /검토용 Key 순서의 접두부/])
    await panel(page).getByText(name).first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}

export async function indexDraftWorkflow(page, context) {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await runSql(page, 'SELECT * FROM dbo.SyntheticIndexReview;');
  await uploadPlan(page, file);
  await openPanel(page);
  await candidate(page).getByRole('button', { name: '제안 상세 보기' }).press('Enter');
  const result = await generate(page);
  await draftSection(page).getByText('ScriptDom 구문 검증 완료', { exact: true }).waitFor();
  assert.match(result.sql, /ON \[dbo\]\.\[정산\. 내역\]\]2026\]/);
  assert.match(result.sql, /\[select\],\s*\[고객 번호\],\s*\[일자\]\s*\)\s*INCLUDE\s*\(\s*\[금액\]\]합계\]/);
  assert.doesNotMatch(result.sql, /\bUSE\b|DROP\s|ALTER\s|SYNTHETIC_PRIVATE_INDEX11_DB/);
  await draftSection(page).getByText(/대상 DB · SYNTHETIC_PRIVATE_INDEX11_DB/).waitFor();
  await draftSection(page).getByText(/기존 인덱스 정의·자료형/).waitFor();
  await draftSection(page).getByRole('button', { name: '검토용 SQL 복사' }).press('Enter');
  await draftSection(page).getByText('검토용 SQL을 복사했습니다.', { exact: true }).waitFor();
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(clipboard.replaceAll('\r\n', '\n'), result.sql);
  const editorText = await page.locator('.monaco-editor .view-lines').innerText();
  assert.match(editorText, /SyntheticIndexReview/);
  assert.doesNotMatch(editorText, /NONCLUSTERED/);
  await panel(page).getByRole('combobox', { name: '제안 유형' }).selectOption('held');
  await panel(page).getByText('표시 대상 2개', { exact: true }).waitFor();
  await panel(page).getByRole('button', { name: '제안 상세 보기' }).first().click();
  assert.equal(await draftSection(page).getByRole('button', { name: '검토용 SQL 생성' }).isEnabled(), false);
  const invalid = await page.evaluate(async route => {
    const response = await fetch(route, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ database: 'D', schema: 'dbo', table: '[bad]; DROP TABLE SYNTHETIC_11',
        columnGroups: [{ usage: 'EQUALITY', columns: [{ name: 'K' }] }] }) });
    return response.json();
  }, draftPath);
  assert.equal(invalid.sql, null);
  await panel(page).getByRole('combobox', { name: '제안 유형' }).selectOption('all');
  await candidate(page).getByRole('button', { name: '제안 상세 보기' }).click();
  const oldDraft = await holdResponse(page, draftPath);
  await draftSection(page).getByRole('button', { name: '검토용 SQL 생성' }).click();
  await oldDraft.ready;
  await uploadPlan(page, 'bottleneck-2022.sqlplan');
  await oldDraft.release();
  await openPanel(page);
  assert.equal(await draftSection(page).count(), 0);
}

export async function indexAccessWorkflow(page) {
  await uploadPlan(page, file);
  const bottlenecks = single(page).locator('details.bottleneck-panel');
  await bottlenecks.getByText('병목 후보 분석', { exact: true }).click();
  const lookup = bottlenecks.locator('article').filter({ hasText: 'Key Lookup · NodeId 2' });
  await lookup.getByRole('button', { name: '인덱스 검토로 이동' }).press('Enter');
  await panel(page).getByText(/18446744073709551615 페이지.*1위/).waitFor();
  await panel(page).getByText('40 회 · 선택 QueryPlan 1위', { exact: true }).waitFor();
  await panel(page).getByText(/관련 PLAN 근거 · PLAN005.*Nested Loops/).waitFor();
  await panel(page).getByText(/제안과 정확히 연결된 ColumnId.*OutputList 4.*Predicate 3.*Seek 1/).waitFor();
  await panel(page).getByRole('button', { name: '접근 연산자 상세로 이동' }).press('Enter');
  await graph(single(page)).getByRole('button', { name: /NodeId 2\b/, pressed: true }).waitFor();
  await panel(page).getByRole('button', { name: /^Index Scan · 문장 1/ }).click();
  await panel(page).getByText(/읽은 행 1000000 · 반환 행 1000 · 반환 비율 0.1%/).waitFor();
}

export async function indexComparisonWorkflow(stack, page) {
  await uploadPlan(page, file);
  const before = await xmlSource();
  const after = before.replace(/<MissingIndexGroup Impact="0">[\s\S]*?<\/MissingIndexGroup>/, '')
    .replace('ActualLogicalReads="82000"', 'ActualLogicalReads="80000"');
  await uploadPair(page, payload('index-before.sqlplan', before), payload('index-after.sqlplan', after));
  await compare(page).getByText('전후 인덱스 설계 분석', { exact: true }).click();
  const matrix = compare(page).getByRole('table', { name: '전후 인덱스 설계 분석 · 선택 QueryPlan' });
  await matrix.getByRole('row', { name: /Missing Index 원본 제안 8 6/ }).waitFor();
  await compare(page).getByText(/이후 미기록 2개/).waitFor();
  for (const side of ['전', '후']) {
    await compare(page).getByRole('button', { name: '튜닝 ' + side + ' 그래프 열기' }).click();
    await graph(compare(page).getByRole('region', { name: '튜닝 ' + side + ' 계획 탐색', exact: true }))
      .getByRole('button', { name: /NodeId 1\b/ }).click();
  }
  await compare(page).getByText('전후 병목 후보 검토', { exact: true }).click();
  await compare(page).getByRole('button', { name: '선택한 두 노드 대응 확인' }).click();
  await compare(page).getByRole('table', { name: '사용자 확인 접근 연산자의 읽기량' })
    .getByRole('row', { name: /논리적 읽기 .*82000.*80000.*-2000/ }).waitFor();
  const measurements = (elapsed, reads) => 'SQL Server Execution Times:\nCPU time = 20 ms, elapsed time = ' + elapsed +
    " ms.\nTable 'SYNTHETIC_PRIVATE_INDEX11_SS'. Scan count 1, logical reads " + reads + ', physical reads 0, read-ahead reads 0.';
  await selectRun(page, measurements(80, 1000), '전');
  await selectRun(page, measurements(75, 800), '후');
  await confirmScope(page);
  await showIntegration(page);
  const ssms = report(page).getByRole('region', { name: '실행계획과 SSMS 통합 분석' });
  for (const side of ['전', '후']) {
    const group = ssms.getByRole('group', { name: '튜닝 ' + side + ' 연결 근거' });
    await group.getByText('튜닝 ' + side + ' 사용자 확인 편집', { exact: true }).click();
    await group.getByLabel('계획 수집 형태', { exact: true }).selectOption('actual');
    await group.getByRole('button', { name: '튜닝 ' + side + ' 현재 계획·회차 연결' }).click();
  }
  await ssms.getByRole('table', { name: 'Showplan 인덱스 검토 · 선택 QueryPlan' }).getByRole('row', { name: /Lookup 접근 수 1 1/ }).waitFor();
  await adopt(page);
  await openPanel(page);
  await candidate(page).getByRole('button', { name: '제안 상세 보기' }).click();
  await generate(page);
  await panel(page).getByRole('combobox', { name: '제안 유형' }).selectOption('held');
  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  await preview(page).getByText(/전체 Missing Index 원본 제안 9개/).waitFor();
  await preview(page).getByRole('checkbox').check();
  for (const [format, extension] of [['Markdown', 'md'], ['HTML', 'html']]) {
    const data = await download(page, preview(page).getByRole('button', { name: format + ' 다운로드' }), 'sql-tuning-report.' + extension);
    assert.doesNotMatch(data.bytes.toString(), sensitive);
    assert.match(data.bytes.toString(), /이후 미기록 2개/);
  }
  const local = project(page);
  await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const { bytes } = await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
  assert.doesNotMatch(bytes.toString(), sensitive);
  const saved = JSON.parse(bytes.toString());
  assert.equal(saved.schemaVersion, 2);
  assert.equal(saved.content.snapshot.plan.indexReview.suggestions, 9);
  await withPage(stack, async fresh => {
    await projectInput(fresh).setInputFiles(payload('index-review.sqltuning.json', bytes, 'application/json'));
    await project(fresh).getByText(/파일에서 불러옴/).waitFor();
    await report(fresh).getByText('이전 분석 스냅샷', { exact: true }).click();
    await report(fresh).getByText(/이전 인덱스 분석 스냅샷 · 원본 제안 9개/).waitFor();
    assert.equal(await panel(fresh).count(), 0);
  });
}

export function indexScalePlan(proposals, nodes, plans, spread = false) {
  let ordinal = 0;
  let group = 0;
  return bottleneckScalePlan(nodes, plans).replace(/<QueryPlan[^>]*>/g, planTag => {
    const count = Math.floor(proposals / plans) + (++group <= proposals % plans ? 1 : 0);
    if (count === 0) return planTag;
    const indexes = Array.from({ length: count }, () => {
      ++ordinal;
      return '<MissingIndex Database="[SyntheticDb]" Schema="[dbo]" Table="[Table' + (spread ? ordinal : '') +
        ']"><ColumnGroup Usage="EQUALITY"><Column Name="[Shared]" ColumnId="1"/><Column Name="[Key' +
        ordinal + ']" ColumnId="' + (ordinal + 1) + '"/></ColumnGroup></MissingIndex>';
    }).join('');
    return planTag + '<MissingIndexes><MissingIndexGroup Impact="50">' + indexes + '</MissingIndexGroup></MissingIndexes>';
  });
}

export async function indexScaleWorkflow(page, t) {
  const measure = [];
  for (const [proposals, nodes, plans, spread] of [[10, 10, 1, false], [50, 100, 5, false], [100, 100, 5, true],
    [500, 500, 5, false], [500, 501, 1, true]]) {
    const xml = indexScalePlan(proposals, nodes, plans, spread);
    const samples = { upload: [], show: [] };
    for (let i = 0; i < 4; i++) {
      let start = performance.now();
      const source = await uploadText(page, xml);
      assert.equal(source.statements.reduce((sum, s) => sum + s.missingIndexes.length, 0), proposals);
      await page.evaluate(frame);
      if (i) samples.upload.push(performance.now() - start);
      start = performance.now();
      await openPanel(page);
      await panel(page).getByText(new RegExp('원본 제안 ' + proposals + '개 · XML 그룹 ' + plans + '개')).waitFor();
      await page.evaluate(frame);
      if (i) samples.show.push(performance.now() - start);
    }
    measure.push({ proposals, nodes, plans, spread, bytes: Buffer.byteLength(xml), samples });
  }
  const last = measure.at(-1);
  let start = performance.now();
  await panel(page).getByRole('combobox', { name: '제안 유형' }).selectOption('ready');
  await page.evaluate(frame);
  last.filterMs = performance.now() - start;
  start = performance.now();
  await panel(page).getByRole('button', { name: '다음 인덱스 제안' }).press('Enter');
  await panel(page).getByText('21–40 / 500', { exact: true }).waitFor();
  await page.evaluate(frame);
  last.pageMs = performance.now() - start;
  start = performance.now();
  await panel(page).getByRole('button', { name: '제안 상세 보기' }).first().press('Enter');
  await draftSection(page).getByRole('button', { name: '검토용 SQL 생성' }).waitFor();
  await page.evaluate(frame);
  last.detailMs = performance.now() - start;
  start = performance.now();
  await generate(page);
  await draftSection(page).getByText('ScriptDom 구문 검증 완료', { exact: true }).waitFor();
  await page.evaluate(frame);
  last.draftMs = performance.now() - start;
  await panel(page).getByRole('button', { name: '접근 근거', exact: true }).click();
  await panel(page).getByRole('button', { name: /^Key Lookup.*NodeId 1$/ }).press('Enter');
  start = performance.now();
  await panel(page).getByRole('button', { name: '접근 연산자 상세로 이동' }).press('Enter');
  await single(page).locator('tr[aria-current="true"]').waitFor();
  await page.evaluate(frame);
  last.listMs = performance.now() - start;
  assert.equal(await graph(single(page)).count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  start = performance.now();
  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  await preview(page).getByText(/전체 Missing Index 원본 제안 500개/).waitFor();
  await page.evaluate(frame);
  last.reportMs = performance.now() - start;
  t.diagnostic('index scale ' + JSON.stringify(measure));
  const old = await holdResponse(page, '/api/execution-plan/analyze');
  await planInput(page).setInputFiles(payload('slow-index.sqlplan', await xmlSource()));
  await old.ready;
  await planInput(page).setInputFiles(payload('invalid-index.sqlplan', '<wrong/>'));
  await single(page).getByRole('alert').waitFor();
  await old.release();
  assert.equal(await panel(page).count(), 0);
}
