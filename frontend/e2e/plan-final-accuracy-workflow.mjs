import assert from 'node:assert/strict';
import { download, graph, project, report, runSql, single, uploadPlan } from './support.mjs';

export async function finalPlanAccuracy(page) {
  await runSql(page, 'SELECT 1;');
  const data = await uploadPlan(page, 'final-scope-2022.sqlplan');
  const [cursor] = data.statements;
  assert.deepEqual(cursor.operators.map(item => item.nodeId), [0, 0, 1, 2]);
  assert.deepEqual(cursor.diagnostics.filter(item => item.ruleId === 'PLAN003').map(item => item.operatorKey), ['b1/s1/p1/o1']);
  assert.equal(cursor.operators[2].cardinalityHoldReason, 'plan-progress');
  assert.equal(cursor.operators[1].actualRowsRead, null);
  const pane = single(page);
  const selected = pane.getByRole('combobox', { name: 'QueryPlan 선택' });
  const diag = pane.getByRole('region', { name: '계획 진단', exact: true });
  const warnings = label => pane.getByText(label, { exact: true });
  await warnings('QueryPlan · PlanAffectingConvert').waitFor();
  assert.equal(await warnings('노드 0 · SpillToTempDb').count(), 0);
  await pane.getByRole('button', { name: '그래프 보기', exact: true }).press('Enter');
  await graph(pane).getByText('행 수 차이 검토', { exact: true }).waitFor();

  await selected.selectOption('1');
  await warnings('노드 0 · SpillToTempDb').waitFor();
  assert.equal(await warnings('QueryPlan · PlanAffectingConvert').count(), 0);
  const second = graph(pane);
  await second.getByRole('button', { name: /Table Scan.*실제 50/ }).press('Enter');
  await pane.getByRole('region', { name: '선택 연산자' }).getByText('루트의 실행 완료 근거 부족', { exact: true }).waitFor();
  assert.equal(await second.getByText('행 수 차이 검토', { exact: true }).count(), 0);
  assert.equal(await diag.getByRole('button', { name: /^PLAN002.*Spill/ }).count(), 1);
  await diag.getByRole('button', { name: /^PLAN001.*QueryPlan 1/ }).press('Enter');
  assert.equal(await selected.inputValue(), '0');
  await warnings('QueryPlan · PlanAffectingConvert').waitFor();

  const preview = report(page).getByRole('region', { name: '보고서 미리보기' });
  await report(page).getByRole('button', { name: '보고서 미리보기', exact: true }).click();
  await preview.getByRole('checkbox').check();
  const sensitive = /SYNTHETIC_PLAN13B4_|9347645[12]|final-scope-2022|<ShowPlanXML|operatorKey|planKey|statementKey/i;
  for (const [format, extension] of [['Markdown', 'md'], ['HTML', 'html']]) {
    const result = await download(page, preview.getByRole('button', { name: format + ' 다운로드' }), 'sql-tuning-report.' + extension);
    const text = result.bytes.toString();
    assert.match(text, /PLAN002/);
    assert.match(text, /PLAN005/);
    assert.doesNotMatch(text, sensitive);
  }
  const local = project(page);
  await local.getByRole('button', { name: '프로젝트 저장', exact: true }).click();
  await local.getByRole('checkbox', { name: '분석 요약 스냅샷 포함' }).check();
  await local.getByRole('checkbox', { name: /저장할 작성 정보/ }).check();
  const saved = await download(page, local.getByRole('button', { name: '프로젝트 JSON 다운로드' }), /\.sqltuning\.json$/);
  assert.doesNotMatch(saved.bytes.toString(), sensitive);
  const snapshot = JSON.parse(saved.bytes.toString());
  assert.equal(snapshot.schemaVersion, 1);
  assert.deepEqual(snapshot.content.snapshot.plan.diagnostics.rules.find(item => item.name === 'PLAN002'), { name: 'PLAN002', count: 1 });
}
