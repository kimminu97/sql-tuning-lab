import assert from 'node:assert/strict';
import { join } from 'node:path';
import { compare, download, endpoint, finding, fixture, graph, holdResponse, payload, planInput, project, projectInput,
  report, runSql, single, uploadPair, uploadPlan, withPage } from './support.mjs';

const analysisPath = '/api/execution-plan/analyze';
const diagnostics = page => single(page).getByRole('region', { name: '계획 진단', exact: true });
const preview = page => report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
const privateXml = /E2E_PRIVATE_|<ShowPlanXML|"(?:StatementText|ScalarString|Expression)"\s*:|CONVERT_IMPLICIT\(/i;
const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

export async function planDiagnosticsWorkflow(stack, page, t) {
  const result = await uploadPlan(page, 'diagnostics-2022.sqlplan');
  assert.equal(privateXml.test(JSON.stringify(result)), false, 'plan API exposed a private field or marker');
  const region = diagnostics(page);
  await region.getByText('PLAN001 3건 · PLAN002 4건 · PLAN003 2건', { exact: true }).waitFor();
  const warning = region.getByRole('button', { name: /PLAN001.*문장 1.*QueryPlan 1/ }).first();
  await warning.focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'SELECT');
  assert.equal(await graph(single(page)).count(), 0);
  await region.getByText('PlanAffectingConvert · Seek Plan · 성능 영향 미측정', { exact: true }).waitFor();
  await region.getByText('암시적 변환 표현식 기록 · 성능 영향 미측정', { exact: true }).waitFor();

  const spill = region.getByRole('button', { name: /PLAN002.*문장 2.*NodeId 0/ });
  const spillCard = region.locator('.plan-diagnostic-list > li')
    .filter({ has: page.getByRole('button', { name: /PLAN002.*문장 2.*NodeId 0/ }) });
  await spillCard.getByText('근거 및 검토 절차').click();
  await spillCard.getByText('SpillToTempDb', { exact: true }).waitFor();
  await spillCard.getByText('SortSpillDetails', { exact: true }).waitFor();
  assert.equal(await spillCard.locator('dd').allTextContents().then(values => values.at(-1)), '0');
  await spill.focus();
  const picked = performance.now();
  await page.keyboard.press('Enter');
  await graph(single(page)).getByRole('button', { name: /Sort.*NodeId 0.*PLAN002/, pressed: true }).waitFor();
  assert.match(await page.evaluate(() => document.activeElement?.textContent), /^연산자/);
  t.diagnostic('plan diagnostic keyboard to selected graph ms=' + (performance.now() - picked).toFixed(1));
  await region.getByText('행 수 비교 보류 사유', { exact: true }).click();
  await region.getByText(/병렬 교환 연산자 · 1개/).waitFor();
  await region.getByText(/실제 행 또는 실행 횟수 미기록/).waitFor();
  const rowCard = region.locator('.plan-diagnostic-list > li')
    .filter({ has: page.getByRole('button', { name: /PLAN003.*문장 2/ }) });
  await rowCard.getByText('근거 및 검토 절차').click();
  await rowCard.getByText('0.1배', { exact: true }).waitFor();

  await runSql(page, 'SELECT Id FROM dbo.Sample\nGO\n' +
    'SELECT A.Id FROM dbo.SampleA A JOIN dbo.SampleB B ON CAST(A.Code AS int) = B.Id WHERE CAST(A.Code AS int) > 0;');
  await finding(page, 'SQL007').waitFor();
  await finding(page, 'SQL008').waitFor();
  await page.getByRole('region', { name: 'SQL · 실행계획 문장 연결' }).getByText('자동 확인된 일치', { exact: true }).waitFor();
  const staticCard = page.locator('.finding').filter({ has: finding(page, 'SQL007') });
  assert.equal(await staticCard.getByRole('button', { name: '관련 실행계획 열기' }).count(), 0);

  await uploadPair(page, fixture('diagnostics-2022.sqlplan'), fixture('comparison-after.sqlplan'));
  await compare(page).getByLabel('튜닝 전 문장 선택').selectOption('b1/s2');
  const table = compare(page).getByRole('table', { name: '전후 계획 진단 기록', exact: true });
  await table.getByRole('row', { name: /PLAN002 2 0 후 계획에 기록 없음/ }).waitFor();
  await table.getByRole('row', { name: /PLAN003 1 0 후 계획에 기록 없음/ }).waitFor();

  const ssms = report(page).getByRole('region', { name: '실측 성능 분석', exact: true });
  for (const [side, value] of [['전', 12], ['후', 5]]) {
    await ssms.getByRole('button', { name: '튜닝 ' + side + ' 회차 추가', exact: true }).click();
    await ssms.getByLabel('SSMS 메시지', { exact: true }).fill('SQL Server Execution Times:\nCPU time = 2 ms, elapsed time = ' + value + ' ms.');
    await ssms.getByRole('button', { name: '메시지 해석' }).click();
    await ssms.getByRole('button', { name: '실행 1행 선택', exact: true }).click();
    await ssms.getByRole('checkbox', { name: /^선택한 기록이 이 회차/ }).check();
  }
  await ssms.getByRole('checkbox', { name: /^튜닝 전후 선택한 회차/ }).check();
  await report(page).getByText('실행계획 · SSMS 통합 분석', { exact: true }).click();
  const integration = report(page).getByRole('region', { name: '실행계획과 SSMS 통합 분석', exact: true });
  for (const side of ['전', '후']) await integration.getByRole('button', { name: '튜닝 ' + side + ' 현재 계획·회차 연결' }).click();
  await integration.getByRole('table', { name: 'Showplan XML · 선택 QueryPlan의 진단 기록' })
    .getByRole('row', { name: /PLAN002 2 0/ }).waitFor();
  await ssms.getByRole('button', { name: 'SSMS 집계를 대표 측정값으로 선택' }).click();

  const reportStart = performance.now();
  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  await preview(page).getByRole('table', { name: '계획 진단 요약', exact: true }).waitFor();
  t.diagnostic('plan diagnostic report preview ms=' + (performance.now() - reportStart).toFixed(1));
  await preview(page).getByRole('checkbox').check();
  for (const [format, ext] of [['Markdown', 'md'], ['HTML', 'html']]) {
    const exported = await download(page, preview(page).getByRole('button', { name: format + ' 다운로드' }), 'sql-tuning-report.' + ext);
    const decoded = exported.bytes.toString('utf8').replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
    for (const text of ['PLAN001', 'PLAN002', 'PLAN003', '미측정', '전후 계획 진단 기록', 'STATISTICS TIME', 'SQL007', 'SQL008'])
      assert.ok(decoded.includes(text), text);
    assert.equal(privateXml.test(decoded), false, 'report exposed a private field or marker');
  }

  const local = project(page);
  await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const saved = (await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/)).bytes;
  assert.equal(privateXml.test(saved.toString()), false, 'project exposed a private field or marker');
  const json = JSON.parse(saved.toString());
  assert.equal(json.schemaVersion, 2);
  assert.deepEqual(json.content.snapshot.plan.diagnostics.rules,
    [{ name: 'PLAN001', count: 3 }, { name: 'PLAN002', count: 4 }, { name: 'PLAN003', count: 2 }]);
  await runSql(page, 'SELECT 37;');
  assert.equal(await finding(page, 'SQL007').count(), 0);
  assert.equal(await finding(page, 'SQL008').count(), 0);
  await diagnostics(page).getByText('PLAN001 3건 · PLAN002 4건 · PLAN003 2건', { exact: true }).waitFor();
  await withPage(stack, async restored => {
    await projectInput(restored).setInputFiles(payload('diagnostics.sqltuning.json', saved, 'application/json'));
    await project(restored).getByText(/파일에서 불러옴/).waitFor();
    await report(restored).getByText('이전 분석 스냅샷', { exact: true }).click();
    await report(restored).getByRole('table', { name: '이전 계획 진단 건수' }).getByRole('row', { name: 'PLAN002 4' }).waitFor();
    assert.equal(await diagnostics(restored).count(), 0);
  });
}

