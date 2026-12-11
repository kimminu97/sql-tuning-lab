
import assert from 'node:assert/strict';
import { statisticsLimits, statisticsWorkflow } from './statistics-workflow.mjs';
import { checkCorrelation, checkCorrelationRace } from './correlation-workflow.mjs';
import { conversionScale, conversionWorkflow } from './conversion-workflow.mjs';
import { planDiagnosticsScale, planDiagnosticsWorkflow, publicPlanDiagnostics } from './plan-diagnostics-workflow.mjs';
import { finalPlanAccuracy } from './plan-final-accuracy-workflow.mjs';
import { measureDenseDiagnostics, verifyGoldenNavigation } from './validation-workflow.mjs';
import { searchPredicateScale, searchPredicateWorkflow } from './search-predicate-workflow.mjs';
import { findingPagesWorkflow, sharedFindingLocations } from './finding-pages-workflow.mjs';
import { advancedIntegrationWorkflow, advancedScaleWorkflow, lookupWorkflow, memoryGrantWorkflow, statisticsRecordWorkflow } from './advanced-plan-workflow.mjs';
import { bottleneckComparisonWorkflow, bottleneckExportWorkflow, bottleneckRankingWorkflow, bottleneckScaleWorkflow,
  bottleneckScopeWorkflow } from './bottleneck-workflow.mjs';
import { indexAccessWorkflow, indexComparisonWorkflow, indexDraftWorkflow, indexScaleWorkflow, indexSourceWorkflow } from './index-workflow.mjs';
import { procedureControls, procedureFinalAccuracy, procedureFlow, procedureHierarchy, procedureLinksExports, procedureRace, procedureTemps } from './procedure-workflow.mjs';
import { rewriteDates, rewriteExport, rewriteNullAndAntiJoin, rewriteOptional, rewriteProcedureAndPlan, rewriteStaleAndScale } from './rewrite-workflow.mjs';
import { indexFinalAccuracy, schemaDdl, schemaExports, schemaFinalAccuracy, schemaIndexes, schemaJson, schemaNull, schemaRace, schemaRewrite } from './schema-workflow.mjs';
import { integratedBlocked, integratedExport, integratedIndex, integratedMeasurements, integratedOverview, integratedRewrite,
  integratedAutomaticLinkFinal, integratedOverlapLimitFinal, integratedRelationNavigationFinal, integratedRelinkFinal, integratedRewriteTargetDatabase, integratedScope,
  integratedSqlFailureFinal } from './integrated-workflow.mjs';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { request as requestHttp } from 'node:http';
import { analyze, compare, endpoint, enterSql, finding, fixture, graph, holdResponse, payload, picker, planInput,
  runSql, single, startStack, uploadPair, uploadPlan, withPage } from './support.mjs';
import { checkReport, checkProject, checkProjectBoundaries, checkProjectRace } from './project-workflow.mjs';
import { measureLargePlan, spatialCheck } from './scale.mjs';
import { replacementNotice, reportRecovery, reviewKeyboard, workspaceStart } from './workspace-ux-workflow.mjs';
import { privacyWorkflow } from './privacy-workflow.mjs';

let stack;
before(async () => {
  stack = await startStack();
  await withPage(stack, async (tab, _context, navigationStarted) => {
    await tab.getByRole('textbox', { name: 'T-SQL 입력' }).waitFor();
    console.info('startup ms ' + JSON.stringify({ serverReady: Number(stack.serverReadyMs.toFixed(1)),
      firstEditor: Number((performance.now() - navigationStarted).toFixed(1)) }));
  });
});
after(async () => {
  if (!stack) return;
  try {
    // This suite sends synthetic source only. Neither transfer bodies nor parse errors may be logged with it.
    assert.doesNotMatch(stack.apiLog(), /E2E_PRIVATE_|SYNTHETIC_PRIVATE_PLAN10B|SYNTHETIC_PRIVATE_PLAN10C|SYNTHETIC_PRIVATE_INDEX11|SYNTHETIC_PLAN13B4_|9347645[12]|PROCEDURE_PRIVATE_|REWRITE_PRIVATE_|SCHEMA_PRIVATE_|INTEGRATED_PRIVATE_|88776611|synthetic_private_value|<ShowPlanXML|ParameterCompiledValue=/i);
  } finally { await stack.stop(); }
});
const e2e = (name, scenario, viewport) => test(name, { timeout: 60_000 }, t => withPage(stack, (page, context) =>
  scenario(page, context, t), viewport));
