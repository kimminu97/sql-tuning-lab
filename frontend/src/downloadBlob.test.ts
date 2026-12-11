// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { downloadBlob } from './downloadBlob';

const create = vi.fn(() => 'blob:synthetic');
const revoke = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: revoke });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test('releases the download URL even if the link cannot be attached', () => {
  vi.spyOn(document.body, 'append').mockImplementationOnce(() => { throw new Error('Synthetic link preparation error'); });
  expect(() => downloadBlob(new Blob(['sample']), 'sample.txt')).toThrow('Synthetic link preparation error');
  expect(create).toHaveBeenCalledOnce();
  vi.runAllTimers();
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:synthetic');
});

test('removes the temporary link and gives the browser time to start the download', () => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  downloadBlob(new Blob(['sample']), 'sample.txt');
  expect(click).toHaveBeenCalledOnce();
  expect(document.querySelector('a[download="sample.txt"]')).toBeNull();
  expect(revoke).not.toHaveBeenCalled();
  vi.runAllTimers();
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:synthetic');
});
