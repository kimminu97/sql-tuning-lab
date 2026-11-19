import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import type { PlanOperator, PlanStatement } from '../api/executionPlanApi';
import type { PlanComparisonResult } from '../api/planComparisonApi';
import { PlanComparisonPanel } from './PlanComparisonPanel';
import type { ComparisonReport } from '../report/reportSources';

function statement(id: number, physicalOp: string, count: string, multi = false): PlanStatement {
  const statementKey = `b1/s${id}`;
  const queryPlans = (multi ? [1, 2] : [1]).map(planIndex => {
    const planKey = `${statementKey}/p${planIndex}`;
    return { planKey, planIndex, queryVariantId: null, operationType: null, rootOperatorKeys: [planKey + '/o1'],
      operatorKeys: [planKey + '/o1'], timeStats: { cpuTimeMs: String(id + planIndex), elapsedTimeMs: '10' } };
  });
  const operators: PlanOperator[] = queryPlans.map(plan => ({
    nodeId: 0, statementId: id, statementKey, operatorKey: plan.operatorKeys[0], planKey: plan.planKey,
    physicalOp, logicalOp: physicalOp, category: physicalOp,
    estimateRows: 10, estimatedTotalSubtreeCost: 0.25, counterCount: 1,
    actualRows: count, actualRowsRead: count, actualExecutions: '1', actualEndOfScans: '1',
    actualRowsPerExecution: Number(count), actualToEstimatedRatio: 0.5, reviewCardinality: false,
    workerCounters: [{ thread: 0, brickId: null, actualRows: count, actualExecutions: '1',
      actualRowsRead: count, actualEndOfScans: '1' }],
    parentOperatorKey: null, childOperatorKeys: [],
  }));
  return { id, batch: 1, statementKey, statementType: 'SELECT', xmlStatementId: id, elementType: 'StmtSimple',
    hasStatementText: true, estimatedCost: id, operators, queryPlans, warnings: [], missingIndexes: [] };
}

const info = { version: null, build: null, runtimeStatus: 'present' as const };
const pair: PlanComparisonResult = {
  beforePlanSummary: { planInformation: info, limitations: [], statements: [statement(1, 'Table Scan', '0', true), statement(2, 'Sort', '4')] },
  afterPlanSummary: { planInformation: info, limitations: [], statements: [statement(1, 'Index Seek', '9'), statement(2, 'Table Scan', '5')] },
  statementMatches: [
    { beforeStatementKey: 'b1/s1', afterStatementKey: 'b1/s2', status: 'automatic', reason: 'exact-text' },
    { beforeStatementKey: 'b1/s2', afterStatementKey: null, status: 'uncertain', reason: 'duplicate-text' },
  ],
  comparisonLimitations: [],
};

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function pick(side: '전' | '후', name = side + '.sqlplan') {
  const bytes = new Uint8Array([60]).buffer;
  const file = new File([bytes], name);
  Object.defineProperty(file, 'arrayBuffer', { value: () => Promise.resolve(bytes) });
  fireEvent.change(screen.getByLabelText(new RegExp(`튜닝 ${side} \\.sqlplan`)), { target: { files: [file] } });
}

