import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import App from './App';
import type { AnalysisResult } from './types/analysis';
import type { PlanResult } from './api/executionPlanApi';
import type { AutomaticLink } from './api/sqlPlanLinkApi';
import { makeProject } from './project/localProject';
import { emptyMeasurements } from './report/measurements';

const { highlight } = vi.hoisted(() => ({ highlight: vi.fn() }));
vi.mock('./components/SqlEditor', async () => {
  const { useImperativeHandle } = await import('react');
  return {
    SqlEditor({ initialSql, onChange, editorRef }: {
      initialSql: string;
      onChange: (sql: string) => void;
      editorRef: import('react').Ref<{ highlight: typeof highlight }>;
    }) {
      useImperativeHandle(editorRef, () => ({ highlight, clearHighlight: () => {} }), []);
      return <textarea aria-label="T-SQL 입력" defaultValue={initialSql}
        onChange={event => onChange(event.target.value)} />;
    },
  };
});

const finding = {
  ruleId: 'SQL001', severity: 'info', title: 'SELECT * 사용',
  message: '필요한 컬럼보다 많은 컬럼을 조회할 가능성이 있습니다.',
  suggestion: '필요한 컬럼만 명시할 수 있는지 검토하세요.',
  requiresExecutionPlan: true, verification: '실행계획을 비교하세요.',
  startLine: 1, startColumn: 8, endLine: 1, endColumn: 9,
} as const;

const clean: AnalysisResult = {
  parseSucceeded: true, findings: [], parseErrors: [], disclaimer: '정적 분석 결과입니다.',
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  highlight.mockClear();
});

async function clickAnalyze() {
  await userEvent.click(screen.getByRole('button', { name: 'SQL 분석' }));
}

test('submits SQL, renders findings, and moves to the selected range', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ ...clean, findings: [finding] }));
  vi.stubGlobal('fetch', fetch);
  render(<App />);
  await clickAnalyze();
  const [url, options] = fetch.mock.calls[0];
  expect(url).toBe('/api/analyze');
  expect(options.method).toBe('POST');
  expect(JSON.parse(options.body)).toEqual({ sql: 'SELECT *\nFROM dbo.Orders;', dialect: 'tsql', includeStructure: true, includeRewrites: true });
  expect(await screen.findByText('검토 항목 1개')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: /SQL001.*SELECT \*/ }));
  expect(highlight).toHaveBeenCalledWith(expect.objectContaining({
    startLine: 1, startColumn: 8, endLine: 1, endColumn: 9,
  }));
  await userEvent.clear(screen.getByRole('textbox', { name: 'T-SQL 입력' }));
  expect(screen.queryByText('SELECT * 사용')).toBeNull();
});

test('shows request errors', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ message: '요청 오류' }, { status: 400 })));
  render(<App />);
  await clickAnalyze();
  expect((await screen.findByRole('alert')).textContent).toBe('요청 오류');
});

test('reports an empty finding list', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(clean)));
  render(<App />);
  await clickAnalyze();
  expect(await screen.findByText(/검토 항목이 발견되지 않았습니다/)).toBeTruthy();
});

test('reports syntax error locations', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
    ...clean, parseSucceeded: false, parseErrors: [{ message: '구문을 확인하세요.', line: 2, column: 4 }],
  })));
  render(<App />);
  await clickAnalyze();
  expect((await screen.findByRole('alert')).textContent).toContain('2행 4열');
});

test('shows loading and discards a response after the SQL changes', async () => {
  let resolve!: (response: Response) => void;
  const pending = new Promise<Response>(done => { resolve = done; });
  const fetch = vi.fn().mockReturnValue(pending);
  vi.stubGlobal('fetch', fetch);
  render(<App />);
  await clickAnalyze();
  expect(screen.getByText('SQL을 분석하고 있습니다.')).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '분석 중…' }).disabled).toBe(true);
  await userEvent.type(screen.getByRole('textbox', { name: 'T-SQL 입력' }), ' ');
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  resolve(Response.json({ ...clean, findings: [finding] }));
  await pending;
  expect(screen.queryByText('SELECT * 사용')).toBeNull();
});

