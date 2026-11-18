import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import App from './App';
import type { AnalysisResult } from './types/analysis';

const { highlight } = vi.hoisted(() => ({ highlight: vi.fn() }));
vi.mock('./components/SqlEditor', async () => {
  const { useImperativeHandle } = await import('react');
  return {
    SqlEditor({ initialSql, onChange, editorRef }: {
      initialSql: string;
      onChange: (sql: string) => void;
      editorRef: import('react').Ref<{ highlight: typeof highlight }>;
    }) {
      useImperativeHandle(editorRef, () => ({ highlight }), []);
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
  expect(JSON.parse(options.body)).toEqual({ sql: 'SELECT *\nFROM dbo.Orders;', dialect: 'tsql' });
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
