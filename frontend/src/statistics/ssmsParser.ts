export const maxMessageBytes = 2 * 1024 * 1024;
export const maxRecords = 4096;
// Keep half-integer medians and their differences representable without rounding.
export const maxCounter = Math.floor(Number.MAX_SAFE_INTEGER / 2);

export const ioLabels = {
  scans: 'Scan count', logical: 'logical reads', physical: 'physical reads', readAhead: 'read-ahead reads',
  pageServer: 'page server reads', pageServerAhead: 'page server read-ahead reads',
  lobLogical: 'lob logical reads', lobPhysical: 'lob physical reads', lobAhead: 'lob read-ahead reads',
  lobPageServer: 'lob page server reads', lobPageServerAhead: 'lob page server read-ahead reads',
} as const;
export type IoMetric = keyof typeof ioLabels;
const ioFields = new Map(Object.entries(ioLabels).map(([key, label]) => [label.toLowerCase(), key as IoMetric]));

export const warningText = {
  'other-line': '인식하지 못한 메시지 또는 지원하지 않는 출력 형식',
  'unmatched-time': '인식하지 못했거나 제목과 연결되지 않은 TIME 출력',
  'unknown-field': '지원하지 않는 통계 필드',
  'invalid-number': '유효하지 않거나 정밀도 한도를 넘는 수치',
  'duplicate-field': '중복 필드의 값 보류',
  'incomplete-time': '불완전한 TIME 기록',
  'incomplete-io': '불완전하거나 잘린 IO 기록',
} as const;
type Warning = keyof typeof warningText;
type Lines = { start: number; end: number };
export type TimeRecord = Lines & { kind: 'compile' | 'execution'; cpu: number | null; elapsed: number | null };
export type IoRecord = Lines & {
  table: string; kind: 'table' | 'Worktable' | 'Workfile'; fields: Partial<Record<IoMetric, number>>;
};
export type Statistics = { times: TimeRecord[]; io: IoRecord[]; warnings: { code: Warning; count: number; line: number }[] };

export class StatisticsInputError extends Error {}

export function messageFits(text: string) {
  return text.length <= maxMessageBytes && new TextEncoder().encode(text).byteLength <= maxMessageBytes;
}

export async function readStatisticsFile(file: Blob) {
  if (!file.size || file.size > maxMessageBytes) throw new StatisticsInputError('비어 있지 않은 2 MiB 이하의 텍스트 파일을 선택하세요.');
  let text: string;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const utf16le = bytes[0] === 0xff && bytes[1] === 0xfe;
    text = new TextDecoder(utf16le ? 'utf-16le' : 'utf-8', { fatal: true }).decode(bytes);
    if (/[\u0000\uFFFD]/.test(text)) throw new Error();
  } catch {
    throw new StatisticsInputError('UTF-8 또는 BOM이 있는 UTF-16LE 텍스트 파일을 선택하세요. 파일을 읽을 수 없습니다.');
  }
  if (!messageFits(text)) throw new StatisticsInputError('디코딩한 메시지는 UTF-8 기준 2 MiB까지 입력할 수 있습니다.');
  return text;
}

const timeHeader = /^SQL\s+Server\s+(parse\s+and\s+compile\s+time|execution\s+times)\s*:\s*(.*)$/i;
const timeField = /^(CPU time|elapsed time)\s*=\s*(.*)$/i;
const timeContinuation = /^(?:CPU|elapsed)\s+time\b/i;
const tableHeader = /^Table\s+'((?:[^']|''){1,256})'\s*\.\s*(.*)$/i;
const ioContinuation = /^[a-z][a-z -]{0,60}\s+[^,\s]+(?:[,.]|\s*$)/i;
const metadata = /^(?:\(\d+\s+rows?\s+affected\)|Completion time:.*)$/i;

function counter(text: string) {
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) && value <= maxCounter ? value : null;
}