test('renders mixed rules in API order and activates a warning by keyboard', async () => {
  const columnFunction = {
    ...finding, ruleId: 'SQL002', severity: 'warning', title: 'WHERE 조건의 컬럼 함수 사용',
    startLine: 2, startColumn: 7, endLine: 2, endColumn: 22,
  } as const;
  const leadingWildcard = {
    ...finding, ruleId: 'SQL003', severity: 'warning', title: 'LIKE 선행 와일드카드 사용',
    startLine: 3, startColumn: 12, endLine: 3, endColumn: 16,
  } as const;
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
    ...clean, findings: [finding, columnFunction, leadingWildcard],
  })));

  render(<App />);
  await clickAnalyze();
  expect(await screen.findByText('검토 항목 3개')).toBeTruthy();
  const cards = screen.getAllByRole('button', { name: /SQL00[123]/ });
  expect(cards.map(card => card.querySelector('.finding-meta')?.textContent)).toEqual([
    'SQL001 · 정보', 'SQL002 · 경고', 'SQL003 · 경고',
  ]);
  cards[2].focus();
  await userEvent.keyboard('{Enter}');
  expect(highlight).toHaveBeenCalledWith(leadingWildcard);
});

test('shows all six rules and the NOT IN null warning, then clears the results when SQL changes', async () => {
  const sql004 = {
    ...finding, ruleId: 'SQL004', severity: 'warning', title: 'NOT IN 서브쿼리 사용 검토',
    message: '비교 값이나 서브쿼리 결과에 NULL이 포함되면 행이 제외될 수 있습니다.',
    startLine: 5, startColumn: 7, endLine: 8, endColumn: 4,
  } as const;
  const findings = [
    { ...finding, ruleId: 'SQL006', title: 'SELECT DISTINCT 사용 검토' },
    finding,
    { ...finding, ruleId: 'SQL002', severity: 'warning', title: 'WHERE 조건의 컬럼 함수 사용' },
    { ...finding, ruleId: 'SQL003', severity: 'warning', title: 'LIKE 선행 와일드카드 사용' },
    sql004,
    { ...finding, ruleId: 'SQL005', title: '다수 OR 조건 사용' },
  ];
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ...clean, findings })));

  render(<App />);
  await clickAnalyze();
  expect(await screen.findByText('검토 항목 6개')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: /SQL00[1-6]/ })
    .map(card => card.querySelector('.finding-meta')?.textContent)).toEqual([
    'SQL006 · 정보', 'SQL001 · 정보', 'SQL002 · 경고',
    'SQL003 · 경고', 'SQL004 · 경고', 'SQL005 · 정보',
  ]);
  expect(screen.getByText(sql004.message)).toBeTruthy();
  screen.getByRole('button', { name: /SQL004/ }).focus();
  await userEvent.keyboard('{Enter}');
  expect(highlight).toHaveBeenCalledWith(sql004);
  await userEvent.type(screen.getByRole('textbox', { name: 'T-SQL 입력' }), ' ');
  expect(screen.queryByRole('button', { name: /SQL004/ })).toBeNull();
});

test('shows verification guidance without an empty SQL block or copy button', async () => {
  const improvement = {
    suggestionType: 'guidance', candidateSql: null, confidence: 'high', isPerformanceMeasured: false,
    preconditions: ['스키마에서 필요한 컬럼을 확인하세요.'],
    semanticRisks: ['출력 순서가 달라질 수 있습니다.'],
    verificationSteps: ['반환 컬럼을 비교하세요.'],
  };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
    ...clean, findings: [{ ...finding, improvement }],
  })));

  const { container } = render(<App />);
  await clickAnalyze();
  await userEvent.click(await screen.findByText('적용 조건과 검증 체크리스트'));
  expect(screen.getByText(improvement.preconditions[0])).toBeTruthy();
  expect(screen.getByText(improvement.semanticRisks[0])).toBeTruthy();
  expect(screen.getByText(improvement.verificationSteps[0])).toBeTruthy();
  expect(screen.queryByRole('button', { name: '후보 SQL 복사' })).toBeNull();
  expect(container.querySelector('pre')).toBeNull();
});

