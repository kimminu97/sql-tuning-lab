import assert from 'node:assert/strict';
import { adopt, confirmScope, selectRun, showIntegration } from './correlation-workflow.mjs';
import { compare, download, endpoint, finding, fixture, graph, payload, planInput, project, projectInput, report,
  runSql, single, uploadPair, uploadPlan, withPage } from './support.mjs';

const beforeFile = 'advanced-before-2022.sqlplan';
const afterFile = 'advanced-after-2022.sqlplan';
const privacy = /SYNTHETIC_PRIVATE_PLAN10B|933717|<ShowPlanXML|"statementText"|operatorKey|planKey|statementKey/i;
const diagnostics = page => single(page).getByRole('region', { name: '계획 진단', exact: true });
const card = (page, name) => diagnostics(page).getByRole('button', { name }).locator('..');
const preview = page => report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
const comparison = page => compare(page).getByRole('table', { name: '메모리·Lookup·통계 전후 기록', exact: true });

async function open(card) {
  await card.getByText('근거 및 검토 절차', { exact: true }).press('Enter');
  await card.getByText(/^기록 범위/).waitFor();
}

export async function memoryGrantWorkflow(page) {
  const data = await uploadPlan(page, beforeFile);
  assert.doesNotMatch(JSON.stringify(data), /SYNTHETIC_PRIVATE_PLAN10B|933717|"statementText"/i);
  await diagnostics(page).getByText('PLAN004 3건 · PLAN005 2건 · PLAN006 2건', { exact: true }).waitFor();
  const recorded = card(page, /^PLAN004.*메모리 부여 기록.*문장 1/);
  assert.equal(await recorded.getByText('부여량 대비 최대 사용량', { exact: true }).count(), 0);
  await open(recorded);
  for (const value of ['65536 KB', '32768 KB', '8192 KB', '25%', '50%', '2초', '조정 중'])
    await recorded.getByText(value, { exact: true }).first().waitFor();
  const warning = card(page, /^PLAN004.*XML 경고/);
  await open(warning);
  await warning.getByText(/Excessive Grant/).waitFor();
  assert.equal(await warning.getByText('부여량 대비 최대 사용량').count(), 0);
  const estimate = card(page, /^PLAN004.*메모리 부여 기록.*문장 2/);
  await open(estimate);
  await estimate.getByText(/계산 보류.*실행 완료 근거/).waitFor();
  assert.equal(await estimate.getByText('0 KB', { exact: true }).count(), 2);
  await estimate.getByRole('button').first().press('Enter');
  assert.equal(await single(page).getByRole('combobox', { name: '문장 선택' }).inputValue(), '1');
  assert.equal(await graph(single(page)).count(), 0);
  await diagnostics(page).getByRole('button', { name: /^PLAN002.*Spill/ }).waitFor();
}

export async function lookupWorkflow(page) {
  const result = await uploadPlan(page, beforeFile);
  assert.equal(result.statements.flatMap(statement => statement.operators).filter(op => op.nodeId === 1).length, 2);
  const key = card(page, /^PLAN005.*NodeId 1/);
  await open(key);
  for (const value of ['20', '15', '100 페이지', '5 페이지', '0.75'])
    await key.getByText(value, { exact: true }).first().waitFor();
  const rid = card(page, /^PLAN005.*NodeId 2/);
  await open(rid);
  await rid.getByText('RID Lookup · 실행 0회로 기록').waitFor();
  await rid.getByText(/계산 보류.*실행 횟수 0/).waitFor();
  await key.getByRole('button').first().press('Enter');
  await graph(single(page)).getByRole('button', { name: /NodeId 1\b/, pressed: true }).waitFor();
  await uploadPair(page, fixture(beforeFile), fixture(afterFile));
  await comparison(page).getByRole('row', { name: /PLAN005 · RID Lookup 개수.*1.*0/ }).waitFor();
  for (const side of ['전', '후']) {
    await compare(page).getByRole('button', { name: '튜닝 ' + side + ' 그래프 열기' }).click();
    const panel = compare(page).getByRole('region', { name: '튜닝 ' + side + ' 계획 탐색', exact: true });
    await graph(panel).getByRole('button', { name: /NodeId 1\b/ }).click();
  }
  await comparison(page).getByRole('row', { name: /실제 실행 횟수.*20.*8.*비교 보류/ }).waitFor();
  await compare(page).getByRole('button', { name: '선택한 두 노드 대응 확인' }).click();
  await comparison(page).getByRole('row', { name: /실제 실행 횟수.*20.*8.*-12/ }).waitFor();
  await comparison(page).getByRole('row', { name: /논리적 읽기.*100.*32.*-68/ }).waitFor();
  await comparison(page).getByRole('row', { name: /최대 사용 메모리.*8192.*4096.*-4096/ }).waitFor();
}

