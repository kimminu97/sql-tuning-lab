import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { maxPlanBytes, type PlanResult } from '../api/executionPlanApi';
import { ExecutionPlanPanel } from './ExecutionPlanPanel';

const plan: PlanResult = {
  planInformation: { version: '1.571', build: null, runtimeStatus: 'present' },
  statements: [{
    id: 1, batch: 1, xmlStatementId: 8, elementType: 'StmtSimple', statementType: 'SELECT',
    hasStatementText: true, estimatedCost: null, warnings: [{ nodeId: 0, kind: 'SpillToTempDb' }],
    missingIndexes: [{ database: null, schema: null, table: '<sample-table>', estimatedImpact: null,
      equality: [], inequality: [], include: [] }],
    operators: [{ statementId: 1, nodeId: 0, physicalOp: 'Index Seek', logicalOp: 'Index Seek',
      category: 'Index Seek', estimateRows: 100, estimatedTotalSubtreeCost: null, counterCount: 1,
      actualRows: '0', actualExecutions: '1', actualRowsRead: null, actualRowsPerExecution: 0,
      actualToEstimatedRatio: 0, reviewCardinality: true }],
  }], limitations: [],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function choose(file: File) {
  fireEvent.change(screen.getByLabelText(/SQL Server 실행계획/), { target: { files: [file] } });
}

function fileWithBytes(name: string, bytes: ArrayBuffer) {
  const file = new File([bytes], name);
  Object.defineProperty(file, 'arrayBuffer', { value: () => Promise.resolve(bytes) });
  return file;
}

test('posts the original bytes to the local plan API and displays zero, missing fields and escaped metadata', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json(plan));
  vi.stubGlobal('fetch', fetch);
  const { container } = render(<ExecutionPlanPanel />);
  const bytes = new Uint8Array([255, 254, 60, 0]).buffer;
  choose(fileWithBytes('sample.SQLPLAN', bytes));
  expect(await screen.findByText(/sample.SQLPLAN 분석이 완료/)).toBeTruthy();
  expect(fetch).toHaveBeenCalledWith('/api/execution-plan/analyze', expect.objectContaining({
    method: 'POST', mode: 'same-origin', redirect: 'error',
    headers: { 'Content-Type': 'application/xml' }, body: bytes,
  }));
  const row = screen.getByRole('row', { name: /Index Seek/ });
  expect(within(row).getAllByRole('cell')[3].textContent).toBe('0');
  expect(within(row).getAllByRole('cell')[5].textContent).toBe('미기록');
  fireEvent.click(within(row).getByText('행 수 차이 검토'));
  expect(within(row).getByText('0배')).toBeTruthy();
  expect(screen.getByText(/SpillToTempDb/)).toBeTruthy();
  expect(screen.getByText('<sample-table>')).toBeTruthy();
  expect(container.querySelector('sample-table')).toBeNull();
});

test.each([
  ['notes.txt', 1, '.sqlplan 파일을 선택하세요.'],
  ['empty.sqlplan', 0, '빈 파일입니다.'],
  ['large.sqlplan', maxPlanBytes + 1, '최대 10 MiB'],
] as const)('rejects %s before reading or posting', async (name, size, message) => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  render(<ExecutionPlanPanel />);
  const file = new File([], name);
  Object.defineProperty(file, 'size', { value: size });
  choose(file);
  expect((await screen.findByRole('alert')).textContent).toContain(message);
  expect(fetch).not.toHaveBeenCalled();
});

test('reports a local read failure', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  render(<ExecutionPlanPanel />);
  const file = new File(['x'], 'gone.sqlplan');
  Object.defineProperty(file, 'arrayBuffer', { value: () => Promise.reject(new Error('private path')) });
  choose(file);
  expect((await screen.findByRole('alert')).textContent).toContain('파일을 읽을 수 없습니다.');
  expect(screen.queryByText(/private path/)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test('a response arriving after a replacement upload cannot overwrite the new error', async () => {
  let finish!: (response: Response) => void;
  const fetch = vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(Response.json({ message: 'XML 문법을 확인하세요.' }, { status: 400 }));
  vi.stubGlobal('fetch', fetch);
  render(<ExecutionPlanPanel />);
  const bytes = new Uint8Array([60]).buffer;
  choose(fileWithBytes('first.sqlplan', bytes));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  choose(fileWithBytes('second.sqlplan', bytes));
  expect((await screen.findByRole('alert')).textContent).toContain('second.sqlplan · XML 문법');
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => { finish(Response.json(plan)); });
  expect(screen.queryByText('계획 요약')).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('second.sqlplan');
});

const treeResult: PlanResult = {
  ...plan,
  statements: [
    {
      ...plan.statements[0],
      queryPlans: [
        { planKey: 'p1', planIndex: 1, operationType: 'PopulateQuery', queryVariantId: null,
          rootOperatorKeys: ['hash'], operatorKeys: ['hash', 'sort', 'scan'] },
        { planKey: 'p2', planIndex: 2, operationType: 'FetchQuery', queryVariantId: null,
          rootOperatorKeys: ['lookup'], operatorKeys: ['lookup'] },
      ],
      operators: [
        { ...plan.statements[0].operators[0], operatorKey: 'hash', planKey: 'p1', category: 'Hash Match',
          childOperatorKeys: ['sort'], depth: 0, warningKinds: ['SpillToTempDb'] },
        { ...plan.statements[0].operators[0], operatorKey: 'sort', planKey: 'p1', category: 'Sort', nodeId: 3,
          parentOperatorKey: 'hash', childOperatorKeys: ['scan'], depth: 1 },
        { ...plan.statements[0].operators[0], operatorKey: 'scan', planKey: 'p1', category: 'Index Scan', nodeId: 8,
          parentOperatorKey: 'sort', depth: 2, actualRows: null, actualToEstimatedRatio: null, reviewCardinality: false,
          comparisonLimitation: '실제 행 또는 실행 횟수 미기록' },
        { ...plan.statements[0].operators[0], operatorKey: 'lookup', planKey: 'p2', category: 'Key Lookup', depth: 0 },
      ],
    },
    { ...plan.statements[0], id: 2, batch: 2, operators: [] },
  ],
};

async function openTreePlan(result = treeResult) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(result)));
  render(<ExecutionPlanPanel />);
  choose(fileWithBytes('tree.sqlplan', new Uint8Array([60]).buffer));
  await screen.findByText(/tree.sqlplan 분석이 완료/);
}