test('copies only the candidate and preserves source, keyboard navigation, and edit invalidation', async () => {
  const user = userEvent.setup();
  const candidateSql = "(OrderDate >= '20260101' AND OrderDate < '20270101')";
  const columnFunction = {
    ...finding, ruleId: 'SQL002', severity: 'warning', title: 'WHERE 조건의 컬럼 함수 사용',
    improvement: {
      suggestionType: 'conditional-sql', candidateSql, confidence: 'high', isPerformanceMeasured: false,
      preconditions: ['컬럼의 날짜 타입을 확인하세요.'],
      semanticRisks: ['암시적 변환의 의미가 달라질 수 있습니다.'],
      verificationSteps: ['연도 경계값을 비교하세요.'],
    },
  };
  const fetch = vi.fn().mockImplementation(async () => Response.json({
    ...clean, findings: [columnFunction],
  }));
  vi.stubGlobal('fetch', fetch);

  render(<App />);
  const editor = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'T-SQL 입력' });
  const sourceSql = 'SELECT Id FROM Sample WHERE YEAR(OrderDate) = 2026';
  await user.clear(editor);
  await user.type(editor, sourceSql);
  await user.click(screen.getByRole('button', { name: 'SQL 분석' }));
  expect(await screen.findByRole('heading', { name: /검증 전 예시/ })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '후보 SQL 복사' }));
  expect(await screen.findByText('후보 SQL을 복사했습니다.')).toBeTruthy();
  expect(await navigator.clipboard.readText()).toBe(candidateSql);
  expect(editor.value).toBe(sourceSql);
  expect(highlight).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'SQL 분석' }));
  expect(JSON.parse(fetch.mock.calls[1][1].body).sql).toBe(sourceSql);
  (await screen.findByRole('button', { name: /SQL002/ })).focus();
  await user.keyboard('{Enter}');
  expect(highlight).toHaveBeenCalledWith(columnFunction);
  await user.type(editor, ' ');
  expect(screen.queryByRole('button', { name: '후보 SQL 복사' })).toBeNull();
});

const sourceKey = 'sql-b1/s1';
const planKey = 'b1/s2';
const linkedAnalysis: AnalysisResult = {
  ...clean, findings: [{ ...finding, statementKey: sourceKey }],
  statements: [{ statementKey: sourceKey, batchIndex: 1, statementIndex: 1, kind: 'SelectStatement',
    isNested: false, startOffset: 0, endOffset: 25, startLine: 1, startColumn: 1, endLine: 2, endColumn: 17 }],
};
const planResponse: PlanResult = {
  planInformation: { version: null, build: null, runtimeStatus: 'absent' },
  limitations: [],
  statements: [
    { id: 1, batch: 1, statementKey: 'b1/s1', xmlStatementId: 1, elementType: 'StmtUseDb',
      statementType: null, hasStatementText: false, estimatedCost: null, operators: [], warnings: [], missingIndexes: [] },
    {
      id: 2, batch: 1, statementKey: planKey, xmlStatementId: 9, elementType: 'StmtSimple', statementType: 'SELECT',
      hasStatementText: true, estimatedCost: null, warnings: [], missingIndexes: [],
      queryPlans: ['p1', 'p2'].map((planKey, index) => ({ planKey, planIndex: index + 1, operationType: null,
        queryVariantId: null, rootOperatorKeys: [planKey + '/o1'], operatorKeys: [planKey + '/o1'] })),
      operators: ['p1', 'p2'].map((planKey, index) => ({
        operatorKey: planKey + '/o1', planKey, statementId: 2, nodeId: 0,
        physicalOp: index === 0 ? 'Index Seek' : 'Table Scan', logicalOp: 'Select', category: '기타',
        parentOperatorKey: null, childOperatorKeys: [], estimateRows: 1, estimatedTotalSubtreeCost: null, counterCount: 0,
        actualRows: null, actualRowsRead: null, actualExecutions: null, actualRowsPerExecution: null,
        actualToEstimatedRatio: null, reviewCardinality: false,
      })),
    },
  ],
};
const automatic: AutomaticLink = { sqlStatementKey: sourceKey, planStatementKey: planKey, status: 'automatic', reason: 'exact-text' };
const uncertain: AutomaticLink = { sqlStatementKey: sourceKey, planStatementKey: null, status: 'uncertain', reason: 'duplicate-plan' };
const unlinked: AutomaticLink = { sqlStatementKey: sourceKey, planStatementKey: null, status: 'unlinked', reason: 'no-plan-text' };

