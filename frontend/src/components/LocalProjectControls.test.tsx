
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { LocalProjectControls } from './LocalProjectControls';
import { emptyMeasurements } from '../report/measurements';
import { makeProject, type LocalProject } from '../project/localProject';
import { downloadBlob } from '../downloadBlob';

vi.mock('../downloadBlob', () => ({ downloadBlob: vi.fn() }));
const createdAt = '2026-11-19T01:00:00.000Z';
const draft = { title: '사례 A', purpose: '목적', memo: '기존 메모', measurements: emptyMeasurements };
const oldSnapshot = { capturedAt: createdAt, applicationVersion: '0.1.0',
  sql: { diagnostics: [{ name: 'SQL001', count: 2 }] }, plan: null, comparison: null };

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });

function openFile(text: string, arrayBuffer?: () => Promise<ArrayBuffer>) {
  const bytes = new TextEncoder().encode(text);
  const file = new File([bytes], 'incoming.sqltuning.json');
  Object.defineProperty(file, 'arrayBuffer', { value: arrayBuffer ?? (() => Promise.resolve(bytes.buffer)) });
  fireEvent.change(document.querySelector('input[aria-label="프로젝트 JSON 파일"]')!, { target: { files: [file] } });
}

function textFromBlob(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

test('keeps identity and creation time on repeat downloads, and marks edits after download', async () => {
  const user = userEvent.setup();
  const onOpen = vi.fn();
  const props = { project: null, authoredAt: createdAt, snapshot: oldSnapshot, hasSessionWork: false, invalid: false, onOpen };
  const { rerender } = render(<LocalProjectControls {...props} draft={draft} />);
  const button = screen.getByRole('button', { name: '프로젝트 저장' });
  button.focus();
  await user.keyboard('{Enter}');
  const review = () => within(screen.getByRole('region', { name: '프로젝트 저장 확인' }));
  const download = () => screen.getByRole<HTMLButtonElement>('button', { name: '프로젝트 JSON 다운로드' });
  expect(download().disabled).toBe(true);
  await user.click(review().getByRole('checkbox', { name: /저장할 작성 정보/ }));
  vi.setSystemTime(new Date('2026-11-19T02:00:00.000Z'));
  await user.click(download());
  const first = JSON.parse(await textFromBlob(vi.mocked(downloadBlob).mock.calls[0][0])) as LocalProject;
  expect(first.content.snapshot).toEqual(oldSnapshot);
  expect(screen.getByRole('status').textContent).toContain('마지막 다운로드 요청');
  expect(screen.getByRole('status').textContent).not.toContain('저장하지 않은');
  rerender(<LocalProjectControls {...props} draft={{ ...draft, memo: '수정 메모' }} />);
  expect(screen.getByRole('status').textContent).toContain('저장하지 않은 변경사항');
  await user.click(button);
  await user.click(review().getByRole('checkbox', { name: '분석 요약 스냅샷 포함' }));
  await user.click(review().getByRole('checkbox', { name: /저장할 작성 정보/ }));
  vi.setSystemTime(new Date('2026-11-19T03:00:00.000Z'));
  await user.click(download());
  const second = JSON.parse(await textFromBlob(vi.mocked(downloadBlob).mock.calls[1][0])) as LocalProject;
  expect(second.projectId).toBe(first.projectId);
  expect(second.createdAt).toBe(createdAt);
  expect(second.updatedAt).toBe('2026-11-19T03:00:00.000Z');
  expect(second.content).toMatchObject({ snapshot: null, memo: '수정 메모' });
});

test('preserves current data on validation failure and cancellation, and ignores an older file read', async () => {
  const user = userEvent.setup();
  const id = { projectId: 'b6dd9987-b381-4aae-a601-46bcabbe860a', createdAt };
  const a = makeProject(draft, id, oldSnapshot, createdAt);
  const b = { ...a, projectTitle: '사례 B' };
  const onOpen = vi.fn();
  render(<LocalProjectControls project={a} authoredAt={createdAt} snapshot={oldSnapshot}
    draft={draft} hasSessionWork invalid={false} onOpen={onOpen} />);
  openFile('{broken');
  expect((await screen.findByRole('alert')).textContent).toContain('JSON 문법');
  expect(screen.getByText('사례 A')).toBeTruthy();
  expect(onOpen).not.toHaveBeenCalled();

  let finish!: (bytes: ArrayBuffer) => void;
  const delayed = new Promise<ArrayBuffer>(resolve => { finish = resolve; });
  openFile(JSON.stringify(a), () => delayed);
  openFile(JSON.stringify(b));
  const prompt = within(await screen.findByRole('region', { name: '프로젝트 교체 확인' }));
  expect(prompt.getByText('사례 B')).toBeTruthy();
  await act(async () => { finish(new TextEncoder().encode(JSON.stringify(a)).buffer); });
  expect(prompt.getByText('사례 B')).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(prompt.getByRole('button', { name: '불러오기 취소' })));
  await user.keyboard('{Enter}');
  expect(onOpen).not.toHaveBeenCalled();
  expect(screen.queryByRole('region', { name: '프로젝트 교체 확인' })).toBeNull();
  openFile(JSON.stringify(b));
  await user.click((await screen.findByRole('region', { name: '프로젝트 교체 확인' })).querySelector('button')!);
  expect(onOpen).toHaveBeenCalledWith(b);
});