export function planWithNodes(size, density) {
  const attrs = (id, physical, logical) => '<RelOp NodeId="' + id + '" PhysicalOp="' + physical +
    '" LogicalOp="' + logical + '" EstimateRows="10" Parallel="false" AvgRowSize="8" EstimateCPU="0" EstimateIO="0" ' +
    'EstimateRebinds="0" EstimateRewinds="0" EstimatedTotalSubtreeCost="0"><OutputList/>';
  const runtime = rows => '<RunTimeInformation><RunTimeCountersPerThread Thread="0" ActualRows="' + rows +
    '" ActualExecutions="1" ActualEndOfScans="1"/></RunTimeInformation>';
  const predicate = '<Predicate><ScalarOperator><Convert DataType="int" Style="0" Implicit="true">' +
    '<ScalarOperator><Const ConstValue="(1)"/></ScalarOperator></Convert></ScalarOperator></Predicate>';
  const warnings = '<Warnings><PlanAffectingConvert ConvertIssue="Seek Plan" Expression="CONVERT_IMPLICIT(int,(1),0)"/>' +
    '<SpillToTempDb SpillLevel="1"/><HashSpillDetails WritesToTempDb="4"/></Warnings>';
  function node(index) {
    const left = 2 * index + 1;
    const diagnostic = density === 'many' || density === 'few' && index % 50 === 0;
    const fields = (diagnostic ? warnings : '') + runtime(diagnostic ? 100 : 10);
    if (left + 1 < size) return attrs(index, 'Hash Match', 'Inner Join') + fields + '<Hash>' +
      (diagnostic ? '<ProbeResidual>' + predicate.slice('<Predicate>'.length, -'</Predicate>'.length) + '</ProbeResidual>' : '') +
      node(left) + node(left + 1) + '</Hash></RelOp>';
    if (left < size) return attrs(index, 'Hash Match', 'Aggregate') + fields + '<Hash>' +
      (diagnostic ? '<ProbeResidual>' + predicate.slice('<Predicate>'.length, -'</Predicate>'.length) + '</ProbeResidual>' : '') +
      node(left) + '</Hash></RelOp>';
    return attrs(index, 'Table Scan', 'Table Scan') + fields + '<TableScan Ordered="false"><Object Table="[Sample]"/>' +
      (diagnostic ? predicate : '') + '</TableScan></RelOp>';
  }
  return '<ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan" Version="1.571" Build="16.0.1000.6">' +
    '<BatchSequence><Batch><Statements><StmtSimple StatementId="1" StatementType="SELECT" StatementText="SELECT 66"><QueryPlan>' +
    node(0) + '</QueryPlan></StmtSimple></Statements></Batch></BatchSequence></ShowPlanXML>';
}

