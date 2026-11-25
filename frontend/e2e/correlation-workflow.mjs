import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { compare, download, endpoint, enterSql, finding, fixture, holdResponse, payload, picker, project, projectInput,
  report, runSql, uploadPair, withPage } from './support.mjs';

const measurements = page => report(page).getByRole('region', { name: '실측 성능 분석', exact: true });
const integration = page => report(page).getByRole('region', { name: '실행계획과 SSMS 통합 분석', exact: true });
const preview = page => report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
const privateData = /CORRELATION_PRIVATE|IX_Sample|SYNTHETIC_EXPRESSION_MARKER|<ShowPlanXML|StatementText|operatorKey|queryKey|planKey|statementKey/;
const time = (cpu, elapsed) => 'SQL Server Execution Times:\nCPU time = ' + cpu + ' ms' +
  (elapsed === null ? '.' : ', elapsed time = ' + elapsed + ' ms.');
const io = reads => "Table 'CORRELATION_PRIVATE_<img src=x onerror=alert(1)>[object](https://example.invalid)'." +
  ' Scan count 1, logical reads ' + reads + ', physical reads 0, read-ahead reads 0, lob logical reads 2.';
const linkGroup = (page, side) => integration(page).getByRole('group', { name: '튜닝 ' + side + ' 연결 근거', exact: true });
const linkState = (page, side, state) => linkGroup(page, side).getByRole('status').filter({ hasText: state }).waitFor();
const link = (page, side) => linkGroup(page, side).getByRole('button', { name: '튜닝 ' + side + ' 현재 계획·회차 연결' }).click();

export async function showIntegration(page) {
  const start = performance.now();
  const summary = report(page).getByText('실행계획 · SSMS 통합 분석', { exact: true });
  await summary.focus();
  await page.keyboard.press('Enter');
  await integration(page).getByRole('table', { name: '연결 상태 · 사용자 확인' }).waitFor();
  await integration(page).evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  return performance.now() - start;
}

export async function selectRun(page, text, side = null, withIo = true) {
  const region = measurements(page);
  if (side) await region.getByRole('button', { name: '튜닝 ' + side + ' 회차 추가', exact: true }).click();
  await region.getByLabel('SSMS 메시지', { exact: true }).fill(text);
  await region.getByRole('button', { name: '메시지 해석' }).click();
  await region.getByRole('button', { name: '실행 1행 선택', exact: true }).click();
  if (withIo) {
    const details = region.getByText(/^테이블별 IO 기록/);
    if (await details.locator('..').getAttribute('open') === null) await details.click();
    await region.getByRole('button', { name: '이 회차의 IO 모두 선택' }).click();
  }
  await region.getByRole('checkbox', { name: /^선택한 기록이 이 회차/ }).check();
}

export const confirmScope = page => measurements(page).getByRole('checkbox', { name: /^튜닝 전후 선택한 회차/ }).check();
export const adopt = page => measurements(page).getByRole('button', { name: 'SSMS 집계를 대표 측정값으로 선택' }).click();

