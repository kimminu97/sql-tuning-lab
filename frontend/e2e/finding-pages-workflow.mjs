import assert from 'node:assert/strict';
import { checkSelection } from './conversion-workflow.mjs';
import { enterBenchmarkSql, predicateBenchmarkInputs } from './search-predicate-workflow.mjs';
import { analyze, download, endpoint, finding, payload, project, projectInput, report, runSql, withPage } from './support.mjs';

const analysis = page => page.getByRole('region', { name: '분석 결과', exact: true });
const buttons = page => analysis(page).locator('.findings .finding-link');
const card = locator => locator.locator('..');
const nav = (page, name) => analysis(page).getByRole('button', { name: name + ' 진단 페이지', exact: true });
const displayed = (page, text) => analysis(page).getByText(text, { exact: true }).waitFor();
const title = item => [item.ruleId, item.title, item.startLine + '행 ' + item.startColumn + '열 ↗'];
const rows = [['SQL009', 448], ['SQL010', 448], ['SQL011', 192]];

function token(sql, finding) {
  const lines = sql.split('\n');
  const range = lines.slice(finding.startLine - 1, finding.endLine);
  range[range.length - 1] = range.at(-1).slice(0, finding.endColumn - 1);
  range[0] = range[0].slice(finding.startColumn - 1);
  return range.join('\n');
}