async function openGenerated(page, size, density) {
  const response = page.waitForResponse(endpoint(analysisPath));
  await planInput(page).setInputFiles(payload('diagnostics-' + size + '.sqlplan', planWithNodes(size, density)));
  assert.equal((await response).status(), 200);
  await single(page).getByText('diagnostics-' + size + '.sqlplan 분석이 완료되었습니다.', { exact: true }).waitFor();
}

export async function planDiagnosticsScale(page, t) {
  const measurements = [];
  for (const size of [10, 100, 500]) {
    for (const density of ['none', 'few', 'many']) {
      const samples = [];
      for (let iteration = 0; iteration < 4; iteration++) {
        const start = performance.now();
        await openGenerated(page, size, density);
        await diagnostics(page).getByRole('heading', { name: '계획 진단' }).waitFor();
        await page.evaluate(frames);
        if (iteration) samples.push(performance.now() - start);
      }
      const expected = density === 'none' ? 0 : density === 'many' ? size : Math.ceil(size / 50);
      await diagnostics(page).getByText('PLAN001 ' + expected * 2 + '건 · PLAN002 ' + expected +
        '건 · PLAN003 ' + expected + '건', { exact: true }).waitFor();
      measurements.push({ size, density, showMs: Number(median(samples).toFixed(1)) });
    }
  }
  const selected = diagnostics(page).getByRole('button', { name: /PLAN002.*NodeId 1 ↗$/ }).first();
  await selected.focus();
  const start = performance.now();
  await page.keyboard.press('Enter');
  await graph(single(page)).getByRole('button', { name: /NodeId 1 .*PLAN002/, pressed: true }).waitFor();
  await page.evaluate(frames);
  t.diagnostic('plan diagnostics scale ' + JSON.stringify({ measurements, graphMs: Number((performance.now() - start).toFixed(1)) }));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  await openGenerated(page, 501, 'many');
  await diagnostics(page).getByRole('button', { name: /PLAN002.*NodeId 1 ↗$/ }).first().click();
  await single(page).locator('tr[aria-current="true"]').getByText('계획 진단', { exact: true }).waitFor();
  assert.equal(await graph(single(page)).count(), 0);
  const held = await holdResponse(page, analysisPath);
  try {
    await planInput(page).setInputFiles(fixture('diagnostics-2022.sqlplan'));
    assert.equal(await held.ready, 200);
    await planInput(page).setInputFiles(payload('bad.sqlplan', '<broken'));
    await single(page).getByRole('alert').waitFor();
    await held.finish();
    assert.equal(await diagnostics(page).count(), 0);
    await uploadPlan(page, 'estimated-2012.sqlplan');
    await diagnostics(page).getByText('기록된 Spill 경고 없음', { exact: true }).waitFor();
  } finally { held.release(); }
}

export async function publicPlanDiagnostics(page, publicDirectory) {
  for (const [filename, expected] of [
    ['utf16-Compare1_Plan1_Slow.sqlplan', 'PLAN001 22건 · PLAN002 0건 · PLAN003 5건'],
    ['excellent-parallel-spill.sqlplan', 'PLAN001 0건 · PLAN002 3건 · PLAN003 0건'],
    ['exec_stored_procedure_plan.sqlplan', 'PLAN001 1건 · PLAN002 0건 · PLAN003 0건'],
  ]) {
    const response = page.waitForResponse(endpoint(analysisPath));
    await planInput(page).setInputFiles(join(publicDirectory, filename));
    assert.equal((await response).status(), 200);
    await diagnostics(page).getByText(expected, { exact: true }).waitFor();
  }
}
