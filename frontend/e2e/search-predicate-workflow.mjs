import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { analyze, download, endpoint, enterSql, finding, fixture, holdResponse, payload, planInput, project, projectInput,
  report, runSql, withPage } from './support.mjs';
import { checkSelection, xmlAttribute } from './conversion-workflow.mjs';

const rules = ['SQL009', 'SQL010', 'SQL011'];
const privateData = /E2E_PRIVATE_|913579|StatementText|<ShowPlanXML|patternKind|statementKey/;
const preview = page => report(page).getByRole('region', { name: '보고서 미리보기', exact: true });
const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const rounded = ms => Number(ms.toFixed(1));
const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

export async function searchPredicateWorkflow(stack, page, t) {
  const { mixed } = JSON.parse(await readFile(new URL(
    '../../backend/SqlTuningLab.Tests/Fixtures/Golden/search-predicates.json', import.meta.url), 'utf8'));
  const response = await runSql(page, mixed.sql);
  assert.equal(response.status(), 200);
  const body = await response.text();
  assert.equal(/E2E_PRIVATE_|913579/.test(body), false, 'API exposed raw SQL or values');
  const result = JSON.parse(body);
  assert.deepEqual(result.findings.map(item => item.ruleId).sort(), mixed.expected.map(item => item.rule).sort());
  assert.deepEqual(result.findings.filter(item => item.ruleId === 'SQL011').map(item => item.patternKind),
    ['nullOptionalPredicate', 'sentinelOptionalPredicate']);

  const seen = new Map();
  const navigation = [];
  for (const { rule, token } of mixed.expected.filter(item => rules.includes(item.rule))) {
    const index = seen.get(rule) ?? 0;
    seen.set(rule, index + 1);
    navigation.push(await checkSelection(page, finding(page, rule).nth(index), token));
  }
  t.diagnostic('search rules selection ms=' + rounded(median(navigation)));
  const cards = page.locator('.finding');
  for (const rule of rules) {
    const card = cards.filter({ has: finding(page, rule) }).first();
    await card.getByText('적용 조건과 검증 체크리스트', { exact: true }).click();
    await card.getByText(/구문 패턴 인식 신뢰도.*실행 성능 미측정/).waitFor();
    await card.getByText('의미 변경 위험', { exact: true }).waitFor();
    assert.equal(await card.getByRole('button', { name: '후보 SQL 복사' }).count(), 0);
  }
  const optional = cards.filter({ has: finding(page, 'SQL011') }).first();
  await optional.getByText(/SQL Server 2025 OPPO.*호환성 수준 170/).waitFor();
  await optional.getByText(/로컬 변수.*OPPO 검토 시 제외/).waitFor();
  await cards.filter({ has: finding(page, 'SQL005') }).getByRole('button', { name: '후보 SQL 복사' }).waitFor();

  await page.getByRole('textbox', { name: 'T-SQL 입력' }).focus();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');
  await page.waitForFunction(async sql => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n') === sql, mixed.sql);

  // Use one line for exact-text matching regardless of the editor's newline convention.
  const statement = mixed.sql.replaceAll('\n', ' ');
  await runSql(page, statement);
  const sourcePlan = await readFile(fixture('comparison-before.sqlplan'), 'utf8');
  const plan = sourcePlan.replace('StatementText="SELECT Id FROM dbo.Sample"', 'StatementText="' + xmlAttribute(statement) + '"');
  assert.notEqual(plan, sourcePlan);
  const link = page.waitForResponse(endpoint('/api/sql-plan-links'));
  await planInput(page).setInputFiles(payload('search-predicate.sqlplan', plan));
  const linkResponse = await link;
  assert.equal(linkResponse.status(), 200);
  assert.ok((await linkResponse.json()).some(match => match.status === 'automatic'));
  await optional.getByText(/자동 확인된 일치/).waitFor();
  await optional.getByRole('button', { name: '관련 실행계획 열기' }).click();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'plan-heading');

  const reportStart = performance.now();
  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  const links = preview(page).getByRole('table', { name: '검색 조건 진단의 실행계획 문장 연결', exact: true });
  await links.getByRole('row', { name: 'SQL011 2 0 0', exact: true }).waitFor();
  t.diagnostic('search rules report preview ms=' + rounded(performance.now() - reportStart));
  await preview(page).getByRole('checkbox').check();
  for (const [format, extension] of [['Markdown', 'md'], ['HTML', 'html']]) {
    const file = await download(page, preview(page).getByRole('button', { name: format + ' 다운로드' }), 'sql-tuning-report.' + extension);
    const text = file.bytes.toString('utf8').replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
    for (const item of [...rules, '도구 실측', '미측정', '실행계획 문장 연결', 'OPPO', '사용자가 입력한 실측 성능'])
      assert.ok(text.includes(item), item);
    assert.equal(privateData.test(text), false, 'download exposed raw source or identifiers');
  }

  const local = project(page);
  await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const saved = (await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/)).bytes;
  assert.equal(privateData.test(saved.toString()), false);
  const snapshot = JSON.parse(saved.toString());
  assert.equal(snapshot.schemaVersion, 1);
  assert.deepEqual(snapshot.content.snapshot.sql.diagnostics,
    [['SQL002', 1], ['SQL005', 1], ['SQL009', 2], ['SQL010', 1], ['SQL011', 2]].map(([name, count]) => ({ name, count })));
  await withPage(stack, async restored => {
    await projectInput(restored).setInputFiles(payload('search.sqltuning.json', saved, 'application/json'));
    await project(restored).getByText(/파일에서 불러옴/).waitFor();
    await report(restored).getByText('이전 분석 스냅샷', { exact: true }).click();
    const old = report(restored).getByRole('table', { name: '이전 SQL 진단 건수', exact: true });
    await old.getByRole('row', { name: 'SQL011 2', exact: true }).waitFor();
    assert.equal(await finding(restored, 'SQL011').count(), 0);
    await runSql(restored, 'SELECT Id FROM dbo.Sample WHERE Qty+1 > 3;');
    await finding(restored, 'SQL010').waitFor();
    assert.equal(await finding(restored, 'SQL011').count(), 0);
    await old.getByRole('row', { name: 'SQL011 2', exact: true }).waitFor();
  });
}

