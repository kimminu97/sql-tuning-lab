import assert from 'node:assert/strict';
import { download, endpoint, finding, payload, planInput, project, report, runSql, single } from './support.mjs';
import { applyDdl, schemaPlan } from './schema-workflow.mjs';

const markers = /SYNTHETIC_B12_SQL|SYNTHETIC_B12_TABLE|SYNTHETIC_B12_SCHEMA/;

export async function privacyWorkflow(page, context, apiLog) {
  const consoleMessages = [];
  page.on('console', message => consoleMessages.push(message.text()));

  const source = 'SELECT * FROM dbo.SYNTHETIC_B12_TABLE; -- SYNTHETIC_B12_SQL';
  assert.equal((await runSql(page, source)).status(), 200);
  await finding(page, 'SQL001').waitFor();
  await applyDdl(page, 'USE SchemaLab; CREATE TABLE dbo.SYNTHETIC_B12_SCHEMA(Id int);');
  const received = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
  await planInput(page).setInputFiles(payload('local-synthetic.sqlplan', schemaPlan()));
  assert.equal((await received).status(), 200);
  await single(page).getByRole('heading', { name: '계획 요약', exact: true }).waitFor();

  const writeup = report(page);
  const text = '<span data-b12-literal="synthetic">합성 😀 & 표식</span>';
  await writeup.getByLabel('분석 사례 제목').fill(text);
  await writeup.getByRole('button', { name: '보고서 미리보기', exact: true }).press('Enter');
  const preview = writeup.getByRole('region', { name: '보고서 미리보기', exact: true });
  await preview.getByRole('heading', { name: text, exact: true }).waitFor();
  assert.equal(await preview.locator('[data-b12-literal]').count(), 0);
  await preview.getByRole('checkbox').check();
  for (const [format, suffix] of [['HTML', /\.html$/], ['Markdown', /\.md$/]]) {
    const result = await download(page, preview.getByRole('button', { name: format + ' 다운로드' }), suffix);
    const contents = result.bytes.toString('utf8');
    assert.doesNotMatch(contents, markers);
    assert.doesNotMatch(contents, /<span data-b12-literal=/);
    await result.file.delete();
  }

  const local = project(page);
  await local.getByRole('button', { name: '프로젝트 저장', exact: true }).press('Enter');
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const result = await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
  const saved = result.bytes.toString('utf8');
  assert.doesNotMatch(saved, markers);
  assert.equal(JSON.parse(saved).projectTitle, text);
  await result.file.delete();

  const state = await context.storageState({ indexedDB: true });
  const pageState = await page.evaluate(async () => ({
    session: { ...sessionStorage },
    cache: await caches.keys(),
    workers: (await navigator.serviceWorker.getRegistrations()).length,
    location: location.search + location.hash,
  }));
  assert.doesNotMatch(JSON.stringify({ state, pageState, consoleMessages }), markers);
  assert.doesNotMatch(apiLog(), markers);
  assert.deepEqual(pageState.cache, []);
  assert.equal(pageState.workers, 0);
  await page.reload();
  await page.getByRole('textbox', { name: 'T-SQL 입력' }).waitFor();
  assert.doesNotMatch(await page.locator('.monaco-editor').innerText(), markers);
  assert.equal(await finding(page, 'SQL001').count(), 0);
}
