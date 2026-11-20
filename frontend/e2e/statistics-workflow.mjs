import assert from 'node:assert/strict';
import { download, enterSql, finding, fixture, payload, project, projectInput, report, runSql, uploadPair, withPage } from './support.mjs';

const rawMarker = /E2E_SSMS_PRIVATE|Blocking lab target|Outlier waiver|SQL Server Execution Times|Worktable/;
const stage = page => report(page).getByRole('region', { name: '실측 성능 분석', exact: true });
const preview = page => report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
const table = page => stage(page).getByRole('region', { name: 'SSMS 반복 측정 비교', exact: true });
const time = (cpu, elapsed) => 'SQL Server Execution Times:\nCPU time = ' + cpu + ' ms' +
  (elapsed === null ? '.' : ', elapsed time = ' + elapsed + ' ms.');
const io = (name, logical, physical) => "Table '" + name + "'. Scan count 1, logical reads " + logical +
  (physical === null ? '' : ', physical reads ' + physical) + ', read-ahead reads 13, lob logical reads 8.';
const choose = (panel, line) => panel.getByRole('button', { name: '실행 ' + line + '행 선택', exact: true }).click();
const confirmRun = panel => panel.getByRole('checkbox', { name: /^선택한 기록이 이 회차/ }).check();

async function add(panel, side, input) {
  await panel.getByRole('button', { name: '튜닝 ' + side + ' 회차 추가', exact: true }).click();
  if (typeof input === 'string') await panel.getByLabel('SSMS 메시지', { exact: true }).fill(input);
  else await panel.getByLabel('측정 텍스트 파일').setInputFiles(input);
}

async function openPlanPair(page) {
  await uploadPair(page, fixture('comparison-before.sqlplan'), fixture('comparison-after.sqlplan'));
  await page.getByRole('region', { name: '실행계획 비교', exact: true }).getByText('문장 추정 비용', { exact: true }).waitFor();
}

async function verifyMetric(page, label, expected) {
  const row = table(page).getByRole('row', { name: new RegExp(label) });
  const values = await row.getByRole('cell').allTextContents();
  assert.deepEqual(values, expected);
}

