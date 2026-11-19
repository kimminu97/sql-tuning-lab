
import assert from 'node:assert/strict';
import { mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { analyze, compare, download, enterSql, endpoint, finding, fixture, holdResponse, isLoopback, payload, picker, planInput,
  project, projectInput, report, runSql, single, uploadPair, uploadPlan, withPage } from './support.mjs';

const sql = "SELECT * FROM dbo.E2E_PRIVATE_TABLE WHERE YEAR(E2E_PRIVATE_DATE) = 2026 AND Code = 'E2E_PRIVATE_LITERAL';";
const memo = '합성 기록 ' + '[링크](https://example.invalid) <img src=x onerror=alert(1)>';
const privateSource = /E2E_PRIVATE_|20260101|REVIEW_DB_6B|REVIEW_LITERAL_6B|synthetic_private_value|IX_Before|SyntheticDb|<ShowPlanXML|ParameterCompiledValue|operatorKey|planKey|statementKey|StatementText/;
const jsonFile = (name, source) => payload(name, typeof source === 'string' ? source : JSON.stringify(source), 'application/json');
const untrustedText = (text) => text.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n));
const preview = page => report(page).getByRole('region',{name:'보고서 미리보기'});
const titleField = page => report(page).getByLabel('분석 사례 제목',{exact:true});
const assertRow = (page, name) => preview(page).getByRole('row',{name,exact:true}).waitFor();

export async function prepareCase(page) {
  const response = await runSql(page,sql);
  assert.equal(response.status(),200);
  await finding(page,'SQL002').waitFor();
  await uploadPlan(page,'comparison-before.sqlplan');
  await uploadPair(page,fixture('matching-before.sqlplan'),fixture('matching-after.sqlplan'));
  const matching = compare(page).getByRole('region',{name:'연산자 대응'});
  await matching.getByText(/구조적 대응 후보 1건/).waitFor();
  await matching.getByRole('button',{name:'후보 노드 선택'}).click();
  await matching.getByRole('button',{name:'선택한 두 노드 대응 확인'}).click();
}

async function record(page) {
  const panel = report(page);
  await titleField(page).fill('합성 튜닝 사례');
  await panel.getByLabel('분석 목적 또는 메모').fill('전후 조건 점검');
  await panel.getByLabel('별도 메모').fill(memo);
  await panel.getByText('사용자 실측 성능 입력',{exact:true}).click();
  await panel.getByLabel('실행시간 단위',{exact:true}).selectOption('s');
  for (const [name,value] of [
    ['튜닝 전 실행시간','0.2'], ['튜닝 후 실행시간','0.05'],
    ['튜닝 전 CPU 시간','40'], ['튜닝 후 CPU 시간','45'],
    ['튜닝 전 논리적 읽기','1000'], ['튜닝 후 논리적 읽기','600'],
    ['튜닝 전 물리적 읽기','0'], ['튜닝 후 물리적 읽기','1'],
    ['측정 시점','2026-11-19T14:45'], ['측정 방법','수동 기록'], ['측정 조건 설명','합성 측정'],
  ]) await panel.getByLabel(name,{exact:true}).fill(value);
  await panel.getByText('측정 조건 확인',{exact:true}).click();
  await panel.getByLabel('동일한 DB 및 서버 환경').selectOption('different');
  await panel.getByRole('button',{name:'현재 분석 자료와 연결 확인'}).click();
}

async function openPreview(page) {
  await report(page).getByRole('button',{name:'보고서 미리보기'}).focus();
  await page.keyboard.press('Enter');
  await preview(page).getByRole('heading',{name:'보고서 미리보기',exact:true}).waitFor();
}