function mockRequests(matches: () => Response | Promise<Response>, validate = () => Response.json(pair.beforePlanSummary)) {
  const fetch = vi.fn((url: string, _options: RequestInit) =>
    Promise.resolve(url === '/api/execution-plan/compare' ? matches() : validate()));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
const overview = () => screen.queryByRole('table', { name: '문장 비교 요약' });

test('starts comparison only with both files, picks the exact counterpart and resets on statement changes', async () => {
  const fetch = mockRequests(() => Response.json(pair));
  const user = userEvent.setup();
  render(<PlanComparisonPanel />);
  pick('전');
  await screen.findByText(/전.sqlplan · 유효한/);
  expect(overview()).toBeNull();
  expect(fetch.mock.calls.some(([url]) => url.endsWith('/compare'))).toBe(false);
  pick('후');
  await screen.findByText(/텍스트 자동 일치/);
  const request = fetch.mock.calls.find(([url]) => url.endsWith('/compare'))![1];
  expect(request).toMatchObject({ mode: 'same-origin', redirect: 'error' });
  expect(Array.from((request.body as FormData).keys())).toEqual(['before', 'after']);
  expect(within(overview()!).getByRole('row', { name: /StatementId 1 2/ })).toBeTruthy();
  const structural = within(screen.getByRole('table', { name: '연산자 유형별 변화' }));
  expect(structural.getByRole('row', { name: 'Table Scan 2 1 -1' })).toBeTruthy();

  await user.selectOptions(screen.getByRole('combobox', { name: '튜닝 전 문장 선택' }), 'b1/s2');
  expect(screen.getByText(/같은 문장 텍스트가 여러 개/)).toBeTruthy();
  expect(overview()).toBeNull();
  await user.selectOptions(screen.getByRole('combobox', { name: '튜닝 후 문장 선택' }), 'b1/s1');
  expect(screen.getByText('사용자 지정 문장 비교')).toBeTruthy();
  expect(overview()).toBeTruthy();
});

test('opens per-side graphs with overlapping identifiers and requires two explicit operator choices', async () => {
  mockRequests(() => Response.json(pair));
  const user = userEvent.setup();
  render(<PlanComparisonPanel />);
  pick('전');
  pick('후');
  const before = within(await screen.findByRole('region', { name: '튜닝 전 계획 탐색' }));
  const after = within(screen.getByRole('region', { name: '튜닝 후 계획 탐색' }));
  const open = before.getByRole('button', { name: '튜닝 전 그래프 열기' });
  open.focus();
  await user.keyboard('{Enter}');
  await user.click(after.getByRole('button', { name: '튜닝 후 그래프 열기' }));
  const graph = (side: typeof after) => within(side.getByRole('group', { name: '연산자 그래프' }));
  expect(screen.queryByRole('table', { name: '선택 연산자 속성' })).toBeNull();
  graph(before).getByRole('button', { name: /Table Scan.*실제 0/ }).focus();
  await user.keyboard(' ');
  expect(screen.queryByRole('table', { name: '선택 연산자 속성' })).toBeNull();
  await user.click(graph(after).getByRole('button', { name: /Table Scan.*실제 5/ }));
  expect(within(screen.getByRole('table', { name: '선택 연산자 속성' }))
    .getByRole('row', { name: '실제 행 합계 0 5 +5' })).toBeTruthy();
  expect(within(screen.getByRole('table', { name: /실행 시간 기록/ }))
    .getByRole('row', { name: /QueryTimeStats CPU 2 3.*비교 보류/ })).toBeTruthy();
  await user.selectOptions(before.getByRole('combobox', { name: /QueryPlan 선택/ }), 'b1/s1/p2');
  expect(screen.queryByRole('table', { name: '선택 연산자 속성' })).toBeNull();
});

test('reports the invalid file and skips comparison', async () => {
  const validation = vi.fn().mockImplementationOnce(() => Response.json(pair.beforePlanSummary))
    .mockImplementationOnce(() => Response.json({ message: '잘못된 XML' }, { status: 400 }));
  const fetch = mockRequests(() => Response.json(pair), validation);
  render(<PlanComparisonPanel />);
  pick('전');
  await screen.findByText(/전.sqlplan · 유효한/);
  pick('후');
  expect((await screen.findByRole('alert')).textContent).toBe('튜닝 후 · 잘못된 XML');
  expect(overview()).toBeNull();
  expect(fetch.mock.calls.some(([url]) => url.endsWith('/compare'))).toBe(false);
});

test('ignores the previous pair response after replacing one file', async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  const match = vi.fn().mockReturnValueOnce(pending).mockImplementationOnce(() => Response.json({ ...pair,
    statementMatches: [{ beforeStatementKey: 'b1/s1', afterStatementKey: null, status: 'unlinked', reason: 'different-text' }],
  }));
  const fetch = mockRequests(match);
  render(<PlanComparisonPanel />);
  pick('전');
  pick('후');
  await waitFor(() => expect(match).toHaveBeenCalledTimes(1));
  const old = fetch.mock.calls.find(([url]) => url.endsWith('/compare'))![1].signal;
  pick('후', 'replacement.sqlplan');
  await screen.findByText(/정확히 일치|유일하게 일치하는 문장 텍스트를 찾지 못했습니다/);
  expect(old?.aborted).toBe(true);
  await act(async () => { finish(Response.json(pair)); });
  expect(overview()).toBeNull();
  expect(screen.queryByText(/텍스트 자동 일치/)).toBeNull();
});