export async function statisticsRecordWorkflow(page) {
  const before = await uploadPlan(page, beforeFile);
  assert.equal(before.statements[1].diagnostics.some(item => item.ruleId === 'PLAN006'), false);
  await diagnostics(page).getByRole('combobox', { name: '계획 진단 규칙' }).selectOption('PLAN006');
  const info = card(page, /^PLAN006.*통계 사용 기록/);
  await open(info);
  const table = info.getByRole('table', { name: '옵티마이저 사용 통계' });
  await table.getByRole('row', { name: /1 0 100% 2025-01-02T03:04:05/ }).waitFor();
  await table.getByRole('row', { name: /2 20000 0.25% 2024-02-29T12:20:30.100Z/ }).waitFor();
  assert.equal(await table.getByRole('row').count(), 3);
  const warning = card(page, /^PLAN006.*통계 XML 경고/);
  await open(warning);
  await warning.getByText(/ColumnsWithNoStatistics.*1개/).waitFor();
  assert.doesNotMatch(await diagnostics(page).innerText(), privacy);
  await diagnostics(page).getByRole('combobox', { name: '계획 진단 규칙' }).selectOption('PLAN003');
  await diagnostics(page).getByRole('button', { name: /^PLAN003/ }).waitFor();
  const legacy = await uploadPlan(page, 'diagnostics-2012.sqlplan');
  assert.equal(legacy.statements.some(step => step.diagnostics.some(item => item.evidenceType === 'statistics-usage')), false);
}