export async function checkCorrelation(stack, page, t) {
  const calls = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/')) calls.push(request.postData() ?? '');
  });
  assert.equal((await runSql(page, 'SELECT * FROM dbo.SyntheticCorrelation;')).status(), 200);
  await finding(page, 'SQL001').waitFor();
  const beforeFile = fixture('comparison-before.sqlplan');
  const afterFile = fixture('comparison-after.sqlplan');
  await uploadPair(page, beforeFile, afterFile);
  const afterSelect = compare(page).getByLabel('튜닝 후 문장 선택');
  const selectedAfter = await afterSelect.inputValue();
  assert.ok(selectedAfter);
  await selectRun(page, [time(260, 400), io(1000), time(999, 9900)].join('\n'), '전');
  await measurements(page).getByText(/문장 대응 불확실/).waitFor();
  await selectRun(page, [time(300, 440), io(1000)].join('\n'), '전');
  await selectRun(page, [time(90, 105), io(1500)].join('\n'), '후');
  await confirmScope(page);
  t.diagnostic('integration from keyboard activation to visible ms=' + (await showIntegration(page)).toFixed(1));
  const panel = integration(page);
  for (const side of ['전', '후']) await linkState(page, side, '연결되지 않음');
  await linkGroup(page, '전').getByText('튜닝 전 사용자 확인 편집', { exact: true }).click();
  await linkGroup(page, '전').getByLabel('계획 수집 형태', { exact: true }).selectOption('actual');
  assert.equal(await linkGroup(page, '전').getByRole('checkbox', { name: /같은 실행에서 수집/ }).isDisabled(), true);
  await link(page, '전');
  const after = linkGroup(page, '후');
  await after.getByText('튜닝 후 사용자 확인 편집', { exact: true }).click();
  await after.getByLabel('계획 수집 형태', { exact: true }).selectOption('actual');
  await after.getByLabel('수집 시각 (선택)', { exact: true }).fill('2026-01-01T09:00');
  await after.getByLabel(/연결 확인 메모/).fill('CORRELATION_PRIVATE_ 한글 긴 메모 [링크](https://example.invalid) <img onerror=alert(1)>'.repeat(13));
  await after.getByRole('checkbox', { name: /같은 실행에서 수집/ }).check();
  await link(page, '후');
  await linkState(page, '전', '사용자 지정 연결');
  await linkState(page, '후', '같은 실행에서 수집했다고 사용자 확인');
  await panel.getByText(/실행 경과시간은 감소했고 논리적 읽기는 증가했습니다/).waitFor();
  await panel.getByRole('row', { name: /실행 경과시간.*420.*105.*-315.*감소 75%/ }).waitFor();
  await panel.getByRole('row', { name: /QueryTimeStats 경과시간.*12.*7/ }).waitFor();
  await panel.getByRole('row', { name: /LOB 논리적 읽기.*STATISTICS IO/ }).waitFor();
  assert.equal(await panel.locator('img,[onerror]').count(), 0);

  await panel.getByRole('link', { name: /전후 그래프/ }).click();
  for (const side of ['전', '후']) await compare(page).getByRole('button', { name: '튜닝 ' + side + ' 그래프 열기' }).click();
  assert.equal(await compare(page).getByRole('group', { name: '연산자 그래프', exact: true }).count(), 2);
  await compare(page).getByRole('region', { name: '연산자 대응', exact: true }).waitFor();

  await adopt(page);
  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  await preview(page).getByRole('checkbox').check();
  for (const [type, ext] of [['Markdown', 'md'], ['HTML', 'html']]) {
    const start = performance.now();
    const result = await download(page, preview(page).getByRole('button', { name: type + ' 다운로드' }), 'sql-tuning-report.' + ext);
    t.diagnostic(type + ' download ms=' + (performance.now() - start).toFixed(1));
    const text = result.bytes.toString('utf8').replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
    for (const evidence of ['실행계획과 SSMS 통합 분석', 'STATISTICS TIME', 'STATISTICS IO', 'Showplan XML', '감소 75%',
      '같은 실행에서 수집했다고 사용자 확인', '논리적 읽기는 증가했습니다', '2026-01-01T09:00'])
      assert.ok(text.includes(evidence), evidence);
    assert.doesNotMatch(text, privateData);
  }
  const local = project(page);
  await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const saveStart = performance.now();
  const saved = (await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/)).bytes;
  t.diagnostic('V2 download ms=' + (performance.now() - saveStart).toFixed(1));
  assert.equal(JSON.parse(saved.toString()).schemaVersion, 2);
  assert.doesNotMatch(saved.toString(), privateData);
  assert.equal(JSON.parse(saved.toString()).content.ssms.sides.before.metrics.elapsed.median, 420);
  assert.ok(calls.every(body => !body.includes('CORRELATION_PRIVATE_')));

  await withPage(stack, async restored => {
    const start = performance.now();
    await projectInput(restored).setInputFiles(payload('phase9b.sqltuning.json', saved, 'application/json'));
    await report(restored).getByText(/프로젝트에서 복원한 SSMS 집계/).waitFor();
    t.diagnostic('V2 restore ms=' + (performance.now() - start).toFixed(1));
    await showIntegration(restored);
    await integration(restored).getByText(/이전 SSMS 집계.*현재 연결 재확인 필요/).waitFor();
    await uploadPair(restored, beforeFile, afterFile);
    await linkState(restored, '전', '확인 정보 부족');
    await linkState(restored, '후', '확인 정보 부족');
  });

  const otherAfter = await afterSelect.locator('option').evaluateAll(options =>
    options.find(option => option.value && !option.selected)?.value);
  assert.ok(otherAfter);
  await afterSelect.selectOption(otherAfter);
  await linkState(page, '후', '원본 변경으로 재확인 필요');
  await linkState(page, '전', '사용자 지정 연결');
  await afterSelect.selectOption(selectedAfter);
  await linkState(page, '후', '원본 변경으로 재확인 필요');
  assert.equal(await after.getByRole('checkbox', { name: /같은 실행에서 수집/ }).isChecked(), false);
  await link(page, '후');
  await linkState(page, '후', '사용자 지정 연결');
  await selectRun(page, [time(30, 900), io(500)].join('\n'));
  await linkState(page, '후', '원본 변경으로 재확인 필요');
  await linkState(page, '전', '사용자 지정 연결');
  await confirmScope(page);
  await panel.getByText(/CPU 사용시간은 감소했고 실행 경과시간은 증가했습니다/).waitFor();
  await link(page, '후');
  await panel.getByText(/Showplan 문장 추정 비용은 감소했고 SSMS 실측 경과시간은 증가했습니다/).waitFor();

  await report(page).getByText('측정 조건 확인', { exact: true }).click();
  await report(page).getByLabel('동일한 측정 방법').selectOption('different');
  await panel.getByText('실측 차이 비교 보류 · 서로 다른 측정 조건', { exact: true }).waitFor();
  assert.equal(await panel.getByText(/CPU 사용시간은 감소했고 실행 경과시간은 증가했습니다/).count(), 0);
  await enterSql(page, 'SELECT 23;');
  for (const side of ['전', '후']) await linkState(page, side, '원본 변경으로 재확인 필요');
  await after.getByRole('button', { name: '튜닝 후 연결 확인 해제' }).click();
  await linkState(page, '후', '연결되지 않음');
  assert.doesNotMatch(stack.apiLog(), /CORRELATION_PRIVATE/);
}