const evidence = { object: 1, index: null, output: 2, predicate: 3, seek: null, join: null, incomplete: false };
const withEvidence = (s: PlanStatement) => ({
  ...s, operators: s.operators.map((op, index) => ({ ...op, nodeId: index + 17, comparisonEvidence: evidence })),
});
const candidatePair = { ...pair,
  beforePlanSummary: { ...pair.beforePlanSummary, statements: pair.beforePlanSummary.statements.map(withEvidence) },
  afterPlanSummary: { ...pair.afterPlanSummary, statements: pair.afterPlanSummary.statements.map(s => ({
    ...withEvidence(s), operators: withEvidence(s).operators.map(op => ({ ...op, nodeId: 61 })),
  })) },
};

test('can preview and highlight a structural candidate, then explicitly confirm and remove it', async () => {
  const user = userEvent.setup();
  mockRequests(() => Response.json(candidatePair));
  render(<PlanComparisonPanel />);
  pick('전');
  pick('후');
  const matching = within(await screen.findByRole('region', { name: '연산자 대응' }));
  const before = within(screen.getByRole('region', { name: '튜닝 전 계획 탐색' }));
  const after = within(screen.getByRole('region', { name: '튜닝 후 계획 탐색' }));
  await user.click(before.getByRole('button', { name: '튜닝 전 그래프 열기' }));
  await user.click(after.getByRole('button', { name: '튜닝 후 그래프 열기' }));
  expect(matching.getByText('구조적 대응 후보', { exact: true, selector: 'strong' })).toBeTruthy();
  expect(matching.queryByRole('list', { name: '사용자 확인 대응' })).toBeNull();

  matching.getByRole('button', { name: '후보 노드 선택' }).focus();
  await user.keyboard('{Enter}');
  expect(before.getByRole('button', { name: /Table Scan.*NodeId 17/ }).getAttribute('aria-pressed')).toBe('true');
  expect(after.getByRole('button', { name: /Table Scan.*NodeId 61/ }).getAttribute('aria-pressed')).toBe('true');
  const structure = within(screen.getByRole('table', { name: '선택 연산자 구조 변화' }));
  expect(structure.getByRole('row', { name: '접근 개체 기록 있음 기록 있음 일치' })).toBeTruthy();
  expect(screen.getByRole('table', { name: '선택 연산자 속성' })).toBeTruthy();
  expect(matching.queryByRole('list', { name: '사용자 확인 대응' })).toBeNull();

  await user.click(matching.getByRole('button', { name: '선택한 두 노드 대응 확인' }));
  expect(matching.getByRole('list', { name: '사용자 확인 대응' })).toBeTruthy();
  await user.click(matching.getByRole('button', { name: '대응 해제' }));
  expect(matching.queryByRole('list', { name: '사용자 확인 대응' })).toBeNull();
  expect(matching.getByRole('button', { name: '후보 노드 선택' })).toBeTruthy();
});