export async function statisticsWorkflow(stack, page, t) {
  const apiRequests = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.postData() ?? '');
  });
  const sql = 'SELECT * FROM dbo.MeasurementSynthetic;';
  assert.equal((await runSql(page, sql)).status(), 200);
  await finding(page, 'SQL001').waitFor();
  await openPlanPair(page);
  const panel = stage(page);
  const manual = report(page);
  await manual.getByLabel('별도 메모').fill('사용자 메모 유지');
  await manual.getByText('사용자 실측 성능 입력', { exact: true }).click();
  await manual.getByLabel('튜닝 전 실행시간', { exact: true }).fill('777');

  const dangerousObject = 'E2E_SSMS_PRIVATE_<img src=x onerror=alert(1)>[link](https://example.invalid)';
  const first = [
    'SQL Server parse and compile time:\nCPU time = 0 ms, elapsed time = 12 ms.',
    time(260, 400), time(720, 999), io(dangerousObject, 23940, 0), io('Worktable', 60, 0),
  ].join('\n');
  await add(panel, '전', first);
  await panel.getByLabel(/대상 문장 설명/).fill('Blocking lab target');
  const start = performance.now();
  await panel.getByRole('button', { name: '메시지 해석' }).focus();
  await page.keyboard.press('Enter');
  await panel.getByText('TIME 3건 · IO 2건', { exact: true }).waitFor();
  t.diagnostic('small message parse click to display ms=' + (performance.now() - start).toFixed(1));
  await panel.getByText(/문장 대응 불확실/).waitFor();
  assert.equal(await panel.getByRole('region', { name: 'SSMS 반복 측정 비교' }).count(), 0);
  await panel.getByRole('row', { name: /구문 분석·컴파일 · 1–2행 0 12/ }).waitFor();
  await choose(panel, 3);
  await panel.getByText(/^테이블별 IO 기록/).click();
  await panel.getByText(dangerousObject, { exact: true }).waitFor();
  assert.equal(await panel.locator('img,[onerror]').count(), 0);
  await panel.getByRole('checkbox', { name: 'IO 7행 선택' }).check();
  await panel.getByRole('checkbox', { name: 'IO 8행 선택' }).check();
  await confirmRun(panel);

  await add(panel, '전', [time(300, 440), io('E2E_SSMS_PRIVATE_ONLY', 24000, null)].join('\n'));
  await panel.getByRole('button', { name: '메시지 해석' }).click();
  await choose(panel, 1);
  await panel.getByText(/^테이블별 IO 기록/).click();
  await panel.getByRole('button', { name: '이 회차의 IO 모두 선택' }).click();
  await confirmRun(panel);
  await add(panel, '전', time(9900, 10_000));
  await panel.getByRole('button', { name: '메시지 해석' }).click();
  await choose(panel, 1);
  await confirmRun(panel);
  const exclude = panel.getByRole('checkbox', { name: '이 회차를 집계에서 제외' });
  await exclude.check();
  await panel.getByLabel(/집계 제외 이유/).fill('Outlier waiver');
  await panel.getByText(/튜닝 전 전체 3회 · 선택 확인 2회 · 집계 제외 1회/).waitFor();
  await exclude.uncheck();
  await panel.getByText(/튜닝 전 전체 3회 · 선택 확인 3회 · 집계 제외 0회/).waitFor();
  await exclude.check();

  const afterBytes = Buffer.concat([Buffer.from([255, 254]), Buffer.from(
    [time(90, 105), io('E2E_SSMS_PRIVATE_AFTER', 6000, 4)].join('\r\n'), 'utf16le')]);
  await add(panel, '후', { name: 'after.txt', buffer: afterBytes, mimeType: 'text/plain' });
  await panel.getByRole('button', { name: '메시지 해석' }).click();
  await choose(panel, 1);
  await panel.getByText(/^테이블별 IO 기록/).click();
  await panel.getByRole('button', { name: '이 회차의 IO 모두 선택' }).click();
  await confirmRun(panel);
  await verifyMetric(page, '실행시간', ['420 · n=2최소 400 · 최대 440', '105 · n=1최소 105 · 최대 105', '보류', '보류']);
  await panel.getByRole('checkbox', { name: /^튜닝 전후 선택한 회차/ }).check();
  await verifyMetric(page, '실행시간', ['420 · n=2최소 400 · 최대 440', '105 · n=1최소 105 · 최대 105', '-315', '감소 75%']);
  await verifyMetric(page, '논리적 읽기', ['24,000 · n=2최소 24,000 · 최대 24,000', '6,000 · n=1최소 6,000 · 최대 6,000', '-18,000', '감소 75%']);
  await verifyMetric(page, '물리적 읽기', ['0 · n=1최소 0 · 최대 0', '4 · n=1최소 4 · 최대 4', '4', '보류 · 전 값 0']);
  await panel.getByText(/조건 검증 부족/).waitFor();
  await manual.getByText('측정 조건 확인', { exact: true }).click();
  await manual.getByLabel('동일한 측정 방법').selectOption('different');
  await panel.getByText(/직접 비교 주의/).waitFor();
  await panel.getByRole('button', { name: 'SSMS 집계를 대표 측정값으로 선택' }).click();
  const planLink = manual.getByRole('button', { name: '현재 선택한 전후 실행계획과 SSMS 측정 연결 확인' });
  await planLink.click();
  assert.equal(await manual.getByLabel('튜닝 전 실행시간', { exact: true }).inputValue(), '777');
  assert.equal(await manual.getByLabel('별도 메모').inputValue(), '사용자 메모 유지');
  await manual.getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  await preview(page).getByRole('checkbox').check();
  for (const [format, extension] of [['Markdown', 'md'], ['HTML', 'html']]) {
    const escaped = (await download(page, preview(page).getByRole('button', { name: format + ' 다운로드' }),
      'sql-tuning-report.' + extension)).bytes.toString('utf8');
    const output = escaped.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n));
    for (const text of ['대표 측정값 · SSMS 반복 측정', 'SSMS STATISTICS IO/TIME', '사용자 직접 입력', '실행계획 전후 비교',
      '감소 75%', '집계 제외', '서로 다른 측정 조건', '사용자 메모 유지']) assert.ok(output.includes(text), text);
    assert.doesNotMatch(output, rawMarker);
  }

  const local = project(page);
  await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const saved = (await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }),
    /\.sqltuning\.json$/)).bytes.toString('utf8');
  assert.doesNotMatch(saved, rawMarker);
  const data = JSON.parse(saved);
  assert.equal(data.schemaVersion, 2);
  assert.equal(data.content.ssms.source, 'ssms-selected');
  assert.deepEqual(data.content.ssms.sides.before.metrics.elapsed, { n: 2, median: 420, min: 400, max: 440 });
  assert.equal(data.content.measurements.values.elapsed.before.canonical, 777);
  assert.equal(apiRequests.filter(body => rawMarker.test(body)).length, 0);
  assert.doesNotMatch(stack.apiLog(), rawMarker);

  await withPage(stack, async restored => {
    const calls = [];
    restored.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) calls.push(request.method()); });
    await projectInput(restored).setInputFiles(payload('saved.sqltuning.json', saved, 'application/json'));
    const destination = report(restored);
    await destination.getByText(/프로젝트에서 복원한 SSMS 집계/).waitFor();
    assert.deepEqual(calls, []);
    assert.equal(await stage(restored).getByLabel('SSMS 메시지', { exact: true }).count(), 0);
    await destination.getByRole('button', { name: '보고서 미리보기', exact: true }).click();
    await preview(restored).getByRole('heading', { name: /이전 SSMS 측정 기록/ }).locator('..')
      .getByText(/원본 재연결 필요.*복원한 실측값/).waitFor();
    assert.equal((await runSql(restored, sql)).status(), 200);
    await openPlanPair(restored);
    await destination.getByRole('button', { name: '현재 선택한 전후 실행계획과 SSMS 측정 연결 확인' }).click();
    await preview(restored).getByRole('heading', { name: '대표 측정값 · SSMS 반복 측정', exact: true }).waitFor();
    await enterSql(restored, 'SELECT 2;');
    await preview(restored).getByText(/연결 재확인 필요.*별도 기록/).waitFor();
    assert.equal((await runSql(restored, sql)).status(), 200);
    await destination.getByRole('button', { name: '현재 선택한 전후 실행계획과 SSMS 측정 연결 확인' }).click();
    await restored.getByLabel(/튜닝 후 \.sqlplan/).setInputFiles(payload('replacement.sqlplan', '<invalid/>'));
    await preview(restored).getByText(/연결 재확인 필요.*별도 기록/).waitFor();
  });
}

