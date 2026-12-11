import assert from 'node:assert/strict';
import { download, enterSql, finding, payload, planInput, project, projectInput, report, runSql, single } from './support.mjs';
import { openTuning } from './integrated-workflow.mjs';
import { applyDdl, schemaPanel, schemaPlan } from './schema-workflow.mjs';

const sql = 'SELECT Id FROM dbo.T WHERE YEAR(D)=2026;';
const focus = element => element.evaluate(node => document.activeElement === node);

export async function reviewKeyboard(page) {
  await runSql(page, sql);
  await openTuning(page);
  const pane = page.locator('.integrated-panel');
  const list = pane.getByRole('list', { name: '종합 검토 목록' });
  const row = list.getByRole('button', { name: /SQL002/ });
  await row.press('Enter');
  const detail = pane.getByRole('region', { name: '종합 검토 상세', exact: true });
  await detail.waitFor();
  assert.equal(await focus(detail), true, 'Opening a row moves keyboard focus to its detail.');
  await page.keyboard.press('Tab');
  const back = detail.getByRole('button', { name: '검토 목록으로 돌아가기' });
  assert.equal(await focus(back), true);
  await page.keyboard.press('Space');
  assert.equal(await focus(row), true);
  assert.equal(await row.getAttribute('aria-expanded'), 'false');
  const extended = pane.getByText('상세 필터', { exact: false }).first();
  assert.equal(await pane.getByLabel('근거 출처').isVisible(), false);
  await extended.press('Enter');
  await pane.getByLabel('근거 출처').selectOption('sql');
  await extended.press('Enter');
  await pane.getByText('상세 필터 · 1개 적용', { exact: true }).waitFor();
}

export async function workspaceStart(page) {
  const jump = page.getByRole('navigation', { name: '작업 영역' });
  await jump.getByRole('link', { name: '실행계획', exact: true }).press('Enter');
  assert.equal(await focus(single(page).getByRole('heading', { name: '실행계획 파일 분석' })), true);
  await jump.getByRole('link', { name: '종합 검토', exact: true }).press('Enter');
  const pane = page.locator('.integrated-panel > summary');
  assert.equal(await focus(pane), true);
  await page.keyboard.press('Enter');
  await page.locator('.integrated-body').waitFor();
  const editor = page.getByRole('textbox', { name: 'T-SQL 입력' });
  await enterSql(page, sql);
  await editor.press('Control+m');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => !document.activeElement.closest('.monaco-editor')), true);
  await editor.press('Control+m');
  await runSql(page, sql);
  await finding(page, 'SQL002').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}

export async function reportRecovery(page) {
  await runSql(page, sql);
  const pane = report(page);
  const launch = pane.getByRole('button', { name: '보고서 미리보기', exact: true });
  await launch.press('Enter');
  const preview = pane.getByRole('region', { name: '보고서 미리보기', exact: true });
  await preview.waitFor();
  assert.equal(await focus(preview), true);
  await preview.getByRole('checkbox').check();
  await page.evaluate(() => {
    const original = URL.createObjectURL;
    URL.createObjectURL = () => {
      URL.createObjectURL = original;
      throw new Error('SYNTHETIC_DOWNLOAD_DETAIL');
    };
  });
  const markdown = preview.getByRole('button', { name: 'Markdown 다운로드' });
  await markdown.press('Enter');
  const error = preview.getByRole('alert');
  await error.filter({ hasText: /다시 시도하세요/ }).waitFor();
  assert.doesNotMatch(await error.textContent(), /SYNTHETIC_DOWNLOAD_DETAIL/);
  assert.equal(await preview.getByRole('checkbox').isChecked(), true);
  const file = await download(page, markdown, /\.md$/);
  assert.ok(file.bytes.length > 0);
  await file.file.delete();
  assert.equal(await error.count(), 0);
  await preview.getByRole('status').filter({ hasText: /Markdown 다운로드를 요청했습니다/ }).waitFor();
  const local = project(page);
  const save = local.getByRole('button', { name: '프로젝트 저장', exact: true });
  await save.press('Enter');
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const saved = await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
  await saved.file.delete();
  assert.equal(await focus(save), true);
  const stored = payload('workspace.sqltuning.json', saved.bytes, 'application/json');
  const open = local.getByRole('button', { name: '프로젝트 불러오기', exact: true });
  await projectInput(page).setInputFiles(stored);
  const keep = local.getByRole('button', { name: '불러오기 취소' });
  await keep.waitFor();
  assert.equal(await focus(keep), true);
  await page.keyboard.press('Escape');
  assert.equal(await focus(open), true);
  await finding(page, 'SQL002').waitFor();
  await projectInput(page).setInputFiles(stored);
  await local.getByRole('button', { name: '프로젝트 교체', exact: true }).press('Enter');
  await local.getByRole('status').filter({ hasText: /파일에서 불러옴/ }).waitFor();
  assert.equal(await focus(open), true);
}

export async function replacementNotice(page) {
  await runSql(page, sql);
  await applyDdl(page, 'USE SchemaLab; CREATE TABLE dbo.T(Id int NOT NULL, D datetime2 NOT NULL);');
  const schema = schemaPanel(page);
  await schema.getByLabel('스키마 파일 적용').setInputFiles(payload('broken.sqlschema.json', '{"objects":[', 'application/json'));
  await schema.getByRole('alert').filter({ hasText: /기존 스키마를 유지합니다/ }).waitFor();
  await schema.getByRole('button', { name: 'SchemaLab.dbo.T' }).waitFor();
  await planInput(page).setInputFiles(payload('workspace.sqlplan', schemaPlan()));
  await single(page).getByRole('heading', { name: '계획 요약', exact: true }).waitFor();
  await planInput(page).setInputFiles([]);
  assert.equal(await single(page).getByRole('heading', { name: '계획 요약', exact: true }).count(), 1);
  await planInput(page).setInputFiles(payload('invalid.sqlplan', '<invalid'));
  await single(page).getByRole('alert').filter({ hasText: /실행계획 파일을 다시 선택하세요/ }).waitFor();
  assert.equal(await single(page).getByRole('heading', { name: '계획 요약', exact: true }).count(), 0);
  await finding(page, 'SQL002').waitFor();
}