test('does not carry confirmation across query, statement, or file changes', async () => {
  const user = userEvent.setup();
  const comparisons = vi.fn(() => Response.json(candidatePair));
  mockRequests(comparisons);
  render(<PlanComparisonPanel />);
  pick('전');
  pick('후');
  await screen.findByRole('region', { name: '연산자 대응' });
  async function confirm() {
    await user.click(screen.getByRole('button', { name: '후보 노드 선택' }));
    await user.click(screen.getByRole('button', { name: '선택한 두 노드 대응 확인' }));
    expect(screen.getByRole('list', { name: '사용자 확인 대응' })).toBeTruthy();
  }
  const confirmed = () => screen.queryByRole('list', { name: '사용자 확인 대응' });
  await confirm();
  await user.selectOptions(screen.getByRole('combobox', { name: '튜닝 전 QueryPlan 선택' }), 'b1/s1/p2');
  expect(confirmed()).toBeNull();
  await confirm();
  await user.selectOptions(screen.getByRole('combobox', { name: '튜닝 전 문장 선택' }), 'b1/s2');
  expect(confirmed()).toBeNull();
  await user.selectOptions(screen.getByRole('combobox', { name: '튜닝 전 문장 선택' }), 'b1/s1');
  await confirm();
  pick('후', 'new-after.sqlplan');
  await waitFor(() => expect(comparisons).toHaveBeenCalledTimes(2));
  await screen.findByRole('region', { name: '연산자 대응' });
  expect(confirmed()).toBeNull();
  expect(screen.queryByRole('table', { name: '선택 연산자 구조 변화' })).toBeNull();
});

test('publishes the current report scope and confirmation, removing old rows before a delayed comparison', async () => {
  const user = userEvent.setup();
  const publish = vi.fn<(report: ComparisonReport | null) => void>();
  let finish!: (response: Response) => void;
  const delayed = new Promise<Response>(resolve => { finish = resolve; });
  const comparisons = vi.fn().mockImplementationOnce(() => Response.json(candidatePair)).mockReturnValueOnce(delayed)
    .mockImplementationOnce(() => Response.json(pair));
  const fetch = mockRequests(comparisons);
  render(<PlanComparisonPanel onReport={publish} />);
  pick('전');
  pick('후');
  await screen.findByRole('region', { name: '연산자 대응' });
  const oldScope = publish.mock.lastCall?.[0]?.scope;
  expect(JSON.stringify(publish.mock.lastCall)).toContain('텍스트 자동 일치');
  await user.click(screen.getByRole('button', { name: '후보 노드 선택' }));
  await user.click(screen.getByRole('button', { name: '선택한 두 노드 대응 확인' }));
  expect(publish.mock.lastCall?.[0]?.scope).toBe(oldScope);
  expect(JSON.stringify(publish.mock.lastCall)).toContain('사용자 확인 대응 1건');
  await user.selectOptions(screen.getByRole('combobox', { name: '튜닝 전 문장 선택' }), 'b1/s2');
  expect(publish.mock.lastCall?.[0]?.scope).not.toBe(oldScope);
  expect(JSON.stringify(publish.mock.lastCall)).toContain('문장 대응 보류');
  expect(JSON.stringify(publish.mock.lastCall)).not.toContain('사용자 확인 대응 1건');
  pick('후', 'pending.sqlplan');
  expect(publish.mock.lastCall?.[0]).toBeNull();
  await waitFor(() => expect(comparisons).toHaveBeenCalledTimes(2));
  const pending = fetch.mock.calls.filter(([url]) => url.endsWith('/compare'))[1][1].signal;
  pick('후', 'current.sqlplan');
  await waitFor(() => expect(comparisons).toHaveBeenCalledTimes(3));
  await screen.findByRole('region', { name: '연산자 대응' });
  const final = publish.mock.lastCall?.[0];
  expect(pending?.aborted).toBe(true);
  await act(async () => { finish(Response.json(candidatePair)); });
  expect(publish.mock.lastCall?.[0]).toBe(final);
  expect(JSON.stringify(final)).toContain('사용자 확인 대응 0건');
});