function joinedQuery(joins, optional, source) {
  const join = (index) => index === 1
    ? 'JOIN (dbo.Child j1 JOIN dbo.Leaf d ON ISNULL(j1.Code,0)+1=d.Code) ON a.Id=j1.Id'
    : 'JOIN dbo.Child j' + index + ' ON ISNULL(a.Code,0)+' + index + '=j' + index + '.Code';
  return [
    'SELECT a.Id FROM ' + source + ' a',
    ...Array.from({ length: joins }, (_, index) => join(index + 1)),
    'WHERE ' + Array.from({ length: optional }, (_, index) => '(@Lookup IS NULL OR a.Key' + (index + 1) + '=@Lookup)').join(' AND '),
  ].join('\n');
}

export function predicateBenchmarkInputs() {
  const small = 'SELECT Id FROM dbo.Sample WHERE ISNULL(Qty,0)+1>0 AND (@Lookup IS NULL OR Id=@Lookup);';
  const medium = joinedQuery(16, 8, 'dbo.Sample') + ';';
  const blocks = Array.from({ length: 32 }, (_, index) =>
    'WITH PreparedKeys AS (SELECT Id, Code FROM dbo.Sample)\n' + joinedQuery(14, 6, 'PreparedKeys') + ';\n' +
    '-- 합성 검색 범위 ' + (index + 1) + '\n').join('');
  const procedure = 'CREATE PROCEDURE dbo.SearchSample @Lookup int AS BEGIN\n' + blocks + 'END\nGO\nSELECT 1;\n';
  const padding = 196000 - procedure.length - 4;
  const large = procedure + '/*' + ('a'.repeat(199) + '\n').repeat(Math.floor(padding / 200)) + 'a'.repeat(padding % 200) + '*/';
  return [
    { name: 'small', sql: small, counts: [1, 1, 1] },
    { name: 'medium', sql: medium, counts: [16, 16, 8] },
    { name: 'large', sql: large, counts: [448, 448, 192] },
  ];
}

export async function enterBenchmarkSql(page, sql) {
  const input = sql.replace(/\n/g, '\r\n');
  if (input.length < 10_000) return enterSql(page, input);
  await page.evaluate(text => navigator.clipboard.writeText(text), input);
  await page.getByRole('textbox', { name: 'T-SQL 입력' }).focus();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+v');
}

export async function searchPredicateScale(page, t) {
  const observations = [];
  for (const { name, sql, counts } of predicateBenchmarkInputs()) {
    await enterBenchmarkSql(page, sql);
    t.diagnostic('search predicates entered ' + name);
    const timings = [];
    for (let run = 0; run < 4; run++) {
      const requested = page.waitForResponse(endpoint('/api/analyze'));
      const start = performance.now();
      await analyze(page);
      const result = await (await requested).json();
      assert.equal(result.parseSucceeded, true);
      assert.deepEqual(rules.map(rule => result.findings.filter(item => item.ruleId === rule).length), counts);
      await page.getByText('검토 항목 ' + result.findings.length + '개', { exact: true }).waitFor();
      await page.evaluate(frames);
      if (run) timings.push(performance.now() - start);
    }
    observations.push({ name, chars: sql.length, findings: counts.reduce((sum, count) => sum + count, 0), ms: rounded(median(timings)) });
    t.diagnostic('search predicates rendered ' + name);
  }
  const selection = await checkSelection(page, finding(page, 'SQL010').first(), 'ISNULL(j1.Code,0)+1');
  t.diagnostic('search rules scale ' + JSON.stringify({ observations, selectionMs: rounded(selection) }));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const held = await holdResponse(page, '/api/analyze');
  try {
    await analyze(page);
    assert.equal(await held.ready, 200);
    await runSql(page, 'SELECT 7;');
    await held.finish();
    for (const rule of rules) assert.equal(await finding(page, rule).count(), 0);
  } finally { held.release(); }
}