export async function advancedIntegrationWorkflow(stack, page) {
  await runSql(page, 'SELECT * FROM dbo.Sample WHERE Qty + 1 > 5;');
  await finding(page, 'SQL010').waitFor();
  await uploadPlan(page, beforeFile);
  await uploadPair(page, fixture(beforeFile), fixture(afterFile));
  const text = (cpu, elapsed, reads) => `SQL Server Execution Times:\nCPU time = ${cpu} ms, elapsed time = ${elapsed} ms.\n` +
    `Table 'SYNTHETIC_PRIVATE_PLAN10B_SS'. Scan count 1, logical reads ${reads}, physical reads 0, read-ahead reads 0.`;
  await selectRun(page, text(80, 130, 400), '전');
  await selectRun(page, text(82, 140, 420), '전');
  await selectRun(page, text(25, 45, 150), '후');
  await confirmScope(page);
  await showIntegration(page);
  const integrated = report(page).getByRole('region', { name: '실행계획과 SSMS 통합 분석' });
  for (const side of ['전', '후']) {
    const group = integrated.getByRole('group', { name: '튜닝 ' + side + ' 연결 근거' });
    await group.getByText('튜닝 ' + side + ' 사용자 확인 편집', { exact: true }).click();
    await group.getByLabel('계획 수집 형태', { exact: true }).selectOption('actual');
    await group.getByRole('button', { name: '튜닝 ' + side + ' 현재 계획·회차 연결' }).click();
  }
  await integrated.getByRole('table', { name: '선택 QueryPlan 메모리·Lookup·통계 XML 기록' })
    .getByRole('row', { name: /부여 메모리.*32768.*16384/ }).waitFor();
  await adopt(page);
  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  await preview(page).getByRole('checkbox').check();
  for (const [format, extension] of [['Markdown','md'], ['HTML','html']]) {
    const file = await download(page, preview(page).getByRole('button', { name: format + ' 다운로드' }), 'sql-tuning-report.' + extension);
    const contents = file.bytes.toString();
    for (const item of ['PLAN004', 'PLAN005', 'PLAN006', '32768', '16384', 'STATISTICS IO', 'SQL010']) assert.ok(contents.includes(item), item);
    assert.doesNotMatch(contents, privacy);
  }
  const local = project(page);
  await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const bytes = (await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/)).bytes;
  assert.doesNotMatch(bytes.toString(), privacy);
  const saved = JSON.parse(bytes.toString());
  assert.equal(saved.schemaVersion, 2);
  assert.deepEqual(saved.content.snapshot.plan.diagnostics.rules.filter(item => item.name >= 'PLAN004'),
    [{ name: 'PLAN004', count: 3 }, { name: 'PLAN005', count: 2 }, { name: 'PLAN006', count: 2 }]);
  await withPage(stack, async restored => {
    await projectInput(restored).setInputFiles(payload('plan10b.sqltuning.json', bytes, 'application/json'));
    await project(restored).getByText(/파일에서 불러옴/).waitFor();
    await report(restored).getByText('이전 분석 스냅샷', { exact: true }).click();
    await report(restored).getByRole('row', { name: 'PLAN004 3', exact: true }).waitFor();
    assert.equal(await diagnostics(restored).count(), 0);
  });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}

export function advancedScalePlan(size, groups) {
  const relOp = (id, op, body) => '<RelOp NodeId="' + id + '" PhysicalOp="' + op + '" LogicalOp="' + op +
    '" Parallel="false" EstimateRows="20" EstimatedTotalSubtreeCost="0.1" AvgRowSize="8" EstimateCPU="0.01" EstimateIO="0.09" ' +
    'EstimateRebinds="0" EstimateRewinds="0"><OutputList />' + body + '</RelOp>';
  const counters = '<RunTimeInformation><RunTimeCountersPerThread Thread="0" ActualRows="20" ActualEndOfScans="4" ' +
    'ActualExecutions="4" ActualLogicalReads="12"/></RunTimeInformation>';
  const grant = '<Warnings><MemoryGrantWarning GrantWarningKind="Excessive Grant" RequestedMemory="1024" GrantedMemory="1024" ' +
    'MaxUsedMemory="256"/></Warnings><MemoryGrantInfo SerialRequiredMemory="128" SerialDesiredMemory="256" ' +
    'RequestedMemory="1024" GrantedMemory="1024" MaxUsedMemory="256"/>';
  const records = Array.from({ length: 25 }, (_, i) => '<StatisticsInfo Database="[Sample]" Schema="[dbo]" Table="[Example]" ' +
    'Statistics="[Sample' + i + ']" ModificationCount="' + i + '" SamplingPercent="10"/>').join('');
  const plans = Array.from({ length: groups }, (_, group) => {
    const lookups = Array.from({ length: size / groups - 1 }, (_, i) => relOp(i + 1, 'Key Lookup',
      counters + '<IndexScan Ordered="true" Lookup="true"><Object Table="[Example]" Index="[PK_Example]" /></IndexScan>')).join('');
    return '<StmtSimple StatementId="' + (group + 1) + '" StatementType="SELECT"><QueryPlan>' + grant +
      '<OptimizerStatsUsage>' + records + '</OptimizerStatsUsage><QueryTimeStats CpuTime="2" ElapsedTime="3"/>' +
      relOp(0, 'Concatenation', counters + '<Concat>' + lookups + '</Concat>') + '</QueryPlan></StmtSimple>';
  }).join('');
  return '<ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan" Version="1.571" Build="16.0.1000.6">' +
    '<BatchSequence><Batch><Statements>' + plans + '</Statements></Batch></BatchSequence></ShowPlanXML>';
}

