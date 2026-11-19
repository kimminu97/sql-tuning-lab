
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { TuningReportPanel } from './TuningReportPanel';
import { downloadReport } from '../report/reportExport';

vi.mock('../report/reportExport', () => ({ downloadReport: vi.fn() }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

test('previews real input, applies condition warnings, and gates both formats on the current review', async () => {
  const user = userEvent.setup();
  render(<TuningReportPanel analysis={null} plan={null} comparison={null} scope={{}} />);
  await user.click(screen.getByText('사용자 실측 성능 입력'));
  await user.selectOptions(screen.getByLabelText('실행시간 단위'), 's');
  fireEvent.change(screen.getByLabelText('튜닝 전 실행시간'), { target: { value: '0.2' } });
  fireEvent.change(screen.getByLabelText('튜닝 후 실행시간'), { target: { value: '0.1' } });
  await user.click(screen.getByText('측정 조건 확인'));
  await user.selectOptions(screen.getByLabelText('동일한 DB 및 서버 환경'), 'different');
  const previewButton = screen.getByRole('button', { name: '보고서 미리보기' });
  previewButton.focus();
  await user.keyboard('{Enter}');
  const preview = within(screen.getByRole('region', { name: '보고서 미리보기' }));
  expect(preview.getByRole('row', { name: '실행시간 (ms) 200 100 -100 감소 50%' })).toBeTruthy();
  expect(preview.getByText(/직접 비교 주의/)).toBeTruthy();
  const markdown = preview.getByRole<HTMLButtonElement>('button', { name: 'Markdown 다운로드' });
  const html = preview.getByRole<HTMLButtonElement>('button', { name: 'HTML 다운로드' });
  const review = preview.getByRole<HTMLInputElement>('checkbox');
  expect(markdown.disabled).toBe(true);
  await user.click(review);
  await user.click(markdown);
  await user.click(html);
  expect(downloadReport).toHaveBeenNthCalledWith(1, expect.objectContaining({ title: 'SQL 튜닝 분석 보고서' }), 'md');
  expect(downloadReport).toHaveBeenNthCalledWith(2, expect.anything(), 'html');

  fireEvent.change(screen.getByLabelText('분석 목적 또는 메모'), { target: { value: '검토 이후에 작성한 메모' } });
  expect(preview.getByText(/검토 이후에 작성한 메모/)).toBeTruthy();
  expect(review.checked).toBe(false);
  expect(html.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('튜닝 후 실행시간'), { target: { value: 'Infinity' } });
  expect(review.disabled).toBe(true);
  expect(preview.getByText('잘못된 숫자 입력을 수정한 뒤 내보내세요.')).toBeTruthy();
});