const view = (page, name) => single(page).getByRole('button', { name: name + ' 보기', exact: true });
const matching = page => compare(page).getByRole('region', { name: '연산자 대응' });

e2e('01 SQL001–006, source ranges, conditional guidance and clipboard preservation', async page => {
  const sql = [
    'SELECT DISTINCT A.* FROM dbo.E2E_PRIVATE_TABLE AS A',
    'WHERE YEAR(A.OrderDate) = 2026',
    "AND (A.Status = 'A' OR A.Status = 'B' OR A.Status = 'C')",
    "AND A.Label LIKE '%tail'",
    'AND A.Id NOT IN (SELECT Id FROM dbo.SampleB);',
  ].join('\n');
  const response = await runSql(page, sql);
  const result = await response.json();
  assert.equal(result.parseSucceeded, true);
  assert.deepEqual(result.findings.map(f => f.ruleId).sort(), ['SQL001','SQL002','SQL003','SQL004','SQL005','SQL006']);
  const year = result.findings.find(f => f.ruleId === 'SQL002');
  assert.deepEqual([year.startLine, year.startColumn], [2, 7]);
  await page.getByText('검토 항목 6개', { exact: true }).waitFor();
  for (const id of ['SQL001','SQL002','SQL003','SQL004','SQL005','SQL006']) await finding(page, id).waitFor();
  await finding(page,'SQL002').focus();
  await page.keyboard.press('Enter');
  await page.locator('.monaco-editor .selected-text').first().waitFor();
  const card = page.locator('.finding').filter({ has: finding(page,'SQL002') });
  await card.getByRole('heading', { name: /검증 전 예시/ }).waitFor();
  await card.getByText('적용 조건과 검증 체크리스트').click();
  await card.getByText(/datetime2.*스키마/).waitFor();
  const expected = "(A.OrderDate >= '20260101' AND A.OrderDate < '20270101')";
  await card.getByRole('button', { name: '후보 SQL 복사' }).focus();
  await page.keyboard.press('Space');
  await card.getByText('후보 SQL을 복사했습니다.').waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expected);
  const request = page.waitForRequest(req => new URL(req.url()).pathname === '/api/analyze');
  const rerun = page.waitForResponse(endpoint('/api/analyze'));
  await analyze(page);
  assert.equal((await request).postDataJSON().sql, sql);
  await rerun;
  const syntax = await runSql(page, 'SELECT FROM');
  assert.equal((await syntax.json()).parseSucceeded, false);
  await page.getByRole('heading', { name: 'SQL 구문 오류' }).waitFor();
});

e2e('02 SQL empty/long input, rapid activation, delayed real response and error UI', async page => {
  await enterSql(page, ' ');
  assert.equal(await page.getByRole('button', { name: 'SQL 분석', exact: true }).isDisabled(), true);
  const long = await page.request.post(new URL('/api/analyze',page.url()).href,
    { data: { sql: 'SELECT 1; --' + 'x'.repeat(200_000), dialect: 'tsql' } });
  assert.equal(long.status(), 413);
  assert.match((await long.json()).message,/200,000/);
  const delayed = await holdResponse(page, '/api/analyze');
  try {
    await enterSql(page, 'SELECT * FROM dbo.E2E_PRIVATE_OLD');
    let count = 0;
    const record = req => { if (endpointPath(req, '/api/analyze')) count++; };
    page.on('request', record);
    await page.getByRole('button', { name: 'SQL 분석', exact: true }).focus();
    await page.keyboard.press('Enter');
    assert.equal(await delayed.ready, 200);
    await page.keyboard.press('Enter');
    assert.equal(await page.getByRole('button', { name: '분석 중…' }).isDisabled(), true);
    assert.equal(count, 1);
    const second = await runSql(page, 'SELECT DISTINCT Value FROM dbo.NewSample');
    assert.equal(second.status(), 200);
    await finding(page,'SQL006').waitFor();
    await delayed.finish();
    assert.equal(await finding(page,'SQL001').count(), 0);
    page.off('request', record);
  } finally { delayed.release(); }

  // This isolated failure presentation probe replaces only the HTTP status.
  await page.route('**/api/analyze', route => route.fulfill({ status: 503, json: { message: '합성 서비스 오류' } }), { times: 1 });
  assert.equal((await runSql(page, 'SELECT 1')).status(), 503);
  await page.getByRole('alert').filter({ hasText: '합성 서비스 오류' }).waitFor();
});

