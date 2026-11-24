import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { Finding } from '../types/analysis';
import { AnalysisPanel, type AnalysisState } from './AnalysisPanel';

const guide = {
  suggestionType: 'guidance', candidateSql: null, semanticRisks: ['의미 위험 예시'], preconditions: ['전제 확인 예시'],
  verificationSteps: ['검증 단계 예시'], confidence: 'high', isPerformanceMeasured: false,
} as const;

function findings(count: number): Finding[] {
  return Array.from({ length: count }, (_, index) => ({
    ruleId: index % 2 ? 'SQL002' : 'SQL010', severity: index % 2 ? 'warning' : 'info',
    startLine: index + 1, startColumn: 2, endLine: index + 1, endColumn: 8, title: '진단 ' + (index + 1),
    message: '검색 조건을 검토하세요.', suggestion: '자료형 확인', verification: '실제 반환 결과 확인',
    requiresExecutionPlan: true, improvement: { ...guide, semanticRisks: [...guide.semanticRisks],
      preconditions: [...guide.preconditions], verificationSteps: [...guide.verificationSteps] },
  }));
}

const state = (all: Finding[], revision = 1): AnalysisState =>
  ({ kind: 'result', revision, result: { parseSucceeded: true, findings: all, parseErrors: [], disclaimer: '분석 한계' } });
const actions = () => ({ onSelect: vi.fn(), onClear: vi.fn() });
const listed = () => screen.queryAllByRole('button', { name: /^SQL0/ });
const pageButton = (name: string) => screen.getByRole('button', { name: name + ' 진단 페이지' });
const choose = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
afterEach(cleanup);

test.each([0, 1, 50, 51, 1088])('%i findings retain the full count and render at most 50 initially', count => {
  const all = findings(count);
  render(<AnalysisPanel state={state(all)} {...actions()} />);
  expect(screen.getByText('검토 항목 ' + count + '개', { exact: true })).toBeTruthy();
  expect(listed()).toHaveLength(Math.min(count, 50));
  if (count >= 50) expect(pageButton('다음').getAttribute('aria-disabled')).toBe(String(count === 50));
  expect(all).toHaveLength(count);
});

test('selects an off-page finding and keeps it in view when page size or order changes', () => {
  const all = findings(1088);
  const callbacks = actions();
  render(<AnalysisPanel state={state(all)} {...callbacks} />);
  fireEvent.click(pageButton('마지막'));
  expect(screen.getByText('1051–1088 / 1088')).toBeTruthy();
  expect(listed()).toHaveLength(38);
  fireEvent.click(listed().at(-1)!);
  expect(callbacks.onSelect).toHaveBeenCalledWith(all.at(-1));
  choose('페이지당 진단', '25');
  expect(screen.getByText('1076–1088 / 1088')).toBeTruthy();
  choose('정렬', 'rule');
  expect(screen.getByText('526–550 / 1088')).toBeTruthy();
  expect(screen.getByRole('button', { name: /^SQL002/, current: true }).querySelector('strong')?.textContent).toBe('진단 1088');
  expect(all[0].ruleId).toBe('SQL010');
});

test('filters the entire result, clears excluded selection and handles an empty filter', () => {
  const callbacks = actions();
  render(<AnalysisPanel state={state(findings(1088))} {...callbacks} />);
  fireEvent.click(pageButton('마지막'));
  fireEvent.click(listed().at(-1)!);
  choose('진단 규칙', 'SQL010');
  expect(callbacks.onClear).toHaveBeenCalledOnce();
  expect(screen.getByText('1–50 / 544')).toBeTruthy();
  expect(listed().every(button => button.textContent?.startsWith('SQL010'))).toBe(true);
  choose('심각도', 'warning');
  expect(screen.getByText('0 / 0', { exact: true })).toBeTruthy();
  expect(listed()).toHaveLength(0);
  expect(pageButton('다음').getAttribute('aria-disabled')).toBe('true');
  choose('진단 규칙', '');
  expect(screen.getByText('1–50 / 544')).toBeTruthy();
  expect(listed()[0].textContent).toContain('SQL002');
});

test('distinguishes findings with the same location and resets the list for a new analysis revision', () => {
  const all = findings(70);
  all[1] = { ...all[0], title: '같은 위치의 별도 진단' };
  const props = actions();
  const view = render(<AnalysisPanel state={state(all)} {...props} />);
  fireEvent.click(listed()[1]);
  expect(props.onSelect.mock.lastCall?.[0]).toBe(all[1]);
  expect(listed()[0].getAttribute('aria-current')).toBeNull();
  expect(listed()[1].getAttribute('aria-current')).toBe('true');
  choose('진단 규칙', 'SQL010');
  view.rerender(<AnalysisPanel state={state(all, 2)} {...props} />);
  expect((screen.getByLabelText('진단 규칙') as HTMLSelectElement).value).toBe('');
  expect(screen.queryByRole('button', { name: /^SQL0/, current: true })).toBeNull();
  expect(listed()).toHaveLength(50);
});

test('mounts large card details only while expanded', async () => {
  const renderLink = vi.fn(() => <button>연결된 실행계획</button>);
  render(<AnalysisPanel state={state(findings(51))} renderLink={renderLink} {...actions()} />);
  expect(renderLink).not.toHaveBeenCalled();
  const card = within(listed()[0].closest('li')!);
  const summary = card.getByText('적용 조건과 검증 체크리스트', { exact: true });
  fireEvent.click(summary);
  expect(await card.findByText('전제 확인 예시')).toBeTruthy();
  expect(card.getByText('의미 위험 예시')).toBeTruthy();
  expect(card.getByText('검증 단계 예시')).toBeTruthy();
  expect(card.getByRole('button', { name: '연결된 실행계획' })).toBeTruthy();
  expect(renderLink).toHaveBeenCalledOnce();
  fireEvent.click(summary);
  await vi.waitFor(() => expect(card.queryByText('전제 확인 예시')).toBeNull());
});

test('selection re-renders only the old and new selected card when their other props are stable', () => {
  const renderLink = vi.fn(() => null);
  render(<AnalysisPanel state={state(findings(10))} renderLink={renderLink} {...actions()} />);
  expect(renderLink).toHaveBeenCalledTimes(10);
  renderLink.mockClear();
  fireEvent.click(listed()[0]);
  expect(renderLink).toHaveBeenCalledOnce();
  renderLink.mockClear();
  fireEvent.click(listed()[1]);
  expect(renderLink).toHaveBeenCalledTimes(2);
});