function mockLinks(match: () => Response | Promise<Response>) {
  const fetch = vi.fn((url: string, _options: RequestInit) => {
    if (url === '/api/analyze') return Promise.resolve(Response.json(linkedAnalysis));
    if (url === '/api/execution-plan/analyze') return Promise.resolve(Response.json(planResponse));
    if (url === '/api/sql-plan-links') return Promise.resolve(match());
    throw new Error('Unexpected API request');
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function uploadPlan(name = 'first.sqlplan') {
  const bytes = new Uint8Array([60]).buffer;
  const file = new File([new Uint8Array([0])], name);
  Object.defineProperty(file, 'arrayBuffer', { value: () => Promise.resolve(bytes) });
  fireEvent.change(screen.getByLabelText(/SQL Server 실행계획/), { target: { files: [file] } });
}

const linkArea = () => within(screen.getByRole('region', { name: 'SQL · 실행계획 문장 연결' }));
const findLinkArea = async () => within(await screen.findByRole('region', { name: 'SQL · 실행계획 문장 연결' }));
const findArea = () => within(screen.getByRole('region', { name: '분석 결과' }));
const planArea = () => within(screen.getByRole('region', { name: '실행계획 파일 분석' }));
const markButton = () => planArea().getByRole('button', { name: '검토 연산자로 지정' });

test('opens the exact linked statement from the diagnosis and marks only the chosen plan and operator', async () => {
  const fetch = mockLinks(() => Response.json([automatic]));
  render(<App />);
  await clickAnalyze();
  await findArea().findByText('SELECT * 사용');
  expect(screen.queryByRole('region', { name: 'SQL · 실행계획 문장 연결' })).toBeNull();
  uploadPlan();
  await (await findLinkArea()).findByText('자동 확인된 일치', { exact: true });
  const request = fetch.mock.calls.find(([url]) => url === '/api/sql-plan-links')![1];
  expect(request).toMatchObject({ method: 'POST', mode: 'same-origin', redirect: 'error' });
  const body = request.body as FormData;
  expect(Array.from(body.keys())).toEqual(['sql', 'plan']);
  const part = body.get('plan') as File;
  expect(part.name).toBe('execution.sqlplan');
  const compared = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(part);
  });
  expect(new Uint8Array(compared)).toEqual(new Uint8Array([60]));

  const open = findArea().getByRole('button', { name: '관련 실행계획 열기' });
  open.focus();
  await userEvent.keyboard('{Enter}');
  expect(document.activeElement).toBe(planArea().getByRole('heading', { name: '실행계획 파일 분석' }));
  await planArea().findByRole('group', { name: '연산자 그래프' });
  expect(markButton().getAttribute('aria-pressed')).toBe('false');
  await userEvent.click(planArea().getByRole('button', { name: /Index Seek.*NodeId 0/ }));
  await userEvent.click(markButton());
  expect(findArea().getByText(/사용자가 지정한 검토 연산자.*Index Seek/)).toBeTruthy();

  const query = planArea().getByRole('combobox', { name: /QueryPlan 선택/ });
  await userEvent.selectOptions(query, '1');
  expect(markButton().getAttribute('aria-pressed')).toBe('false');
  await userEvent.click(markButton());
  expect(findArea().getByText(/사용자가 지정한 검토 연산자.*Table Scan/)).toBeTruthy();
  await userEvent.selectOptions(query, '0');
  expect(markButton().getAttribute('aria-pressed')).toBe('false');
});

test('offers a manual link for ambiguous matches and labels it separately', async () => {
  mockLinks(() => Response.json([uncertain]));
  render(<App />);
  uploadPlan();
  await planArea().findByText(/분석이 완료되었습니다/);
  expect(screen.queryByRole('region', { name: 'SQL · 실행계획 문장 연결' })).toBeNull();
  await clickAnalyze();
  expect((await (await findLinkArea()).findByText(/같은 문장이 실행계획/)).textContent).toContain('여러 번');
  expect(findArea().queryByRole('button', { name: '관련 실행계획 열기' })).toBeNull();
  await userEvent.selectOptions(linkArea().getByRole('combobox', { name: /연결할 실행계획 문장/ }), planKey);
  await userEvent.click(linkArea().getByRole('button', { name: '사용자 지정 연결 저장' }));
  expect(findArea().getByText('사용자 지정 연결')).toBeTruthy();
  expect(findArea().queryByText('자동 확인된 일치')).toBeNull();
  await userEvent.click(linkArea().getByRole('button', { name: '수동 연결 해제' }));
  expect(findArea().getByText('연결 불확실')).toBeTruthy();
});

test('discards a previous comparison when the file changes even if new plans reuse the same keys', async () => {
  let finish!: (response: Response) => void;
  const late = new Promise<Response>(resolve => { finish = resolve; });
  const match = vi.fn().mockReturnValueOnce(late).mockImplementation(() => Response.json([unlinked]));
  const fetch = mockLinks(match);
  render(<App />);
  await clickAnalyze();
  uploadPlan();
  await waitFor(() => expect(match).toHaveBeenCalledTimes(1));
  const oldSignal = fetch.mock.calls.find(([url]) => url === '/api/sql-plan-links')![1].signal;
  await userEvent.selectOptions(linkArea().getByRole('combobox', { name: /연결할 실행계획 문장/ }), planKey);
  await userEvent.click(linkArea().getByRole('button', { name: '사용자 지정 연결 저장' }));
  uploadPlan('replacement.sqlplan');
  await (await findLinkArea()).findByText(/비교할 문장 텍스트가 없습니다/);
  expect(oldSignal?.aborted).toBe(true);
  await act(async () => { finish(Response.json([automatic])); });
  expect(findArea().getByText('연결되지 않음')).toBeTruthy();
  expect(findArea().queryByRole('button', { name: '관련 실행계획 열기' })).toBeNull();
});

test('invalidates old links and review controls immediately when SQL changes', async () => {
  const match = vi.fn().mockImplementationOnce(() => Response.json([automatic]))
    .mockImplementation(() => Response.json([unlinked]));
  mockLinks(match);
  render(<App />);
  await clickAnalyze();
  uploadPlan();
  const open = await findArea().findByRole('button', { name: '관련 실행계획 열기' });
  await userEvent.click(open);
  await userEvent.click(markButton());
  await userEvent.type(screen.getByRole('textbox', { name: 'T-SQL 입력' }), ' ');
  expect(screen.queryByRole('region', { name: 'SQL · 실행계획 문장 연결' })).toBeNull();
  expect(planArea().queryByRole('button', { name: '검토 연산자로 지정' })).toBeNull();
  expect(planArea().getByRole('group', { name: '연산자 그래프' })).toBeTruthy();
  await clickAnalyze();
  await (await findLinkArea()).findByText(/비교할 문장 텍스트가 없습니다/);
  expect(findArea().queryByText(/사용자가 지정한 검토 연산자/)).toBeNull();
});

test('keeps a user choice when the automatic result arrives for the same snapshot', async () => {
  let finish!: (response: Response) => void;
  mockLinks(() => new Promise<Response>(resolve => { finish = resolve; }));
  render(<App />);
  await clickAnalyze();
  uploadPlan();
  const panel = await findLinkArea();
  await userEvent.selectOptions(panel.getByRole('combobox', { name: /연결할 실행계획 문장/ }), 'b1/s1');
  await userEvent.click(panel.getByRole('button', { name: '사용자 지정 연결 저장' }));
  await act(async () => { finish(Response.json([automatic])); });
  expect(panel.getByRole('status').textContent).toContain('사용자 지정 연결');
  expect(panel.getByRole('status').textContent).toContain('문장 1');
  await userEvent.click(panel.getByRole('button', { name: '수동 연결 해제' }));
  expect(panel.getByRole('status').textContent).toContain('자동 확인된 일치');
  expect(panel.getByRole('status').textContent).toContain('문장 2');
});

test('removes stale SQL and plan data from the report while keeping measurements and rejecting late results', async () => {
  const user = userEvent.setup();
  let finish!: (response: Response) => void;
  const delayed = new Promise<Response>(resolve => { finish = resolve; });
  const sql = vi.fn().mockImplementationOnce(() => Response.json({ ...clean, findings: [finding] }))
    .mockReturnValueOnce(delayed);
  const plan = vi.fn().mockImplementationOnce(() => Response.json(planResponse))
    .mockImplementationOnce(() => Response.json({ message: '잘못된 파일' }, { status: 400 }));
  vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve(url === '/api/analyze' ? sql()
    : url === '/api/execution-plan/analyze' ? plan() : Response.json([]))));
  render(<App />);
  await clickAnalyze();
  uploadPlan();
  await planArea().findByText(/분석이 완료되었습니다/);
  const report = within(screen.getByRole('region', { name: '튜닝 보고서' }));
  await user.click(report.getByText('사용자 실측 성능 입력'));
  fireEvent.change(report.getByLabelText('튜닝 전 실행시간'), { target: { value: '50' } });
  fireEvent.change(report.getByLabelText('튜닝 후 실행시간'), { target: { value: '0' } });
  await user.click(report.getByRole('button', { name: '현재 분석 자료와 연결 확인' }));
  await user.click(report.getByRole('button', { name: '보고서 미리보기' }));
  const preview = within(report.getByRole('region', { name: '보고서 미리보기' }));
  expect(preview.getAllByText('SQL001')).toHaveLength(2);
  expect(preview.getByText(/파일 분석됨/)).toBeTruthy();
  expect(preview.getByText(/연결 확인 · 사용자가/)).toBeTruthy();

  await clickAnalyze();
  fireEvent.change(screen.getByRole('textbox', { name: 'T-SQL 입력' }), { target: { value: 'SELECT 2' } });
  uploadPlan('broken.sqlplan');
  await act(async () => { finish(Response.json({ ...clean, findings: [finding] })); });
  await planArea().findByText(/잘못된 파일/);
  expect(preview.queryByText('SQL001')).toBeNull();
  expect(preview.queryByText(/파일 분석됨/)).toBeNull();
  expect(preview.getByText(/연결 재확인 필요/)).toBeTruthy();
  expect(preview.getByRole('row', { name: '실행시간 (ms) 50 0 -50 감소 100%' })).toBeTruthy();
});