test('switches back to the paged list after selecting and collapsing a nested node with the keyboard', async () => {
  const user = userEvent.setup();
  await openTreePlan();
  expect(screen.getByRole('table')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '계층 보기' }));
  const tree = within(screen.getByRole('list', { name: '연산자 계층' }));
  const rootToggle = tree.getByRole('button', { name: /Hash Match.*펼치기/ });
  rootToggle.focus();
  await user.keyboard('{Enter}');
  expect(rootToggle.getAttribute('aria-expanded')).toBe('true');
  const sortToggle = tree.getByRole('button', { name: /Sort.*펼치기/ });
  sortToggle.focus();
  await user.keyboard(' ');
  const scan = tree.getByRole('button', { name: /Index Scan.*NodeId 8.*깊이 2.*실제 미기록/ });
  scan.focus();
  await user.keyboard('{Enter}');
  expect(scan.getAttribute('aria-pressed')).toBe('true');
  const detail = within(screen.getByRole('region', { name: '선택 연산자' }));
  expect(detail.getByRole('heading', { name: /NodeId 8/ })).toBeTruthy();
  expect(detail.getByText(/부모 NodeId 3/)).toBeTruthy();
  expect(detail.getByText('실제 행 또는 실행 횟수 미기록')).toBeTruthy();
  rootToggle.focus();
  await user.keyboard('{Enter}');
  expect(tree.queryByText(/Index Scan/)).toBeNull();
  expect(detail.getByText('SpillToTempDb')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '목록 보기' }));
  expect(screen.getByRole('row', { name: /Index Scan/ })).toBeTruthy();
});

test('resets tree selection across QueryPlans with the same NodeId and on statement changes', async () => {
  const user = userEvent.setup();
  await openTreePlan();
  await user.click(screen.getByRole('button', { name: '계층 보기' }));
  const detail = () => within(screen.getByRole('region', { name: '선택 연산자' }));
  expect(detail().getByRole('heading', { name: /Hash Match.*NodeId 0/ })).toBeTruthy();
  await user.selectOptions(screen.getByRole('combobox', { name: /QueryPlan 선택/ }), '1');
  expect(detail().getByRole('heading', { name: /Key Lookup.*NodeId 0/ })).toBeTruthy();
  await user.selectOptions(screen.getByRole('combobox', { name: /문장 선택/ }), '1');
  expect(screen.queryByRole('region', { name: '선택 연산자' })).toBeNull();
  expect(screen.getByText('선택한 범위에 표시할 연산자가 없습니다.')).toBeTruthy();
});

const graphNodes = () => within(screen.getByRole('group', { name: '연산자 그래프' }));
const selectedDetail = () => within(screen.getByRole('region', { name: '선택 연산자' }));

test('enters graph mode by keyboard, navigates nodes and selects the shared detail', async () => {
  const user = userEvent.setup();
  await openTreePlan();
  await user.click(screen.getByRole('button', { name: '계층 보기' }));
  expect(screen.getByRole('list', { name: '연산자 계층' })).toBeTruthy();
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '그래프 보기' }));
  await user.keyboard('{Enter}');
  const root = graphNodes().getByRole('button', { name: /NodeId 0.*실제 0.*경고 1개.*행 수 차이 검토/ });
  const leaf = graphNodes().getByRole('button', { name: /NodeId 8.*실제 미기록/ });
  expect(root.getAttribute('aria-pressed')).toBe('true');
  expect(leaf.tabIndex).toBe(-1);
  screen.getByRole('button', { name: '선택 노드 확대' }).focus();
  await user.tab();
  expect(document.activeElement).toBe(root);
  await user.keyboard('{ArrowRight}{ArrowRight} ');
  expect(document.activeElement).toBe(leaf);
  expect(leaf.getAttribute('aria-pressed')).toBe('true');
  expect(selectedDetail().getByRole('heading', { name: 'Index Scan · NodeId 8' })).toBeTruthy();
  expect(selectedDetail().getByText('실제 행 또는 실행 횟수 미기록')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '목록 보기' }));
  expect(screen.getByRole('table')).toBeTruthy();
});