function endpointPath(request, path) { return new URL(request.url()).pathname === path && request.method() === 'POST'; }

e2e('03 one plan, QueryPlan-scoped identities, runtime zero/missing, keyboard graphs', async page => {
  const panel = single(page);
  const result = await uploadPlan(page, 'tree-2022.sqlplan');
  assert.equal(result.statements.length, 3);
  const first = result.statements[0];
  const firstRoot = first.queryPlans[0].rootOperatorKeys[0];
  const secondRoot = first.queryPlans[1].rootOperatorKeys[0];
  assert.notEqual(firstRoot, secondRoot);
  const roots = [firstRoot, secondRoot].map(key => first.operators.find(op => op.operatorKey === key).nodeId);
  assert.deepEqual(roots, [0, 0]);
  await panel.getByRole('cell', { name:'Hash Match', exact:true }).waitFor();
  await panel.getByRole('heading', { name:'연산자 (8)', exact:true }).waitFor();
  await view(page,'계층').click();
  const tree = panel.getByRole('list', { name:'연산자 계층' });
  await tree.getByRole('button', { name:/Hash Match.*NodeId 0/ }).first().waitFor();
  await view(page,'계층').focus();
  await page.keyboard.press('Tab');
  assert.equal(await view(page,'그래프').evaluate(el => el === document.activeElement), true);
  await page.keyboard.press('Enter');
  const plane = graph(panel);
  const root = plane.getByRole('button', { name:/Hash Match.*NodeId 0/ });
  await root.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  await panel.getByRole('region',{name:'선택 연산자'}).getByRole('heading',{name:/Merge Join/}).waitFor();
  await panel.getByRole('combobox',{name:'QueryPlan 선택'}).selectOption('1');
  await plane.getByRole('button',{name:/Index Scan.*NodeId 0/}).waitFor();
  assert.equal(await plane.getByRole('button',{name:/Hash Match/}).count(),0);
  await panel.getByRole('combobox',{name:'문장 선택'}).selectOption('1');
  await panel.getByText('선택한 범위에 표시할 연산자가 없습니다.').waitFor();

  const runtime = await uploadPlan(page,'runtime-2022.sqlplan');
  assert.doesNotMatch(JSON.stringify(runtime), /synthetic_private_value|@synthetic_secret|"statementText"\s*:|ParameterCompiledValue/i);
  assert.equal(runtime.statements[0].hasStatementText, true);
  assert.equal(runtime.statements[1].operators[0].actualRows,null);
  assert.equal(runtime.statements[1].operators[2].actualRows,'0');
  await panel.getByRole('combobox',{name:'문장 선택'}).selectOption('1');
  await view(page,'그래프').click();
  await graph(panel).getByRole('button',{name:/Nested Loops.*실제 미기록/}).waitFor();
  await graph(panel).getByRole('button',{name:/Clustered Index Seek.*실제 0/}).waitFor();
  await panel.getByText('노드 0 · NoJoinPredicate').waitFor();
  await uploadPlan(page,'estimated-2012.sqlplan');
  await panel.getByText('런타임 정보 없음 · 문장 1개 · 연산자 1개').waitFor();
  assert.equal(await graph(panel).count(),0);
});