export async function statisticsLimits(page, t) {
  const panel = stage(page);
  await add(panel, '전', 'SQL Server Execution Times:\nCPU time = 0 ms.');
  await panel.getByRole('button', { name: '메시지 해석' }).click();
  await choose(panel, 1);
  await confirmRun(panel);
  await verifyMetric(page, 'CPU 시간', ['0 · n=1최소 0 · 최대 0', '미기록 · n=0', '보류', '보류']);
  await verifyMetric(page, '실행시간', ['미기록 · n=0', '미기록 · n=0', '보류', '보류']);
  await panel.getByRole('button', { name: 'SSMS 집계를 대표 측정값으로 선택' }).click();
  const invalidateStarted = performance.now();
  await panel.getByLabel('SSMS 메시지', { exact: true }).fill(time(5, 2));
  assert.equal(await table(page).count(), 0);
  assert.equal(await report(page).getByText('대표 측정값 · 사용자가 선택한 SSMS 집계', { exact: true }).count(), 0);
  t.diagnostic('edit to comparison and report invalidation ms=' + (performance.now() - invalidateStarted).toFixed(1));
  const file = panel.getByLabel('측정 텍스트 파일');
  await file.setInputFiles({ name: 'bad.txt', mimeType: 'text/plain', buffer: Buffer.from([0, 0xff, 0x12]) });
  await panel.getByRole('alert').filter({ hasText: 'UTF-8' }).waitFor();
  await file.setInputFiles({ name: 'limit.txt', mimeType: 'text/plain', buffer: Buffer.alloc(2 * 1024 * 1024 + 1, 32) });
  await panel.getByRole('alert').filter({ hasText: '2 MiB' }).waitFor();
  assert.equal(await panel.getByRole('button', { name: '메시지 해석' }).isDisabled(), true);

  await page.evaluate(() => {
    const original = Blob.prototype.arrayBuffer;
    let release;
    let finished;
    const gate = new Promise(resolve => { release = resolve; });
    const read = new Promise(resolve => { finished = resolve; });
    Blob.prototype.arrayBuffer = async function () {
      if (!(this instanceof File) || this.name !== 'delayed.txt') return original.call(this);
      await gate;
      try { return await original.call(this); }
      finally { finished(); }
    };
    window.releaseStatisticsFile = async () => {
      release();
      await read;
      Blob.prototype.arrayBuffer = original;
      await new Promise(requestAnimationFrame);
    };
  });
  await file.setInputFiles(payload('delayed.txt', time(900, 800), 'text/plain'));
  await panel.getByText('파일 읽는 중', { exact: true }).waitFor();
  const input = panel.getByLabel('SSMS 메시지', { exact: true });
  await input.fill(time(7, 6));
  await page.evaluate(() => window.releaseStatisticsFile());
  assert.equal(await input.inputValue(), time(7, 6));
  await panel.getByRole('button', { name: '메시지 해석' }).click();
  await panel.getByRole('row', { name: /실행 · 1–2행 7 6/ }).waitFor();

  const line = io('E2E_SSMS_PRIVATE_LARGE', 12, 0);
  const measurements = {};
  for (const [size, records, blanks] of [['medium', 180, ''], ['large', 1650, ' '.repeat(1100) + '\n']]) {
    const text = (line + '\n' + blanks).repeat(records) + time(8, 12);
    await file.setInputFiles(payload(size + '.txt', text, 'text/plain'));
    const parse = panel.getByRole('button', { name: '메시지 해석' });
    await parse.click();
    const status = panel.getByText('TIME 1건 · IO ' + records + '건', { exact: true });
    await status.waitFor();
    const times = [];
    for (let repeat = 0; repeat < 3; repeat++) {
      const start = performance.now();
      await parse.click();
      await status.waitFor();
      await panel.evaluate(element => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      times.push(performance.now() - start);
    }
    measurements[size] = { bytes: Buffer.byteLength(text), parseDisplayMs: Number(times.sort((a, b) => a - b)[1].toFixed(1)) };
    await panel.getByText(/^테이블별 IO 기록/).click();
    const rows = panel.getByRole('region', { name: '테이블별 IO 통계', exact: true }).getByRole('row');
    assert.equal(await rows.count(), 41);
    await panel.getByRole('button', { name: 'IO 다음' }).click();
    assert.equal(await rows.count(), 41);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await panel.getByText(/^테이블별 IO 기록/).click();
  }
  t.diagnostic('SSMS controls ' + JSON.stringify(measurements));
}
