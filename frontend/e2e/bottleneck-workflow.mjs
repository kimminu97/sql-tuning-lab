import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { advancedScalePlan } from './advanced-plan-workflow.mjs';
import { adopt, confirmScope, selectRun, showIntegration } from './correlation-workflow.mjs';
import { compare, download, endpoint, fixture, graph, holdResponse, payload, planInput, project, projectInput, report,
  runSql, single, uploadPair, uploadPlan, withPage } from './support.mjs';

const file = 'bottleneck-2022.sqlplan';
const source = () => readFile(fixture(file), 'utf8');
const privateData = /SYNTHETIC_PRIVATE_PLAN10C|3777273|<ShowPlanXML|"(?:statementText|operatorKey|planKey|statementKey)"/i;
const review = page => single(page).locator('details.bottleneck-panel');
const rank = page => review(page).getByRole('region', { name: '병목 후보 순위 표' });
const metric = page => review(page).getByRole('combobox', { name: '검토 지표' });
const preview = page => report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

async function upload(page, xml, name = 'bottleneck-synthetic.sqlplan') {
  const pending = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
  await planInput(page).setInputFiles(payload(name, xml));
  const response = await pending;
  assert.equal(response.status(), 200);
  const result = await response.json();
  await single(page).getByText(name + ' 분석이 완료되었습니다.', { exact: true }).waitFor();
  return result;
}

async function openReview(page) {
  await review(page).getByText('병목 후보 분석', { exact: true }).press('Enter');
  await review(page).getByRole('heading', { name: '지표별 검토 순위' }).waitFor();
}