async function reports(page, context, historical) {
  const panel = preview(page);
  const checkbox = panel.getByRole('checkbox');
  const mdButton = panel.getByRole('button',{name:'Markdown 다운로드'});
  const htmlButton = panel.getByRole('button',{name:'HTML 다운로드'});
  assert.equal(await mdButton.isDisabled(),true);
  await checkbox.focus();
  await page.keyboard.press('Space');
  const md = await download(page,mdButton,'sql-tuning-report.md');
  const html = await download(page,htmlButton,'sql-tuning-report.html');
  const markdown = md.bytes.toString('utf8');
  const htmlSource = html.bytes.toString('utf8');
  assert.doesNotMatch(markdown,/https:|<img|<script/);
  assert.match(markdown,/&#91;링크&#93;/);
  assert.doesNotMatch(htmlSource,/<(?:img|script)\b|<[^>]+\ssrc=/);
  for (const text of [untrustedText(markdown),htmlSource]) {
    assert.doesNotMatch(text,privateSource);
    for (const value of ['현재 세션에서 분석됨','SQL002','선택 연산자 런타임 비교 보류',
      '사용자가 입력한 실측 성능','관측된 측정값 차이','직접 비교 주의','감소 75%']) assert.ok(text.includes(value),value);
    assert.equal(text.includes('저장된 프로젝트 기록'), historical);
  }
  const dir = await mkdtemp(join(tmpdir(),'sql-tuning-e2e-'));
  const path = join(dir,'report.html');
  try {
    await html.file.saveAs(path);
    const local = await context.newPage();
    const external = [];
    local.on('request', request => { if (/^https?:/.test(request.url()) && !isLoopback(request.url())) external.push(request.url()); });
    await local.goto(pathToFileURL(path).href);
    await local.getByText(/합성 기록.*onerror/).waitFor();
    assert.equal(await local.locator('script,img,[onerror],[href],[src]').count(),0);
    assert.deepEqual(external,[]);
    await local.emulateMedia({media:'print'});
    assert.equal(await local.locator('main').evaluate(el=>getComputedStyle(el).paddingTop),'0px');
    await local.close();
  } finally {
    await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(dir);
  }
}

export async function checkReport(page, context, t) {
  await prepareCase(page);
  await record(page);
  const start = performance.now();
  await openPreview(page);
  t.diagnostic('report keyboard activation to rendered preview ms=' + (performance.now()-start).toFixed(1));
  await assertRow(page,'실행시간 (ms) 200 50 -150 감소 75%');
  await assertRow(page,'CPU 시간 (ms) 40 45 5 증가 12.5%');
  await assertRow(page,'논리적 읽기 (페이지) 1,000 600 -400 감소 40%');
  await assertRow(page,'물리적 읽기 (페이지) 0 1 1 보류 · 전 값 0');
  await preview(page).getByText(/검증 정보 부족 · 확인되지 않은/).waitFor();
  await reports(page,context,false);
  const after = report(page).getByLabel('튜닝 후 실행시간',{exact:true});
  await after.fill('0.2');
  await assertRow(page,'실행시간 (ms) 200 200 0 변화 없음 (0%)');
  await after.fill('0.3');
  await assertRow(page,'실행시간 (ms) 200 300 100 증가 50%');
  await after.fill('');
  await assertRow(page,'실행시간 (ms) 200 미입력 — —');
  await after.fill('Infinity');
  await report(page).getByText('잘못된 숫자 입력을 수정한 뒤 내보내세요.').waitFor();
  assert.equal(await preview(page).getByRole('button',{name:'HTML 다운로드'}).isDisabled(),true);
  await after.fill('0.05');
  await enterSql(page,'SELECT 2');
  await preview(page).getByText(/연결 재확인 필요/).waitFor();
  assert.equal(await preview(page).getByRole('table',{name:'SQL 진단',exact:true}).count(),0);
  await assertRow(page,'실행시간 (ms) 200 50 -150 감소 75%');
}

async function save(page) {
  const local = project(page);
  await local.getByRole('button',{name:'프로젝트 저장',exact:true}).click();
  await local.getByRole('checkbox',{name:/저장할 작성 정보/}).check();
  const start = performance.now();
  const output = await download(page,local.getByRole('button',{name:'프로젝트 JSON 다운로드'}),/^sql-tuning-.*\.sqltuning\.json$/);
  const text = output.bytes.toString('utf8');
  assert.doesNotMatch(text,privateSource);
  return { data: JSON.parse(text), text, time: performance.now()-start };
}

export async function checkProject(stack,page,t) {
  await prepareCase(page);
  await record(page);
  const first = await save(page);
  await report(page).getByLabel('별도 메모').fill(memo+'\n이어 쓴 메모');
  await project(page).getByText(/저장하지 않은 변경사항/).waitFor();
  const saved = await save(page);
  t.diagnostic('project download click to file read ms=' + saved.time.toFixed(1));
  assert.equal(saved.data.schemaVersion,1);
  assert.equal(saved.data.projectId,first.data.projectId);
  assert.equal(saved.data.createdAt,first.data.createdAt);
  assert.ok(saved.data.updatedAt>first.data.updatedAt);
  assert.deepEqual(saved.data.content.measurements.values.elapsed,{before:{input:'0.2',canonical:200},after:{input:'0.05',canonical:50}});
  assert.equal(saved.data.content.measurements.values.physical.before.canonical,0);
  assert.equal(saved.data.content.measurements.repetitions.canonical,null);
  assert.equal(saved.data.content.snapshot.comparison.matches.confirmed,1);
  await withPage(stack,async (restored,context)=>{
    const calls = [];
    restored.on('request',req=>{ if(new URL(req.url()).pathname.startsWith('/api/')) calls.push(req.method()); });
    const start = performance.now();
    await projectInput(restored).setInputFiles(jsonFile('saved.sqltuning.json',saved.text));
    await project(restored).getByText(/파일에서 불러옴/).waitFor();
    t.diagnostic('project file input to restored workspace ms=' + (performance.now()-start).toFixed(1));
    assert.deepEqual(calls,[]);
    assert.equal(await titleField(restored).inputValue(),'합성 튜닝 사례');
    assert.equal(await report(restored).getByLabel('별도 메모').inputValue(),memo+'\n이어 쓴 메모');
    await restored.waitForFunction(()=>document.querySelector('.monaco-editor .view-line')?.textContent?.trim()==='');
    assert.equal(await single(restored).getByRole('heading',{name:'계획 요약'}).count(),0);
    await report(restored).getByText('사용자 실측 성능 입력',{exact:true}).click();
    assert.equal(await report(restored).getByLabel('튜닝 전 실행시간',{exact:true}).inputValue(),'0.2');
    await report(restored).getByText('측정 조건 확인',{exact:true}).click();
    assert.equal(await report(restored).getByLabel('동일한 DB 및 서버 환경').inputValue(),'different');
    await openPreview(restored);
    await preview(restored).getByText(/복원한 실측값은 별도 기록/).waitFor();
    await preview(restored).getByRole('table',{name:'이전 SQL 진단 건수'}).getByRole('row',{name:'SQL002 1'}).waitFor();
    assert.equal(await preview(restored).getByRole('table',{name:'SQL 진단',exact:true}).count(),0);
    await prepareCase(restored);
    await report(restored).getByRole('button',{name:'현재 분석 자료와 연결 확인'}).click();
    await preview(restored).getByText(/연결 확인 · 사용자가/).waitFor();
    await reports(restored,context,true);
    await picker(restored,'후').setInputFiles(payload('replaced.sqlplan','<broken'));
    await compare(restored).getByRole('alert').waitFor();
    await preview(restored).getByText(/연결 재확인 필요/).waitFor();
    await assertRow(restored,'실행시간 (ms) 200 50 -150 감소 75%');
  });
}

export function sampleProject(title = '경계 검증 한글😀') {
  const time = '2026-11-19T04:00:00.000Z';
  const number = (input = '', canonical = null) => ({ input, canonical });
  const values = Object.fromEntries(['elapsed','cpu','logical','physical'].map(name =>
    [name,{ before:number(), after:number() }]));
  values.elapsed = {before:number('200',200), after:number('0',0)};
  return { format:'sql-tuning-lab-project',schemaVersion:1,applicationVersion:'0.1.0',
    projectId:'e8ee3265-1e72-4ae9-af5c-659a901b2cd1',projectTitle:title,createdAt:time,updatedAt:time,
    content:{ purpose:'UTF-8 경계',memo:'한글😀',snapshot:null,measurements:{
      values,elapsedUnit:'ms',cpuUnit:'ms',repetitions:number(),
      conditions:Object.fromEntries(['server','parameters','scope','statistics','execution','method','cache','repeat']
        .map(name=>[name,'unconfirmed'])),
      measuredAt:'',method:'',context:'',aggregation:'',serverVersion:'',dataScope:'',changes:'',
    } },
  };
}

export async function checkProjectBoundaries(page) {
  const local = project(page);
  for (const size of [131071,131072,131073]) {
    const sample = sampleProject('한글😀 경계 ' + size);
    const json = JSON.stringify(sample);
    assert.ok(Buffer.byteLength(json,'utf8')>json.length);
    const sized = json + ' '.repeat(size-Buffer.byteLength(json,'utf8'));
    assert.equal(Buffer.byteLength(sized,'utf8'),size);
    assert.deepEqual(JSON.parse(sized),sample);
    await projectInput(page).setInputFiles(jsonFile('boundary.sqltuning.json',sized));
    if (size===131071) await local.getByText(sample.projectTitle,{exact:true}).waitFor();
    else if (size===131072) {
      await local.getByRole('button',{name:'프로젝트 교체',exact:true}).click();
      await local.getByText(sample.projectTitle,{exact:true}).waitFor();
    } else await local.getByRole('alert').filter({hasText:'128 KiB 이하'}).waitFor();
  }
  assert.equal(await titleField(page).inputValue(),'한글😀 경계 131072');

  const bad = [
    ['{wrong',/JSON 문법/],
    [{...sampleProject(),format:'bad'},/형식/],
    [{...sampleProject(),schemaVersion:2},/버전/],
    [{...sampleProject(),unexpected:1},/속성/],
    [JSON.stringify(sampleProject()).replace('"purpose":','"__proto__":{"e2ePolluted":true},"purpose":'),/허용되지 않는/],
    ['{"nest":'.repeat(20)+'0'+'}'.repeat(20),/깊/],
    [JSON.stringify(sampleProject()).replace('"canonical":200','"canonical":-1'),/수치/],
    [{...sampleProject(),updatedAt:'2026-02-30T00:00:00.000Z'},/날짜/],
  ];
  for (const [source,message] of bad) {
    await projectInput(page).setInputFiles(jsonFile('error.sqltuning.json',source));
    await local.getByRole('alert').filter({hasText:message}).waitFor();
    assert.equal(await titleField(page).inputValue(),'한글😀 경계 131072');
  }
  assert.equal(await page.evaluate(()=>Object.hasOwn(Object.prototype,'e2ePolluted')),false);
  const open = local.getByRole('button',{name:'프로젝트 불러오기'});
  await open.focus();
  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('Enter');
  await (await chooser).setFiles(jsonFile('cancel.sqltuning.json',sampleProject('취소 대상')));
  const cancel = local.getByRole('button',{name:'불러오기 취소'});
  await cancel.waitFor();
  await page.waitForFunction(el=>document.activeElement===el,await cancel.elementHandle());
  await page.keyboard.press('Enter');
  await cancel.waitFor({state:'hidden'});
  assert.equal(await titleField(page).inputValue(),'한글😀 경계 131072');
  assert.equal(await open.evaluate(el=>document.activeElement===el),true,'cancel must restore focus to the opener');
}

export async function checkProjectRace(page) {
  const array = [];
  try {
    const planCompare = await holdResponse(page,'/api/execution-plan/compare'); array.push(planCompare);
    await picker(page,'전').setInputFiles(fixture('matching-before.sqlplan'));
    await compare(page).getByText(/matching-before.sqlplan · 유효한/).waitFor();
    await picker(page,'후').setInputFiles(fixture('matching-after.sqlplan'));
    assert.equal(await planCompare.ready,200);
    const one = await holdResponse(page,'/api/execution-plan/analyze'); array.push(one);
    await planInput(page).setInputFiles(fixture('comparison-before.sqlplan'));
    assert.equal(await one.ready,200);
    const analysis = await holdResponse(page,'/api/analyze'); array.push(analysis);
    await enterSql(page,sql);
    await analyze(page);
    assert.equal(await analysis.ready,200);
    await projectInput(page).setInputFiles(jsonFile('new.sqltuning.json',sampleProject('완전히 새 사례')));
    await project(page).getByRole('button',{name:'프로젝트 교체',exact:true}).click();
    await project(page).getByText('완전히 새 사례',{exact:true}).waitFor();
    for (const gate of array) await gate.finish();
    assert.equal(await finding(page,'SQL002').count(),0);
    assert.equal(await single(page).getByRole('heading',{name:'계획 요약'}).count(),0);
    assert.equal(await compare(page).getByRole('table',{name:'문장 비교 요약'}).count(),0);
    await openPreview(page);
    await assertRow(page,'실행시간 (ms) 200 0 -200 감소 100%');
    assert.equal(await preview(page).getByRole('table',{name:'SQL 진단',exact:true}).count(),0);
  } finally { array.forEach(gate=>gate.release()); }
}