test('zooms both ways and restores the full graph with Fit View', async () => {
  const user = userEvent.setup();
  await openTreePlan();
  await user.click(screen.getByRole('button', { name: '그래프 보기' }));
  const scale = () => screen.getByLabelText('그래프 배율').textContent;
  const fit = scale();
  await user.click(screen.getByRole('button', { name: '확대' }));
  expect(scale()).toBe('150%');
  await user.click(screen.getByRole('button', { name: '축소' }));
  expect(scale()).toBe(fit);
  await user.click(screen.getByRole('button', { name: '축소' }));
  expect(scale()).not.toBe(fit);
  await user.click(screen.getByRole('button', { name: '화면 맞춤' }));
  expect(scale()).toBe(fit);
});

test('clicks a graph node and resets selected details when the plan or statement changes', async () => {
  const user = userEvent.setup();
  const otherPlan = { ...treeResult.statements[0].queryPlans![1], planKey: 'p3',
    rootOperatorKeys: ['filter'], operatorKeys: ['filter'] };
  const otherNode = { ...treeResult.statements[0].operators[3], operatorKey: 'filter', planKey: 'p3', category: 'Filter' };
  await openTreePlan({ ...treeResult, statements: [treeResult.statements[0],
    { ...treeResult.statements[1], queryPlans: [otherPlan], operators: [otherNode] }] });
  await user.click(screen.getByRole('button', { name: '그래프 보기' }));
  await user.click(graphNodes().getByRole('button', { name: /NodeId 3/ }));
  expect(selectedDetail().getByRole('heading', { name: /Sort.*NodeId 3/ })).toBeTruthy();
  await user.selectOptions(screen.getByLabelText('QueryPlan 선택'), '1');
  expect(graphNodes().getAllByRole('button')).toHaveLength(1);
  expect(selectedDetail().getByRole('heading', { name: 'Key Lookup · NodeId 0' })).toBeTruthy();
  await user.selectOptions(screen.getByLabelText('문장 선택'), '1');
  expect(selectedDetail().getByRole('heading', { name: 'Filter · NodeId 0' })).toBeTruthy();
});

test('keeps a long physical operation name available to keyboard and screen reader users', async () => {
  const longName = 'Synthetic deliberately long Physical Operator description '.repeat(4).trim();
  const statement = treeResult.statements[0];
  const user = userEvent.setup();
  await openTreePlan({ ...treeResult, statements: [{ ...statement, operators: [
    { ...statement.operators[0], physicalOp: longName, category: '기타' }, ...statement.operators.slice(1),
  ] }] });
  await user.click(screen.getByRole('button', { name: '그래프 보기' }));
  expect(graphNodes().getByRole('button', { name: new RegExp(longName) })).toBeTruthy();
  expect(selectedDetail().getByRole('heading', { name: `${longName} · NodeId 0` })).toBeTruthy();
});

test('reports bad references without drawing a graph and leaves the list available', async () => {
  const user = userEvent.setup();
  const statement = treeResult.statements[0];
  await openTreePlan({ ...treeResult, statements: [{ ...statement, operators: [
    statement.operators[0], { ...statement.operators[1], parentOperatorKey: 'missing' }, ...statement.operators.slice(2),
  ] }] });
  await user.click(screen.getByRole('button', { name: '그래프 보기' }));
  expect(screen.getByRole('alert').textContent).toContain('부모와 자식');
  expect(screen.queryByRole('group', { name: '연산자 그래프' })).toBeNull();
  await user.click(screen.getByRole('button', { name: '목록 보기' }));
  expect(screen.getByRole('table')).toBeTruthy();
});

test.each([
  [0, '그래프에 표시할 연산자가 없습니다.'],
  [501, '계획당 최대 500개'],
] as const)('explains the graph boundary for %s operators', async (count, message) => {
  const user = userEvent.setup();
  const statement = treeResult.statements[0];
  const keys = Array.from({ length: count }, (_, index) => `op-${index}`);
  await openTreePlan({ ...treeResult, statements: [{
    ...statement, queryPlans: [{ ...statement.queryPlans![0], rootOperatorKeys: keys.slice(0, 1), operatorKeys: keys }],
    operators: keys.map(operatorKey => ({ ...statement.operators[0], operatorKey })),
  }] });
  await user.click(screen.getByRole('button', { name: '그래프 보기' }));
  expect(screen.getByText(new RegExp(message, 'u'))).toBeTruthy();
  expect(screen.queryByRole('group', { name: '연산자 그래프' })).toBeNull();
});
