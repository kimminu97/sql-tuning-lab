import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import type { PlanOperator, PlanStatement } from '../api/executionPlanApi';
import type { PlanComparisonResult } from '../api/planComparisonApi';
import { PlanComparisonPanel } from './PlanComparisonPanel';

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