e2e('04 exact SQL links, duplicates, manual attach/detach and delayed link invalidation', async page => {
  const sql = 'SELECT * FROM dbo.LinkSample';
  await runSql(page, sql);
  await uploadPlan(page,'link-2022.sqlplan');
  const links = page.getByRole('region',{name:'SQL · 실행계획 문장 연결'});
  await links.getByRole('status').getByText('자동 확인된 일치').waitFor();
  assert.match(await links.getByRole('status').innerText(), /문장 2/);
  const card = page.locator('.finding').filter({has:finding(page,'SQL001')});
  await card.getByRole('button',{name:'관련 실행계획 열기'}).focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'plan-heading');
  await graph(single(page)).getByRole('button',{name:/Table Scan.*NodeId 0/}).waitFor();
  await runSql(page, sql + '\nGO\n' + sql);
  await links.getByRole('status').getByText('연결 불확실',{exact:true}).waitFor();
  await links.getByText(/같은 문장/).waitFor();
  await links.getByRole('combobox',{name:'연결할 실행계획 문장'}).selectOption('b1/s1');
  await links.getByRole('button',{name:'사용자 지정 연결 저장'}).click();
  await links.getByRole('status').getByText('사용자 지정 연결').waitFor();
  await links.getByRole('button',{name:'수동 연결 해제'}).click();
  await links.getByRole('status').getByText('연결 불확실',{exact:true}).waitFor();
  const held = await holdResponse(page,'/api/sql-plan-links');
  try {
    await runSql(page, sql + '\n');
    assert.equal(await held.ready,200);
    await uploadPlan(page,'estimated-2012.sqlplan');
    await links.getByText(/비교할 문장 텍스트가 없습니다/).waitFor();
    await held.finish();
    assert.equal(await card.getByRole('button',{name:'관련 실행계획 열기'}).count(),0);
  } finally { held.release(); }
});

e2e('05 before/after comparison, guarded counters, scoped correspondence and replacement', async page => {
  const panel = compare(page);
  await uploadPair(page,fixture('comparison-before.sqlplan'),fixture('comparison-after.sqlplan'));
  await panel.getByText(/양쪽에 유일한 정확 일치/).waitFor();
  const metrics = panel.getByRole('table',{name:'문장 비교 요약'});
  await metrics.getByRole('row',{name:/StatementId 44 80/}).waitFor();
  await metrics.getByRole('row',{name:/문장 추정 비용 0.55 0.24 -0.31/}).waitFor();
  await panel.getByRole('table',{name:'연산자 유형별 변화'}).getByRole('row',{name:'Table Scan 1 0 -1'}).waitFor();
  await panel.getByRole('button',{name:'튜닝 전 그래프 열기'}).click();
  await panel.getByRole('button',{name:'튜닝 후 그래프 열기'}).click();
  const left = panel.getByRole('region',{name:'튜닝 전 계획 탐색'});
  const right = panel.getByRole('region',{name:'튜닝 후 계획 탐색'});
  await graph(left).getByRole('button',{name:/Table Scan.*NodeId 7/}).click();
  await graph(right).getByRole('button',{name:/Index Seek.*NodeId 0/}).click();
  await panel.getByRole('row',{name:/실제 읽은 행 합계 100 22 비교 보류/}).waitFor();
  await panel.getByRole('combobox',{name:'튜닝 전 문장 선택'}).selectOption('b2/s1');
  await panel.getByText(/전 파일에 문장 텍스트가 없습니다/).waitFor();
  assert.equal(await metrics.count(),0);
  await panel.getByRole('combobox',{name:'튜닝 후 문장 선택'}).selectOption('b1/s1');
  await panel.getByText('사용자 지정 문장 비교').waitFor();

  await picker(page,'후').setInputFiles(payload('bad.sqlplan','<broken'));
  await panel.getByRole('alert').waitFor();
  await uploadPair(page,fixture('matching-before.sqlplan'),fixture('matching-after.sqlplan'));
  const match = matching(page);
  await match.getByText(/구조적 대응 후보 1건 · 대응 불확실 4건/).waitFor();
  await match.getByRole('button',{name:'후보 노드 선택'}).click();
  const confirm = match.getByRole('button',{name:'선택한 두 노드 대응 확인'});
  await confirm.click();
  const confirmed = match.getByRole('list',{name:'사용자 확인 대응'});
  await confirmed.getByText(/NodeId 3.*NodeId 7/).waitFor();
  await confirmed.getByRole('button',{name:'대응 해제'}).click();
  assert.equal(await confirmed.count(),0);
  await confirm.click();
  await panel.getByRole('combobox',{name:'튜닝 전 문장 선택'}).selectOption('b1/s2');
  assert.equal(await confirmed.count(),0);
  await panel.getByRole('combobox',{name:'튜닝 전 문장 선택'}).selectOption('b1/s1');
  await match.getByRole('button',{name:'후보 노드 선택'}).click();
  await confirm.click();
  await confirmed.waitFor();
  await picker(page,'후').setInputFiles(payload('one-side-invalid.sqlplan','<broken'));
  await panel.getByRole('alert').waitFor();
  assert.equal(await confirmed.count(),0);
});

