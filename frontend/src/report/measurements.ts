
export const metricLabels = {
  elapsed: '실행시간', cpu: 'CPU 시간', logical: '논리적 읽기', physical: '물리적 읽기',
} as const;
export type Metric = keyof typeof metricLabels;
export type TimeUnit = 'ms' | 's';
export type MeasurementPair = { before: string; after: string };
export type ConditionStatus = 'unconfirmed' | 'confirmed' | 'different';
export const conditionLabels = {
  server: '동일한 DB 및 서버 환경', parameters: '동일한 파라미터',
  scope: '동일한 데이터 범위', statistics: '데이터·통계 상태 비교 가능',
  execution: '동일한 실행 방식', method: '동일한 측정 방법', cache: '캐시 조건 확인', repeat: '반복 측정',
} as const;
export const statuses: Record<ConditionStatus, string> = {
  unconfirmed: '확인되지 않음', confirmed: '확인됨', different: '서로 다름',
};
export type Condition = keyof typeof conditionLabels;
export type Measurements = {
  values: Record<Metric, MeasurementPair>;
  elapsedUnit: TimeUnit;
  cpuUnit: TimeUnit;
  conditions: Record<Condition, ConditionStatus>;
  measuredAt: string;
  method: string;
  context: string;
  repetitions: string;
  aggregation: string;
  serverVersion: string;
  dataScope: string;
  changes: string;
};
export const metricKeys = Object.keys(metricLabels) as Metric[];
export const conditionKeys = Object.keys(conditionLabels) as Condition[];
export const emptyMeasurements: Measurements = {
  values: { elapsed: { before: '', after: '' }, cpu: { before: '', after: '' },
    logical: { before: '', after: '' }, physical: { before: '', after: '' } },
  elapsedUnit: 'ms', cpuUnit: 'ms',
  conditions: { server: 'unconfirmed', parameters: 'unconfirmed', scope: 'unconfirmed',
    statistics: 'unconfirmed', execution: 'unconfirmed', method: 'unconfirmed', cache: 'unconfirmed', repeat: 'unconfirmed' },
  measuredAt: '', method: '', context: '', repetitions: '', aggregation: '', serverVersion: '',
  dataScope: '', changes: '',
};

export type ParsedValue = { value: number | null; error?: string };
const decimal = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

export function parseMeasurement(raw: string, unit: TimeUnit | 'pages' | 'runs'): ParsedValue {
  const input = raw.trim();
  if (!input) return { value: null };
  const value = Number(input) * (unit === 's' ? 1000 : 1);
  if (!decimal.test(input) || !Number.isFinite(value) || (value === 0 && /[1-9]/.test(input.split(/e/i)[0])))
    return { value: null, error: '표현 가능한 0 이상의 유한한 수를 입력하세요.' };
  if (unit === 'runs' && !Number.isSafeInteger(value))
    return { value: null, error: '반복 실행 횟수는 안전한 범위의 정수로 입력하세요.' };
  return { value };
}

export function measureDifference(before: number | null, after: number | null) {
  if (before === null || after === null) return { delta: null, decreaseRate: null };
  const delta = after - before;
  const rate = before === 0 ? null : (-delta / before) * 100;
  return { delta: delta || 0, decreaseRate: rate === null || !Number.isFinite(rate) ? null : rate || 0 };
}

export function evaluateMeasurements(measurements: Measurements) {
  const rows = metricKeys.map(key => {
    const time = key === 'elapsed' || key === 'cpu';
    const inputUnit = key === 'elapsed' ? measurements.elapsedUnit : key === 'cpu' ? measurements.cpuUnit : 'pages';
    const before = parseMeasurement(measurements.values[key].before, inputUnit);
    const after = parseMeasurement(measurements.values[key].after, inputUnit);
    return { key, before, after, unit: time ? 'ms' : '페이지', ...measureDifference(before.value, after.value) };
  });
  const repetitions = parseMeasurement(measurements.repetitions, 'runs');
  return { rows, repetitions, invalid: rows.some(row => !!(row.before.error || row.after.error)) || !!repetitions.error,
    hasValues: rows.some(row => row.before.value !== null || row.after.value !== null) };
}

const decimalFormat = new Intl.NumberFormat('ko-KR', { maximumSignificantDigits: 12 });
export function observation(value: number | null): string {
  if (value === null) return '미입력';
  return value !== 0 && (Math.abs(value) < 1e-6 || Math.abs(value) >= 1e12)
    ? Number(value.toPrecision(12)).toString() : decimalFormat.format(value);
}

export function rateLabel(row: ReturnType<typeof measureDifference> & { before: ParsedValue; after: ParsedValue }) {
  if (row.before.value === null || row.after.value === null) return '—';
  if (row.before.value === 0) return '보류 · 전 값 0';
  if (row.decreaseRate === null) return '보류 · 계산 범위 초과';
  if (row.decreaseRate === 0) return '변화 없음 (0%)';
  return (row.decreaseRate > 0 ? '감소 ' : '증가 ') + observation(Math.abs(row.decreaseRate)) + '%';
}
