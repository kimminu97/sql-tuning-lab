
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';
import { analyze, compare, endpoint, enterSql, fixture, graph, payload, picker, planInput, project, projectInput,
  report, single, uploadPair } from './support.mjs';
import { prepareCase, sampleProject } from './project-workflow.mjs';

const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const dataModule = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
async function operatorModule() {
  async function transpile(name) {
    const source = await readFile(new URL('../src/components/' + name + '.ts',import.meta.url),'utf8');
    return ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
  }
  const layout = dataModule(await transpile('executionPlanGraphLayout'));
  const source = await transpile('operatorMatching');
  return dataModule(source.replace('./executionPlanGraphLayout',layout));
}

function showplan(count, offset = 0, repeatObject = false) {
  function node(index) {
    const first = 2 * index + 1;
    const second = first + 1;
    const physical = second < count ? 'Nested Loops' : first < count ? 'Compute Scalar' : 'Table Scan';
    const logical = physical === 'Nested Loops' ? 'Inner Join' : physical;
    const table = repeatObject ? 0 : index;
    const body = second < count ? '<NestedLoops Optimized="false">' + node(first) + node(second) + '</NestedLoops>'
      : first < count ? '<ComputeScalar>' + node(first) + '</ComputeScalar>'
      : '<TableScan Ordered="false"><Object Database="[Synthetic]" Schema="[dbo]" Table="[Case' + table + ']"/></TableScan>';
    return '<RelOp NodeId="' + (offset + index) + '" PhysicalOp="' + physical + '" LogicalOp="' + logical +
      '" Parallel="false" EstimateRows="100" AvgRowSize="16" EstimateCPU="0.001" EstimateIO="0.01" ' +
      'EstimateRebinds="0" EstimateRewinds="0" EstimatedTotalSubtreeCost="1">' +
      '<OutputList><ColumnReference Column="Id"/></OutputList>' + body + '</RelOp>';
  }
  return '<ShowPlanXML Version="1.571" Build="16.0.1000.6" xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan">' +
    '<BatchSequence><Batch><Statements><StmtSimple StatementId="1" StatementType="SELECT" StatementText="SELECT 66">' +
    '<QueryPlan>' + node(0) + '</QueryPlan></StmtSimple></Statements></Batch></BatchSequence></ShowPlanXML>';
}

const median = values => values.slice().sort((a,b) => a-b)[Math.floor(values.length/2)];
const rounded = value => Math.round(value*1000)/1000;

export async function spatialCheck(page, _context, t) {
  await prepareCase(page);
  const panel = report(page);
  await panel.getByLabel('분석 사례 제목').fill('화면 경계 검증');
  const name = 'e2e-' + 'LongFileName'.repeat(16) + '.sqlplan';
  await planInput(page).setInputFiles(payload(name, await readFile(fixture('comparison-before.sqlplan'))));
  const filename = single(page).getByRole('status').filter({hasText:'분석이 완료되었습니다'});
  await filename.waitFor();
  await compare(page).getByRole('button',{name:'튜닝 전 그래프 열기'}).click();
  const before = compare(page).getByRole('region',{name:'튜닝 전 계획 탐색'});
  await graph(before).getByRole('button',{name:/Nested Loops.*NodeId 10/}).waitFor();
  await panel.getByRole('button',{name:'보고서 미리보기'}).click();
  const preview = panel.getByRole('region',{name:'보고서 미리보기'});
  await preview.getByRole('table',{name:'문장 구조와 추정 비용'}).waitFor();
  for (const width of [360,768,1440]) {
    await page.setViewportSize({width,height:900});
    await page.evaluate(frames);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'viewport overflow at '+width);
    assert.equal(await filename.evaluate(p=>p.scrollWidth<=p.clientWidth+1),true,'file status must wrap at '+width);
    for (const control of [panel.getByLabel('분석 사례 제목'),project(page).getByRole('button',{name:'프로젝트 저장',exact:true}),
      project(page).getByRole('button',{name:'프로젝트 불러오기',exact:true})]) {
      const box = await control.boundingBox();
      assert.ok(box && box.x >= 0 && box.x+box.width <= width+1,'clipped control at '+width);
    }
  }
  await planInput(page).setInputFiles(payload(name,'<broken'));
  const issue = single(page).getByRole('alert').filter({hasText:'XML 문법'});
  await issue.waitFor();
  await page.setViewportSize({width:360,height:900});
  await page.evaluate(frames);
  assert.equal(await issue.evaluate(p=>p.scrollWidth<=p.clientWidth+1),true);

  // Observe repeated local restores using the production form and real File objects.
  const reload = [];
  for (let i=0;i<4;i++) {
    const title = '교체 측정 ' + i;
    const start = performance.now();
    await projectInput(page).setInputFiles(payload('repeat.sqltuning.json',JSON.stringify(sampleProject(title)),'application/json'));
    await project(page).getByRole('button',{name:'프로젝트 교체',exact:true}).click();
    await project(page).getByText(title,{exact:true}).waitFor();
    await page.evaluate(frames);
    if (i>0) reload.push(performance.now()-start);
    assert.equal(await single(page).getByRole('heading',{name:'계획 요약'}).count(),0);
  }
  t.diagnostic('project replacement including Playwright file selection and click, median ms=' + rounded(median(reload)));
}