e2e('06 invalid XML, 10 MiB limit, DTD/XXE and in-flight compare replacement', async page => {
  const caps = [
    ['empty.sqlplan','',/빈 파일/],
    ['malformed.sqlplan','<broken',/XML 문법/],
    ['namespace.sqlplan','<ShowPlanXML xmlns="urn:wrong"/>',/네임스페이스/],
    ['huge.sqlplan',Buffer.alloc(10*1024*1024+1,32),/10 MiB/],
    ['doctype.sqlplan',`<!DOCTYPE ShowPlanXML [<!ENTITY test SYSTEM "http://127.0.0.1:1/e2e-xml-probe">]><ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan">&test;</ShowPlanXML>`,/DTD/],
  ];
  for (const [name,input,message] of caps) {
    await planInput(page).setInputFiles(payload(name,input));
    await single(page).getByRole('alert').filter({hasText:message}).waitFor();
    assert.equal(await single(page).getByRole('heading',{name:'계획 요약'}).count(),0);
  }
  // Ask Kestrel to reject a declared oversized body before transmitting it.
  const status = await new Promise((resolve,reject) => {
    const request = requestHttp(new URL('/api/execution-plan/analyze',stack.api), { method:'POST', headers:{
      'Content-Type':'application/xml', 'Content-Length':caps[3][1].length, Expect:'100-continue', Connection:'close',
    } });
    request.once('error',reject);
    request.setTimeout(8000,()=>request.destroy(new Error('oversized upload did not return a response')));
    request.once('continue',()=>request.destroy(new Error('oversized upload was accepted for transfer')));
    request.once('response',response=>{
      response.resume();
      response.once('end',()=>{resolve(response.statusCode);request.destroy();});
    });
    request.flushHeaders();
  });
  assert.equal(status,413);
  const held = await holdResponse(page,'/api/execution-plan/compare');
  try {
    await picker(page,'전').setInputFiles(fixture('comparison-before.sqlplan'));
    await compare(page).getByText(/comparison-before.sqlplan · 유효한/).waitFor();
    await picker(page,'후').setInputFiles(fixture('comparison-after.sqlplan'));
    assert.equal(await held.ready,200);
    await picker(page,'후').setInputFiles(payload('latest-invalid.sqlplan','<broken'));
    await compare(page).getByRole('alert').waitFor();
    await held.finish();
    assert.equal(await compare(page).getByRole('table',{name:'문장 비교 요약'}).count(),0);
  } finally { held.release(); }
});

e2e('07 real input, calculations and actual Markdown and offline HTML files', checkReport);
e2e('08 full workflow, JSON download, independent context restore and re-export', (page, context, t) => checkProject(stack,page,t));
e2e('09 valid UTF-8 byte boundaries, malformed projects, keyboard confirmation and preserved data', checkProjectBoundaries,
  {width:360,height:850});
e2e('10 old API responses cannot cross a project switch', checkProjectRace);
e2e('11 responsive workflow at 360, 768 and 1440 px', spatialCheck);
e2e('12 500-node graph/compare, 501-node limit, ambiguity and performance', measureLargePlan);
e2e('14 SSMS statistics selection, comparisons, reports and V2 restore', (page, context, t) => statisticsWorkflow(stack, page, t));
e2e('15 SSMS malformed files, invalidation, resource bounds and 360 px layout', (page, context, t) => statisticsLimits(page, t),
  { width: 360, height: 850 });
e2e('16 Showplan and SSMS links, conflicting observations, report downloads and V2 restore', (page, context, t) =>
  checkCorrelation(stack, page, t));
e2e('17 independent sources, late plan response and QueryPlan invalidation at 360 px', checkCorrelationRace, { width: 360, height: 850 });
e2e('18 SQL007/008 ranges, shared diagnostics, plan links, exports and snapshot restore', (page, context, t) =>
  conversionWorkflow(stack, page, t));
e2e('19 conversion scale, responsive keyboard range and outdated API results', (page, context, t) => conversionScale(page, t),
  { width: 360, height: 850 });