export async function findingPagesWorkflow(stack, page) {
  const { sql } = predicateBenchmarkInputs().at(-1);
  await enterBenchmarkSql(page, sql);
  const request = page.waitForResponse(endpoint('/api/analyze'));
  await analyze(page);
  const response = await request;
  assert.equal(response.status(), 200);
  const { findings } = await response.json();
  assert.equal(findings.length, 1088);
  assert.deepEqual(rows.map(([id]) => findings.filter(item => item.ruleId === id).length), [448, 448, 192]);
  await displayed(page, '검토 항목 1088개');
  const next = nav(page, '다음');
  const rendered = [];
  for (let offset = 0; offset < findings.length; offset += 50) {
    await displayed(page, (offset + 1) + '–' + Math.min(offset + 50, 1088) + ' / 1088');
    const pageRows = await buttons(page).evaluateAll(nodes => nodes.map(node =>
      [node.querySelector('.finding-meta').textContent.slice(0, 6), node.querySelector('strong').textContent,
        node.querySelector('.location').textContent]));
    assert.equal(pageRows.length, Math.min(findings.length - offset, 50));
    rendered.push(...pageRows);
    if (offset + 50 < findings.length) await next.press('Enter');
  }
  assert.deepEqual(rendered, findings.map(title));
  assert.equal(await next.getAttribute('aria-disabled'), 'true');
  assert.equal(await next.evaluate(button => document.activeElement === button), true);
  await next.press('Space');
  await displayed(page, '1051–1088 / 1088');
  await nav(page, '첫').press('Space');
  await displayed(page, '1–50 / 1088');
  await nav(page, '마지막').press('Enter');
  await displayed(page, '1051–1088 / 1088');
  await checkSelection(page, buttons(page).last(), token(sql, findings.at(-1)));
  assert.equal(await buttons(page).last().getAttribute('aria-current'), 'true');

  await analysis(page).getByLabel('페이지당 진단').selectOption('25');
  await displayed(page, '1076–1088 / 1088');
  await analysis(page).getByLabel('정렬').selectOption('rule');
  assert.equal(await buttons(page).last().getAttribute('aria-current'), 'true');
  await analysis(page).getByLabel('진단 규칙').selectOption('SQL009');
  await displayed(page, '1–25 / 448');
  await page.locator('.monaco-editor .selected-text').first().waitFor({ state: 'hidden' });
  assert.equal(await finding(page, 'SQL009').count(), 25);
  await analysis(page).getByLabel('심각도').selectOption('warning');
  await displayed(page, '0 / 0');
  await analysis(page).getByLabel('심각도').selectOption('');
  await analysis(page).getByLabel('진단 규칙').selectOption('');
  await displayed(page, '1–25 / 1088');
  assert.equal(await finding(page, 'SQL009').count(), 25);
  const summary = card(buttons(page).first()).getByText('적용 조건과 검증 체크리스트', { exact: true });
  await summary.press('Space');
  await card(buttons(page).first()).getByText('의미 변경 위험', { exact: true }).waitFor();
  await analysis(page).getByLabel('진단 규칙').selectOption('SQL011');
  await displayed(page, '1–25 / 192');
  await analysis(page).getByLabel('페이지당 진단').selectOption('100');
  await displayed(page, '1–100 / 192');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  const preview = report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
  const table = preview.getByRole('table', { name: 'SQL 진단', exact: true });
  for (const [id, count] of rows) await table.getByRole('row', { name: new RegExp(id + '.*' + count + ' 미측정') }).waitFor();
  await preview.getByRole('checkbox').check();
  for (const [format, extension] of [['Markdown','md'], ['HTML','html']]) {
    const { bytes } = await download(page, preview.getByRole('button', { name: format + ' 다운로드' }), 'sql-tuning-report.' + extension);
    const text = bytes.toString();
    if (extension === 'md') {
      for (const [id, count] of rows) {
        const line = text.split('\n').find(value => value.startsWith('| ' + id + ' |'));
        assert.equal(line?.split('|')[3].trim(), String(count));
      }
    } else {
      const exported = await page.evaluate(html => {
        const document = new DOMParser().parseFromString(html, 'text/html');
        const table = [...document.querySelectorAll('table')].find(value => value.caption?.textContent === 'SQL 진단');
        return [...table.tBodies[0].rows].map(row => [row.cells[0].textContent, Number(row.cells[2].textContent)]);
      }, text);
      assert.deepEqual(exported, rows);
    }
    assert.doesNotMatch(text, /dbo\.SearchSample|@Lookup|StatementText/);
  }
  const local = project(page);
  await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const saved = (await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/)).bytes;
  assert.doesNotMatch(saved.toString(), /dbo\.SearchSample|@Lookup|StatementText/);
  assert.deepEqual(JSON.parse(saved.toString()).content.snapshot.sql.diagnostics, rows.map(([name, count]) => ({ name, count })));
  await withPage(stack, async restored => {
    await projectInput(restored).setInputFiles(payload('paged.sqltuning.json', saved, 'application/json'));
    await project(restored).getByText(/파일에서 불러옴/).waitFor();
    await report(restored).getByText('이전 분석 스냅샷', { exact: true }).click();
    await report(restored).getByRole('table', { name: '이전 SQL 진단 건수' })
      .getByRole('row', { name: 'SQL011 192', exact: true }).waitFor();
    assert.equal(await buttons(restored).count(), 0);
  });
}

export async function sharedFindingLocations(page) {
  const sql = 'SELECT Id FROM dbo.Sample\r\nWHERE /* 한글 🚀 */ ISNULL(Qty,0)+1>0;';
  assert.equal((await runSql(page, sql)).status(), 200);
  await checkSelection(page, finding(page, 'SQL009'), 'ISNULL(Qty,0)');
  await checkSelection(page, finding(page, 'SQL010'), 'ISNULL(Qty,0)+1');
  assert.equal(await finding(page, 'SQL009').getAttribute('aria-current'), null);
  assert.equal(await finding(page, 'SQL010').getAttribute('aria-current'), 'true');
  await page.getByRole('textbox', { name: 'T-SQL 입력' }).focus();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');
  await page.waitForFunction(async source => (await navigator.clipboard.readText()).replaceAll('\r\n','\n') === source, sql.replaceAll('\r\n','\n'));
  await runSql(page, 'SELECT Id FROM dbo.Sample WHERE Qty+2>0;');
  await finding(page, 'SQL010').waitFor();
  assert.equal(await finding(page, 'SQL009').count(), 0);
  assert.equal(await finding(page, 'SQL010').getAttribute('aria-current'), null);
  assert.equal(await page.locator('.monaco-editor .selected-text').count(), 0);
}