export async function bottleneckRankingWorkflow(page) {
  const info = await uploadPlan(page, file);
  const api = JSON.stringify(info);
  assert.doesNotMatch(api, /SYNTHETIC_PRIVATE_PLAN10C|3777273|<ShowPlanXML|"statementText"/i);
  await openReview(page);
  await rank(page).getByRole('row', { name: /1 Key Lookup · NodeId 1 18446744073709551615/ }).waitFor();
  await metric(page).selectOption('cpu');
  await review(page).getByText('Row · 연산자 자체 시간 · 직렬 단일 작업자', { exact: true }).waitFor();
  await rank(page).getByRole('row', { name: /1 Index Scan · NodeId 2 49/ }).waitFor();
  await rank(page).getByRole('row', { name: /3 Nested Loops · NodeId 0 0/ }).waitFor();
  await metric(page).selectOption('executions');
  await rank(page).getByRole('button', { name: 'Key Lookup · NodeId 1', exact: true }).press('Enter');
  await graph(single(page)).getByRole('button', { name: /NodeId 1\b/, pressed: true }).waitFor();
  assert.equal(await single(page).getByRole('heading', { name: '연산자 (3)' }).evaluate(element => element === document.activeElement), true);
  await upload(page, (await source()).replace(' ExclusiveProfileTimeActive="true"', ''));
  await openReview(page);
  await metric(page).selectOption('elapsed');
  await review(page).getByText('시간 기록의 의미 확인 불가 · 3개', { exact: true }).waitFor();
  assert.equal(await rank(page).count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}

export async function bottleneckScopeWorkflow(page) {
  await runSql(page, 'SELECT * FROM dbo.SYNTHETIC_PRIVATE_PLAN10C;');
  const xml = (await source()).replace('SELECT Id FROM dbo.SYNTHETIC_PRIVATE_PLAN10C', 'SELECT * FROM dbo.SYNTHETIC_PRIVATE_PLAN10C;');
  await upload(page, xml);
  await openReview(page);
  await review(page).getByText(/자동 연결.*SQL001 1개/).waitFor();
  const item = label => review(page).locator('article').filter({ has: page.getByText(label, { exact: true }) });
  const root = item('Nested Loops · NodeId 0');
  await root.getByText(/명시적 경고 확인/).waitFor();
  await root.getByRole('button', { name: '후보 근거 보기' }).click();
  await root.getByText(/PLAN002 · Spill XML 경고/).waitFor();
  await root.getByText(/PLAN003 · 비교 가능한 런타임 통계/).waitFor();
  const memory = item('QueryPlan 1 범위');
  await memory.getByRole('button', { name: '후보 근거 보기' }).click();
  await memory.getByText(/PLAN004 · MemoryGrantWarning XML 경고/).waitFor();
  assert.equal(await memory.getByRole('button', { name: '연산자 상세로 이동' }).count(), 0);
  await memory.getByRole('button', { name: '분석 범위로 이동' }).press('Enter');
  assert.equal(await graph(single(page)).count(), 0);
  await metric(page).selectOption('rowGap');
  await rank(page).getByRole('row', { name: /1 Index Scan · NodeId 2 999000/ }).waitFor();
  const scan = item('Index Scan · NodeId 2');
  await scan.getByRole('button', { name: '후보 근거 보기' }).click();
  await scan.getByText('읽은 행 대비 반환 비율 0.1% (계산)', { exact: true }).waitFor();
  await single(page).getByRole('combobox', { name: '문장 선택' }).selectOption('1');
  await openReview(page);
  await review(page).getByText('런타임 카운터 미기록 · 1개', { exact: true }).waitFor();
  assert.equal(await review(page).getByText(/SQL001/).count(), 0);
}

export async function bottleneckComparisonWorkflow(page) {
  const before = (await source()).replace('ActualCPUms="0"', 'ActualCPUms="0" ActualLogicalReads="100"')
    .replace('ActualLogicalReads="18446744073709551615"', 'ActualLogicalReads="75"')
    .replace('ActualLogicalReads="80000"', 'ActualLogicalReads="20"');
  const after = before.replace('ActualLogicalReads="100"', 'ActualLogicalReads="120"')
    .replace('ActualLogicalReads="75"', 'ActualLogicalReads="200"')
    .replace('<Warnings><SpillToTempDb SpillLevel="1" SpilledThreadCount="1"/></Warnings>', '');
  await uploadPair(page, payload('before.sqlplan', before), payload('after.sqlplan', after));
  const change = compare(page).locator('details.bottleneck-comparison');
  await compare(page).getByText('전후 병목 후보 검토', { exact: true }).click();
  await change.getByText(/수치 변화 비교 보류.*사용자 확인/).waitFor();
  for (const side of ['전', '후']) {
    await compare(page).getByRole('button', { name: '튜닝 ' + side + ' 그래프 열기' }).click();
    const panel = compare(page).getByRole('region', { name: '튜닝 ' + side + ' 계획 탐색', exact: true });
    await graph(panel).getByRole('button', { name: /NodeId 0\b/ }).click();
  }
  await compare(page).getByRole('button', { name: '선택한 두 노드 대응 확인' }).click();
  await change.getByRole('row', { name: /논리적 읽기 .*100 · 1위 120 · 2위 \+20/ }).waitFor();
  await change.getByText(/이후 미기록된 근거 PLAN002 XML 경고/).waitFor();
  const message = (cpu, elapsed, reads) => 'SQL Server Execution Times:\nCPU time = ' + cpu + ' ms, elapsed time = ' + elapsed +
    " ms.\nTable 'SYNTHETIC_PRIVATE_PLAN10C_SS'. Scan count 1, logical reads " + reads + ', physical reads 0, read-ahead reads 0.';
  await selectRun(page, message(50, 100, 110), '전');
  await selectRun(page, message(40, 140, 150), '후');
  await confirmScope(page);
  await showIntegration(page);
  const section = report(page).getByRole('region', { name: '실행계획과 SSMS 통합 분석' });
  for (const side of ['전', '후']) {
    const group = section.getByRole('group', { name: '튜닝 ' + side + ' 연결 근거' });
    await group.getByText('튜닝 ' + side + ' 사용자 확인 편집', { exact: true }).click();
    await group.getByLabel('계획 수집 형태', { exact: true }).selectOption('actual');
    await group.getByRole('button', { name: '튜닝 ' + side + ' 현재 계획·회차 연결' }).click();
  }
  await section.getByRole('table', { name: 'Showplan 병목 후보 · 선택 QueryPlan' }).getByRole('row', { name: /명시적 PLAN 경고 수 2 1/ }).waitFor();
  await section.getByRole('table', { name: 'SSMS 실측 중앙값과 변동 범위' }).getByRole('row', { name: /실행 경과시간.*100.*140/ }).waitFor();
  await adopt(page);
}

export function bottleneckScalePlan(nodes, groups, mode = 'all') {
  const xml = advancedScalePlan(nodes, groups);
  if (mode === 'estimated') return xml.replace(/<RunTimeInformation>.*?<\/RunTimeInformation>|<QueryTimeStats[^>]*\/>/g, '');
  if (mode === 'partial') return xml;
  let i = 0;
  return xml.replaceAll('<QueryPlan>', '<QueryPlan ExclusiveProfileTimeActive="true" DegreeOfParallelism="1">')
    .replaceAll('ActualLogicalReads="12"', () => {
      i++;
      return 'ActualExecutionMode="Row" ActualCPUms="' + (i % 31) + '" ActualElapsedms="' + (i % 41) +
        '" ActualLogicalReads="' + (20 + i) + '" ActualPhysicalReads="0" ActualReadAheads="2" ActualRowsRead="200"';
    });
}

export async function bottleneckExportWorkflow(stack, page) {
  const data = await upload(page, bottleneckScalePlan(100, 5), 'bottleneck-scale.sqlplan');
  assert.equal(data.statements.length, 5);
  await openReview(page);
  await metric(page).selectOption('cpu');
  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  const rendered = preview(page);
  await rendered.getByRole('table', { name: '병목 후보 전체 집계' }).getByRole('row', { name: /문장 5 · 계획 1.*20 21/ }).waitFor();
  await rendered.getByRole('checkbox').check();
  for (const [format, extension] of [['Markdown','md'], ['HTML','html']]) {
    const exported = await download(page, rendered.getByRole('button', { name: format + ' 다운로드' }), 'sql-tuning-report.' + extension);
    assert.match(exported.bytes.toString(), /총 검토 후보 105개/);
    assert.doesNotMatch(exported.bytes.toString(), privateData);
  }
  const save = project(page);
  await save.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await save.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const { bytes } = await download(page, save.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
  const saved = JSON.parse(bytes.toString());
  assert.equal(saved.schemaVersion, 1);
  assert.equal(saved.content.snapshot.plan.bottlenecks.candidates, 105);
  assert.doesNotMatch(bytes.toString(), privateData);
  await withPage(stack, async fresh => {
    await projectInput(fresh).setInputFiles(payload('safe.sqltuning.json', bytes, 'application/json'));
    await project(fresh).getByText(/파일에서 불러옴/).waitFor();
    await report(fresh).getByText('이전 분석 스냅샷', { exact: true }).click();
    await report(fresh).getByText('이전 병목 후보 스냅샷 · 105개 · 정책 버전 1', { exact: true }).waitFor();
    assert.equal(await review(fresh).count(), 0);
  });
  await uploadPlan(page, file);
  await openReview(page);
  assert.equal(await metric(page).inputValue(), 'logical');
  await report(page).getByRole('button', { name: '미리보기 닫기' }).click();
  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  await preview(page).getByRole('table', { name: '병목 후보 전체 집계' }).waitFor();
  await preview(page).getByRole('checkbox').check();
  for (const [format, extension] of [['Markdown','md'], ['HTML','html']]) {
    const exported = await download(page, preview(page).getByRole('button', { name: format + ' 다운로드' }), 'sql-tuning-report.' + extension);
    assert.doesNotMatch(exported.bytes.toString(), privateData);
  }
  await save.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await save.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const safeWithPrivateInput = await download(page, save.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
  assert.doesNotMatch(safeWithPrivateInput.bytes.toString(), privateData);
}

export async function bottleneckScaleWorkflow(page, t) {
  const samples = [];
  for (const [nodes, groups, kind] of [[10, 1, 'all'], [100, 5, 'estimated'], [500, 1, 'all'], [501, 1, 'partial']]) {
    const xml = bottleneckScalePlan(nodes, groups, kind);
    let start = performance.now();
    const data = await upload(page, xml);
    await page.evaluate(frame);
    const uploadMs = performance.now() - start;
    start = performance.now();
    await openReview(page);
    await page.evaluate(frame);
    const shownMs = performance.now() - start;
    samples.push({ nodes, groups, kind, uploadMs, shownMs, existingDiagnostics: data.statements.flatMap(s => s.diagnostics).length });
    if (nodes === 500 || nodes === 501) {
      start = performance.now();
      await metric(page).selectOption('executions');
      await rank(page).getByRole('row', { name: /NodeId 0 4/ }).waitFor();
      await page.evaluate(frame);
      samples.at(-1).switchMs = performance.now() - start;
      start = performance.now();
      await review(page).getByRole('button', { name: '다음 후보' }).press('Enter');
      await review(page).getByText(/31–60/).waitFor();
      await page.evaluate(frame);
      samples.at(-1).pageMs = performance.now() - start;
      start = performance.now();
      await rank(page).getByRole('button', { name: /NodeId 1\b/ }).press('Enter');
      if (nodes === 500) await graph(single(page)).getByRole('button', { name: /NodeId 1\b/, pressed: true }).waitFor();
      else {
        assert.equal(await graph(single(page)).count(), 0);
        await single(page).locator('tr[aria-current="true"]').waitFor();
      }
      await page.evaluate(frame);
      samples.at(-1).navigateMs = performance.now() - start;
      if (nodes === 500) {
        start = performance.now();
        await rank(page).getByRole('button', { name: /NodeId 2\b/ }).press('Enter');
        await graph(single(page)).getByRole('button', { name: /NodeId 2\b/, pressed: true }).waitFor();
        await page.evaluate(frame);
        samples.at(-1).warmGraphSelectMs = performance.now() - start;
      }
    }
  }
  const rendered = preview(page);
  let start = performance.now();
  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  await rendered.getByRole('table', { name: '병목 후보 전체 집계' }).waitFor();
  await page.evaluate(frame);
  samples.at(-1).reportMs = performance.now() - start;
  const save = project(page);
  await save.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await save.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  start = performance.now();
  const snapshot = await download(page, save.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
  samples.at(-1).jsonMs = performance.now() - start;
  assert.equal(JSON.parse(snapshot.bytes.toString()).content.snapshot.plan.bottlenecks.candidates, 502);
  t.diagnostic('bottleneck UI ' + JSON.stringify(samples));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  const old = await holdResponse(page, '/api/execution-plan/analyze');
  await planInput(page).setInputFiles(payload('old-bottleneck.sqlplan', await source()));
  await old.ready;
  await planInput(page).setInputFiles(payload('invalid-replacement.sqlplan', '<wrong/>'));
  await single(page).getByRole('alert').waitFor();
  await old.release();
  assert.equal(await review(page).count(), 0);
}