const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
export async function advancedScaleWorkflow(page, t) {
  const samples = [];
  for (const [nodes, groups] of [[10, 2], [100, 5], [500, 10]]) {
    const xml = advancedScalePlan(nodes, groups);
    const times = [];
    for (let iteration = 0; iteration < 4; iteration++) {
      const response = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
      const started = performance.now();
      await planInput(page).setInputFiles(payload('advanced-scale.sqlplan', xml));
      const result = await (await response).json();
      const loaded = result.statements.flatMap(item => item.diagnostics);
      assert.equal(result.statements.reduce((sum, item) => sum + item.operators.length, 0), nodes);
      assert.deepEqual(['PLAN004', 'PLAN005', 'PLAN006'].map(rule => loaded.filter(item => item.ruleId === rule).length),
        [groups * 2, nodes - groups, groups]);
      await diagnostics(page).getByText('PLAN004 ' + groups * 2 + '건 · PLAN005 ' + (nodes - groups) + '건 · PLAN006 ' + groups + '건',
        { exact: true }).waitFor();
      await page.evaluate(frames);
      if (iteration) times.push(performance.now() - started);
    }
    samples.push({ nodes, groups, bytes: Buffer.byteLength(xml), diagnoses: nodes + groups * 2, shownMs: +times.sort((a, b) => a - b)[1].toFixed(1) });
  }
  assert.equal(await diagnostics(page).locator('.plan-diagnostic-list > li').count(), 30);
  let start = performance.now();
  await diagnostics(page).getByRole('button', { name: '다음 계획 진단' }).press('Enter');
  await diagnostics(page).getByText('31–60 / 520', { exact: true }).waitFor();
  await page.evaluate(frames);
  const pageMs = performance.now() - start;
  await diagnostics(page).getByRole('combobox', { name: '계획 진단 규칙' }).selectOption('PLAN006');
  start = performance.now();
  const stats = card(page, /^PLAN006.*문장 1 · QueryPlan 1/);
  await open(stats);
  await stats.getByRole('row', { name: '20 19 10% 미기록', exact: true }).waitFor();
  await page.evaluate(frames);
  const detailsMs = performance.now() - start;
  await stats.getByRole('button', { name: '다음 상세 기록' }).press('Space');
  await stats.getByRole('row', { name: '25 24 10% 미기록', exact: true }).waitFor();
  await diagnostics(page).getByRole('combobox', { name: '계획 진단 규칙' }).selectOption('PLAN005');
  start = performance.now();
  await diagnostics(page).locator('.plan-diagnostic-list > li button').first().press('Enter');
  await graph(single(page)).getByRole('button', { name: /NodeId 1\b/, pressed: true }).waitFor();
  await page.evaluate(frames);
  const graphMs = performance.now() - start;
  start = performance.now();
  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  await preview(page).getByText(/사용 통계 기록 250건/).waitFor();
  await page.evaluate(frames);
  const reportMs = performance.now() - start;
  const save = project(page);
  await save.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await save.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  start = performance.now();
  const file = await download(page, save.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
  const jsonMs = performance.now() - start;
  const saved = JSON.parse(file.bytes.toString());
  assert.equal(saved.schemaVersion, 1);
  assert.deepEqual(saved.content.snapshot.plan.diagnostics.rules.filter(item => item.name >= 'PLAN004'),
    [{ name: 'PLAN004', count: 20 }, { name: 'PLAN005', count: 490 }, { name: 'PLAN006', count: 10 }]);
  t.diagnostic('advanced plan scale ' + JSON.stringify({ samples, pageMs, detailsMs, graphMs, reportMs, jsonMs }));
}