export async function checkCorrelationRace(page) {
  await selectRun(page, time(0, null), '전', false);
  await showIntegration(page);
  const panel = integration(page);
  await panel.getByText('선택한 Showplan 자료 없음', { exact: true }).waitFor();
  await panel.getByRole('row', { name: /실행 CPU .*0 · n=1.*한쪽 또는 양쪽/ }).waitFor();
  const tree = await readFile(fixture('tree-2022.sqlplan'), 'utf8');
  const beforeFile = payload('cursor-runtime.sqlplan',
    tree.replace('<QueryPlan>', '<QueryPlan><QueryTimeStats CpuTime="0" ElapsedTime="5" />'));
  await picker(page, '전').setInputFiles(beforeFile);
  await linkState(page, '전', '연결되지 않음');
  await link(page, '전');
  await panel.getByRole('row', { name: /선택 QueryPlan 런타임 기록.*기록 있음/ }).waitFor();
  const held = await holdResponse(page, '/api/execution-plan/compare');
  try {
    await picker(page, '후').setInputFiles(fixture('runtime-2022.sqlplan'));
    await held.ready;
    await linkState(page, '전', '사용자 지정 연결');
    const current = page.waitForResponse(endpoint('/api/execution-plan/compare'));
    await picker(page, '후').setInputFiles(fixture('estimated-2012.sqlplan'));
    assert.equal((await current).status(), 200);
    const afterSelect = compare(page).getByLabel('튜닝 후 문장 선택');
    await afterSelect.locator('option').nth(1).waitFor({ state: 'attached' });
    await afterSelect.selectOption({ index: 1 });
    await panel.getByRole('row', { name: /선택 QueryPlan 런타임 기록.*기록 없음/ }).waitFor();
    await held.finish();
    await panel.getByRole('row', { name: /선택 QueryPlan 런타임 기록.*기록 없음/ }).waitFor();
    await linkState(page, '전', '사용자 지정 연결');
    const querySelect = compare(page).getByLabel('튜닝 전 QueryPlan 선택', { exact: true });
    await querySelect.selectOption({ index: 1 });
    await linkState(page, '전', '원본 변경으로 재확인 필요');
    await querySelect.selectOption({ index: 0 });
    await linkState(page, '전', '원본 변경으로 재확인 필요');
  } finally { held.release(); }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
}
