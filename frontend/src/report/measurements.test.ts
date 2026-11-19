
import { expect, test } from 'vitest';
import { emptyMeasurements, evaluateMeasurements, measureDifference, parseMeasurement, rateLabel } from './measurements';

test.each([
  [100, 75, -25, 25], [100, 125, 25, -25], [100, 100, 0, 0], [100, 0, -100, 100],
  [0, 100, 100, null], [0, 0, 0, null], [null, 0, null, null], [100, null, null, null],
])('calculates observed after−before and percent decrease for %s to %s', (before, after, delta, decreaseRate) => {
  expect(measureDifference(before, after)).toEqual({ delta, decreaseRate });
});

test.each(['-1', 'NaN', 'Infinity', '1e309', '0x10', '1,000', '1e-999'])('rejects %s without replacing it with zero', raw => {
  expect(parseMeasurement(raw, 'ms')).toMatchObject({ value: null, error: expect.any(String) });
});

test('distinguishes blank inputs and recorded zeros, and converts seconds to canonical milliseconds', () => {
  expect(parseMeasurement('  ', 'ms')).toEqual({ value: null });
  expect(parseMeasurement('0', 'ms')).toEqual({ value: 0 });
  expect(parseMeasurement('0.125', 's')).toEqual({ value: 125 });
  expect(parseMeasurement('1.5', 'runs')).toMatchObject({ value: null, error: expect.any(String) });
});

test('compares CPU and page metrics independently from elapsed times', () => {
  const result = evaluateMeasurements({
    ...emptyMeasurements, elapsedUnit: 's', cpuUnit: 'ms',
    values: { elapsed: { before: '1.5', after: '1.25' }, cpu: { before: '100', after: '120' },
      logical: { before: '40', after: '30' }, physical: { before: '0', after: '2' } },
  });
  expect(result.rows.map(row => [row.key, row.unit, row.delta, rateLabel(row)])).toEqual([
    ['elapsed', 'ms', -250, '감소 16.6666666667%'],
    ['cpu', 'ms', 20, '증가 20%'],
    ['logical', '페이지', -10, '감소 25%'],
    ['physical', '페이지', 2, '보류 · 전 값 0'],
  ]);
  expect(result.invalid).toBe(false);
});

test('holds an overflowed rate while retaining a large finite difference', () => {
  expect(measureDifference(1e-300, 1e308)).toEqual({ delta: 1e308, decreaseRate: null });
  expect(parseMeasurement('1e308', 's')).toMatchObject({ value: null, error: expect.any(String) });
  expect(parseMeasurement('1e308', 'ms')).toEqual({ value: 1e308 });
});