test('keeps restored summaries historical and cancels analysis from the replaced workspace', async () => {
  const user = userEvent.setup();
  const stamp = '2026-11-19T02:00:00.000Z';
  const measurements = { ...emptyMeasurements, values: { ...emptyMeasurements.values, elapsed: { before: '50', after: '0' } } };
  const incoming = makeProject({ title: '사례 B', purpose: '복원 목적', memo: '복원 메모', measurements },
    { projectId: 'b6dd9987-b381-4aae-a601-46bcabbe860a', createdAt: stamp },
    { applicationVersion: '0.1.0', capturedAt: stamp, sql: { diagnostics: [{ name: 'SQL002', count: 3 }] },
      plan: null, comparison: null }, stamp);
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  const requests = vi.fn().mockReturnValueOnce(pending).mockImplementationOnce(() => Response.json(clean));
  vi.stubGlobal('fetch', requests);
  render(<App />);
  await clickAnalyze();
  const signal = requests.mock.calls[0][1].signal as AbortSignal;
  const bytes = new TextEncoder().encode(JSON.stringify(incoming));
  const file = new File([bytes], 'b.sqltuning.json');
  Object.defineProperty(file, 'arrayBuffer', { value: () => Promise.resolve(bytes.buffer) });
  fireEvent.change(document.querySelector('input[aria-label="프로젝트 JSON 파일"]')!, { target: { files: [file] } });
  await user.click((await screen.findByRole('region', { name: '프로젝트 교체 확인' })).querySelector('button')!);
  expect(signal.aborted).toBe(true);
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'T-SQL 입력' }).value).toBe('');
  await act(async () => { finish(Response.json({ ...clean, findings: [finding] })); });
  expect(screen.queryByRole('button', { name: /SQL001/ })).toBeNull();
  expect(requests).toHaveBeenCalledTimes(1);

  const report = within(screen.getByRole('region', { name: '튜닝 보고서' }));
  expect(report.getByLabelText<HTMLTextAreaElement>('별도 메모').value).toBe('복원 메모');
  await user.click(report.getByRole('button', { name: '보고서 미리보기' }));
  const preview = within(report.getByRole('region', { name: '보고서 미리보기' }));
  expect(preview.getByText('저장된 프로젝트 기록 · 사용자 파일에서 복원한 참고용 요약')).toBeTruthy();
  expect(preview.getByRole('row', { name: 'SQL002 3' })).toBeTruthy();
  expect(preview.queryByRole('table', { name: 'SQL 진단' })).toBeNull();
  expect(preview.getByRole('row', { name: '실행시간 (ms) 50 0 -50 감소 100%' })).toBeTruthy();
  await user.type(screen.getByRole('textbox', { name: 'T-SQL 입력' }), 'SELECT 2');
  await clickAnalyze();
  expect(await preview.findByText(/현재 세션에서 분석됨/)).toBeTruthy();
  expect(preview.getByRole('row', { name: 'SQL002 3' })).toBeTruthy();
  await user.click(report.getByRole('button', { name: '현재 분석 자료와 연결 확인' }));
  expect(preview.getByText(/연결 확인 · 사용자가/)).toBeTruthy();
  await user.type(screen.getByRole('textbox', { name: 'T-SQL 입력' }), ' ');
  expect(preview.getByText(/연결 재확인 필요/)).toBeTruthy();
  expect(preview.getByRole('row', { name: 'SQL002 3' })).toBeTruthy();
});