e2e('20 plan diagnostic evidence, graph navigation, SSMS and safe exports', (page, context, t) =>
  planDiagnosticsWorkflow(stack, page, t));
e2e('21 plan diagnostic scale, 500-node graph, fallback and stale uploads', (page, context, t) =>
  planDiagnosticsScale(page, t), { width: 360, height: 850 });
test('22 optional public Showplan conversion, exchange and row evidence', {
  timeout: 45_000, skip: !process.env.SQL_TUNING_E2E_PHASE9D_PUBLIC_DIR,
}, () => withPage(stack, page => publicPlanDiagnostics(page, process.env.SQL_TUNING_E2E_PHASE9D_PUBLIC_DIR)));
e2e('23 independent SQL ranges and held cardinality evidence in the operator details', verifyGoldenNavigation);
e2e('24 dense plan paging, browser heap, graph and real snapshot export', measureDenseDiagnostics, { width: 360, height: 850 });
e2e('25 search predicate ranges, OPPO guidance, plan links and safe exports', (page, context, t) =>
  searchPredicateWorkflow(stack, page, t));
e2e('26 long search predicates at 360px, keyboard and outdated API results', (page, context, t) =>
  searchPredicateScale(page, t), { width: 360, height: 850 });
e2e('27 1088 diagnostics across every page, keyboard navigation and full exports', page =>
  findingPagesWorkflow(stack, page), { width: 360, height: 850 });
e2e('28 shared UTF-16 finding locations, source preservation and analysis reset', sharedFindingLocations);
e2e('29 memory grant evidence, warnings and scope navigation', memoryGrantWorkflow, { width: 360, height: 850 });
e2e('30 Lookup reads, duplicate node IDs, graph and confirmed comparison', lookupWorkflow);
e2e('31 statistics records, explicit warning, filtering and legacy absence', statisticsRecordWorkflow);
e2e('32 advanced diagnostics, SSMS scope, safe downloads and restored snapshot', page =>
  advancedIntegrationWorkflow(stack, page), { width: 360, height: 850 });
e2e('33 advanced diagnostics scale, deferred statistics and graph focus', (page, context, t) =>
  advancedScaleWorkflow(page, t), { width: 360, height: 850 });

e2e('34 bottleneck rankings, time holds and accessible graph focus', bottleneckRankingWorkflow, { width: 360, height: 850 });
e2e('35 bottleneck evidence scope, multiple PLAN records and SQL links', bottleneckScopeWorkflow);
e2e('36 confirmed bottleneck comparison and independent SSMS observations', bottleneckComparisonWorkflow);
e2e('37 bottleneck exports, private data removal and restored snapshot', page => bottleneckExportWorkflow(stack, page));
e2e('38 bottleneck scale, keyboard pagination, >500 fallback and stale uploads', (page, context, t) =>
  bottleneckScaleWorkflow(page, t), { width: 360, height: 850 });

e2e('39 index source, relationships and QueryPlan scope', indexSourceWorkflow, { width: 360, height: 850 });
e2e('40 index draft, ScriptDom, clipboard, unsafe input and stale draft', indexDraftWorkflow);
e2e('41 index access evidence, bottleneck navigation and scoped rows', indexAccessWorkflow);
e2e('42 index comparison, SSMS, safe reports and project restore', page => indexComparisonWorkflow(stack, page));
e2e('43 index scale, keyboard, list fallback and stale plan', (page, context, t) => indexScaleWorkflow(page, t), { width: 360, height: 850 });

e2e('44 procedure tree, Unicode range and diagnosis navigation', procedureHierarchy);
e2e('45 temporary objects, roles, lifetime and repeated updates', procedureTemps, { width: 360, height: 850 });
e2e('46 branches, loops, cursors, error paths and opaque dynamic SQL', procedureControls);
e2e('47 directed data flow, cycles, paging and large graph fallback', procedureFlow);
e2e('48 linked plan, bottleneck, indexes, safe downloads and project restore', page => procedureLinksExports(stack, page));
e2e('49 responsive procedure panel and stale SQL responses', procedureRace, { width: 360, height: 850 });