export function parseStatistics(text: string): Statistics {
  if (!messageFits(text)) throw new StatisticsInputError('메시지는 UTF-8 기준 2 MiB까지 입력할 수 있습니다.');
  if (/[\u0000\uFFFD]/.test(text)) throw new StatisticsInputError('깨진 문자 또는 NUL이 포함되어 있습니다. SSMS에서 다시 복사하세요.');
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const times: TimeRecord[] = [];
  const io: IoRecord[] = [];
  const warnings = new Map<Warning, Statistics['warnings'][number]>();
  const warn = (code: Warning, line: number) => {
    const previous = warnings.get(code);
    if (previous) previous.count++;
    else warnings.set(code, { code, line, count: 1 });
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line || metadata.test(line)) continue;
    const start = index + 1;
    const time = timeHeader.exec(line);
    const table = time ? null : tableHeader.exec(line);
    if (!time && !table) {
      warn(timeContinuation.test(line) || /^SQL Server\s+(?:execution|parse and compile)\b/i.test(line)
        ? 'unmatched-time' : 'other-line', start);
      continue;
    }
    if (times.length + io.length >= maxRecords)
      throw new StatisticsInputError('입력당 통계 블록 4,096개까지 분석할 수 있습니다. 회차를 나눠 입력하세요.');

    const first = (time || table)![2];
    const parts = first ? [first] : [];
    let ended = first.endsWith('.');
    while (!ended && index + 1 < lines.length) {
      const next = lines[index + 1].trim();
      const isTimeValue = timeContinuation.test(next);
      if (time ? !isTimeValue : isTimeValue || !ioContinuation.test(next) || timeHeader.test(next) ||
        /^Table\s+'/i.test(next) || metadata.test(next)) break;
      index++;
      parts.push(next);
      ended = next.endsWith('.');
    }
    // A comma followed by digits stays in the value so a grouped number cannot be truncated.
    const fields = parts.join(' ').replace(/\.$/, '').split(/,(?!\s*\d)/);
    const seen = new Set<string>();
    const read = <K extends string>(values: Partial<Record<K, number>>, field: K, input: string) => {
      if (seen.has(field)) {
        delete values[field];
        warn('duplicate-field', start);
        return;
      }
      seen.add(field);
      const value = counter(input);
      if (value === null) warn('invalid-number', start);
      else values[field] = value;
    };
    if (time) {
      const values: Partial<Record<'cpu' | 'elapsed', number>> = {};
      for (const part of fields) {
        if (!part.trim()) continue;
        const field = timeField.exec(part.trim().replace(/\s+/g, ' '));
        if (field && field[2].toLowerCase().endsWith('ms'))
          read(values, field[1].toLowerCase() === 'cpu time' ? 'cpu' : 'elapsed', field[2].slice(0, -2).trimEnd());
        else warn('unmatched-time', start);
      }
      if (!ended || values.cpu === undefined || values.elapsed === undefined) warn('incomplete-time', start);
      times.push({ start, end: index + 1, kind: /^execution/i.test(time[1]) ? 'execution' : 'compile',
        cpu: values.cpu ?? null, elapsed: values.elapsed ?? null });
    } else if (table) {
      const values: IoRecord['fields'] = {};
      for (const part of fields) {
        const field = part.trim().replace(/\s+/g, ' ');
        if (!field) continue;
        const split = field.lastIndexOf(' ');
        const key = ioFields.get(field.slice(0, split).toLowerCase());
        if (key && split > 0) read(values, key, field.slice(split + 1));
        else warn('unknown-field', start);
      }
      if (!ended || values.scans === undefined || values.logical === undefined || values.physical === undefined ||
        values.readAhead === undefined) warn('incomplete-io', start);
      const name = table[1].replace(/''/g, "'");
      const internal = name.toLowerCase();
      io.push({ start, end: index + 1, table: name, kind: internal === 'worktable' ? 'Worktable' :
        internal === 'workfile' ? 'Workfile' : 'table', fields: values });
    }
  }
  return { times, io, warnings: [...warnings.values()] };
}