test('aborts both plan analysis and comparison when switching projects', async () => {
  let completePlan!: (response: Response) => void;
  let completeComparison!: (response: Response) => void;
  const oldPlan = new Promise<Response>(resolve => { completePlan = resolve; });
  const oldComparison = new Promise<Response>(resolve => { completeComparison = resolve; });
  let validationCount = 0;
  const requests = vi.fn((url: string, _init: RequestInit) => url === '/api/execution-plan/compare'
    ? oldComparison : ++validationCount <= 2 ? Promise.resolve(Response.json(planResponse)) : oldPlan);
  vi.stubGlobal('fetch', requests);
  render(<App />);
  function choose(input: HTMLElement, name: string, text: string) {
    const bytes = new TextEncoder().encode(text);
    const file = new File([bytes], name);
    Object.defineProperty(file, 'arrayBuffer', { value: () => Promise.resolve(bytes.buffer) });
    fireEvent.change(input, { target: { files: [file] } });
  }
  choose(screen.getByLabelText(/튜닝 전 \.sqlplan/), 'before.sqlplan', '<');
  choose(screen.getByLabelText(/튜닝 후 \.sqlplan/), 'after.sqlplan', '<');
  await waitFor(() => expect(requests.mock.calls.some(([url]) => url === '/api/execution-plan/compare')).toBe(true));
  uploadPlan('previous.sqlplan');
  await waitFor(() => expect(validationCount).toBe(3));
  const stamp = '2026-11-19T02:00:00.000Z';
  const imported = makeProject({ title: '새 사례', purpose: '', memo: '', measurements: emptyMeasurements },
    { projectId: 'b6dd9987-b381-4aae-a601-46bcabbe860a', createdAt: stamp }, null, stamp);
  choose(document.querySelector('input[aria-label="프로젝트 JSON 파일"]')!, 'next.sqltuning.json', JSON.stringify(imported));
  await userEvent.click(await screen.findByRole('button', { name: '프로젝트 교체' }));
  expect(requests.mock.calls.find(([url]) => url === '/api/execution-plan/compare')?.[1].signal?.aborted).toBe(true);
  expect(requests.mock.calls.at(-1)?.[1].signal?.aborted).toBe(true);
  await act(async () => {
    completePlan(Response.json(planResponse));
    completeComparison(Response.json({ beforePlanSummary: planResponse, afterPlanSummary: planResponse,
      statementMatches: [], comparisonLimitations: [] }));
  });
  expect(screen.queryByText(/previous.sqlplan/)).toBeNull();
  expect(screen.queryByRole('combobox', { name: '튜닝 전 문장 선택' })).toBeNull();
  expect(within(screen.getByRole('list', { name: '분석 자료 포함 현황' })).getAllByText('자료 없음')).toHaveLength(3);
});