export async function measureLargePlan(page, _context, t) {
  const sqlMs = [];
  await enterSql(page, 'SELECT * FROM dbo.PerformanceSample');
  for (let i=0;i<4;i++) {
    const ready = page.waitForResponse(endpoint('/api/analyze'));
    const start = performance.now();
    await analyze(page);
    const response = await ready;
    await response.body();
    if(i>0) sqlMs.push(performance.now()-start);
    await page.getByText('검토 항목 1개',{exact:true}).waitFor();
  }

  const reset = async () => {
    await picker(page,'후').setInputFiles(payload('reset.sqlplan','<broken'));
    await compare(page).getByRole('alert').waitFor();
  };
  // One scan vs two scans of the same object, followed by the reverse.
  for (const [a,b] of [[1,3],[3,1]]) {
    if(a===3) await reset();
    await uploadPair(page,payload('ambiguous-before.sqlplan',showplan(a,0,true)),
      payload('ambiguous-after.sqlplan',showplan(b,0,true)));
    const match = compare(page).getByRole('region',{name:'연산자 대응'});
    await match.getByText(/구조적 대응 후보 0건 · 대응 불확실 4건/).waitFor();
    await match.getByText(/공통 근거에 여러 노드/).first().waitFor();
    assert.equal(await match.getByRole('button',{name:'후보 노드 선택'}).count(),0);
  }

  await reset();
  const one = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
  await planInput(page).setInputFiles(payload('over-graph.sqlplan',showplan(501)));
  assert.equal((await one).status(),200);
  await single(page).getByRole('heading',{name:'연산자 (501)'}).waitFor();
  await single(page).getByRole('button',{name:'그래프 보기'}).click();
  await single(page).getByText(/그래프는 계획당 최대 500개/).waitFor();
  assert.equal(await graph(single(page)).count(),0);
  await single(page).getByRole('button',{name:'목록 보기'}).click();
  await single(page).getByRole('button',{name:'다음 연산자'}).waitFor();

  const timings = [];
  const module = await operatorModule();
  for (let run=0;run<4;run++) {
    if(run>0) await reset();
    await page.evaluate(() => {
      window.compareFrame = new Promise(resolve => {
        const observer = new MutationObserver(() => {
          if (!document.querySelector('.matching-summary')) return;
          observer.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(() => {
            const entry = performance.getEntriesByType('resource')
              .filter(item => new URL(item.name).pathname === '/api/execution-plan/compare').at(-1);
            resolve(performance.now() - entry.responseEnd);
          }));
        });
        observer.observe(document.querySelector('.plan-compare-panel'), { childList: true, subtree: true });
      });
    });
    const received = await uploadPair(page,payload('large-before.sqlplan',showplan(500)),payload('large-after.sqlplan',showplan(500,500)));
    const data = await received.json();
    const match = compare(page).getByRole('region',{name:'연산자 대응'});
    await match.getByText(/구조적 대응 후보 500건 · 대응 불확실 0건/).waitFor();
    const values = await page.evaluate(async ({module,data})=>{
      const frame = () => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const compareReady = await window.compareFrame;
      const {matchOperators} = await import(module);
      const left = data.beforePlanSummary.statements[0];
      const right = data.afterPlanSummary.statements[0];
      const map = s=>new Map(s.operators.map(op=>[op.operatorKey,op]));
      const args = [left.queryPlans[0],map(left),right.queryPlans[0],map(right)];
      for(let i=0;i<20;i++) matchOperators(...args);
      const start = performance.now();
      for(let i=0;i<100;i++) matchOperators(...args);
      const matching = (performance.now()-start)/100;
      const buttons = Array.from(document.querySelectorAll('.plan-compare-panel button'));
      const open = name=>buttons.find(button=>button.textContent===name).click();
      const graphStart = performance.now();
      open('튜닝 전 그래프 열기'); open('튜닝 후 그래프 열기');
      await frame();
      const graphs = performance.now()-graphStart;
      const summary = document.querySelector('.correlation-panel > summary');
      const integrationStart = performance.now();
      summary.click();
      await frame();
      const integration = performance.now()-integrationStart;
      if (!summary.parentElement.innerText.includes('문장 RelOp 수')) throw new Error('No integrated 500-node summary.');
      summary.click();
      return {compareReady,matching,graphs,integration};
    },{module,data});
    for (const side of ['전','후']) assert.equal(await graph(compare(page).getByRole('region',{name:'튜닝 '+side+' 계획 탐색'}))
      .getByRole('button').count(),500);
    const timing = received.headers()['server-timing'];
    assert.match(timing,/before-parse;dur=/);
    if(run>0) timings.push(values);
  }
  t.diagnostic('median ms ' + JSON.stringify({sqlClickToBody:rounded(median(sqlMs)),
    ...Object.fromEntries(Object.keys(timings[0]).map(key=>[key,rounded(median(timings.map(row=>row[key]))) ]))}));
}