e2e('50 date candidates, conflict, exact diff, keyboard and original SQL', rewriteDates);
e2e('51 NOT IN and NULL candidates with conditional evidence and holds', rewriteNullAndAntiJoin, { width: 360, height: 850 });
e2e('52 optional parameter branches preserve TOP, WHERE and ORDER BY', rewriteOptional);
e2e('53 procedure review guides and existing linked plan, bottleneck, index evidence', rewriteProcedureAndPlan);
e2e('54 safe candidate summaries in Markdown, HTML and project restoration', page => rewriteExport(stack, page));
e2e('55 deferred rewrites, paging and stale preview invalidation', rewriteStaleAndScale, { width: 360, height: 850 });

e2e('56 schema DDL, paging, filter, keyboard and catalog script', schemaDdl, { width: 360, height: 850 });
e2e('57 catalog JSON, invalid replacement and coverage', schemaJson);
e2e('58 rewrite prerequisites, blocked copy and editor preservation', schemaRewrite);
e2e('59 NOT IN NULL extension and retained finding', schemaNull);
e2e('60 confirmed Showplan objects, index layouts and draft holds', schemaIndexes);
e2e('61 schema-safe report downloads and project restoration', page => schemaExports(stack, page));
e2e('62 stale schema evaluation and rewrite response isolation', schemaRace);

e2e('63 integrated coverage, schema navigation and SQL location', integratedOverview, { width: 360, height: 850 });
e2e('64 integrated rewrite, AST, diff and clipboard', integratedRewrite);
e2e('65 integrated lookup, scoped graph, index extension and draft', integratedIndex);
e2e('66 integrated schema block, delayed response and review status', integratedBlocked);
e2e('67 integrated statement link removal and independent index evidence', integratedScope);
e2e('68 integrated compared plans, SSMS and metric directions', integratedMeasurements);
e2e('69 integrated pagination, safe reports and project restore', page => integratedExport(stack, page));
e2e('70 changing and removing the target database invalidates both rewrite surfaces', integratedRewriteTargetDatabase);
e2e('71 independent QueryPlan warning ownership, incomplete cardinality and private exports', finalPlanAccuracy);
e2e('72 ambiguous names, scalar alias blocking and preserving schema after malformed JSON', schemaFinalAccuracy);
e2e('73 index availability, explicit INCLUDE coverage and environment invalidation', indexFinalAccuracy);
e2e('74 procedure lifetime holds, joined writes and Unicode navigation', procedureFinalAccuracy, { width: 360, height: 850 });
e2e('75 integrated relink clears dependent progress only', integratedRelinkFinal);
e2e('76 integrated relationship navigation retains two edits with one button', integratedRelationNavigationFinal, { width: 360, height: 850 });
e2e('77 integrated synthetic overlap budget reaches the report', integratedOverlapLimitFinal);
e2e('78 integrated SQL failure and stale response preserve plan evidence', integratedSqlFailureFinal);
e2e('79 automatic link restored after a closed-panel manual override requires fresh review', integratedAutomaticLinkFinal);
e2e('80 workspace navigation, Monaco keyboard exit and 360px SQL analysis', workspaceStart, { width: 360, height: 800 });
e2e('81 review detail focus, return to row and active filter disclosure', reviewKeyboard, { width: 360, height: 800 });
e2e('82 report download failure, retry and project save focus', reportRecovery);
e2e('83 replacement feedback, canceled picker and retained SQL', replacementNotice, { width: 360, height: 800 });
e2e('84 source markers stay out of browser storage and default exports', (page, context) =>
  privacyWorkflow(page, context, stack.apiLog));

test('13 optional Microsoft public Showplan capture', { timeout: 45_000, skip: !process.env.SQL_TUNING_E2E_PUBLIC_PLAN },
  () => withPage(stack, async page => {
    const received = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
    await planInput(page).setInputFiles(process.env.SQL_TUNING_E2E_PUBLIC_PLAN);
    const response = await received;
    assert.equal(response.status(),200);
    const data = await response.json();
    assert.equal(data.statements.length,1);
    const operators = data.statements[0].operators;
    assert.equal(operators.length,27);
    assert.equal(operators.reduce((total,op)=>total+op.counterCount,0),17);
    assert.deepEqual([operators[0].nodeId,operators[0].physicalOp,operators[0].actualRows], [0,'Hash Match','290']);
    await single(page).getByText(/문장 1개 · 연산자 27개/).waitFor();
  }));
