import { describe, expect, it } from 'vitest';
import { maxCounter, maxMessageBytes, maxRecords, parseStatistics, readStatisticsFile } from './ssmsParser';

const execution = 'SQL Server Execution Times:\n CPU time = 125 ms, elapsed time = 80 ms.';

describe('SSMS STATISTICS TIME', () => {
  it('preserves compilation and execution, zero, CPU greater than elapsed, and exact positions', () => {
    const message = '\uFEFF SQL  Server parse  and compile time:\r\n\t CPU time = 0 ms, elapsed time = 12 ms.\r\n' +
      '  SQL Server Execution Times: CPU time = 125 ms,\r\n elapsed time = 80 ms.\r\n(3 rows affected)\r\nCompletion time: 2026-01-01';
    expect(parseStatistics(message)).toEqual({ io: [], warnings: [], times: [
      { start: 1, end: 2, kind: 'compile', cpu: 0, elapsed: 12 },
      { start: 3, end: 4, kind: 'execution', cpu: 125, elapsed: 80 },
    ] });
  });

  it('preserves separate execution and compilation blocks in nested or multi-statement messages', () => {
    const compile = 'SQL Server parse and compile time:\nCPU time = 1 ms, elapsed time = 2 ms.';
    const input = [compile, 'Table \'Worktable\'. Scan count 0, logical reads 0, physical reads 0, read-ahead reads 0.',
      execution, '(4 rows affected)', compile, execution, 'nested notice', execution].join('\n');
    const result = parseStatistics(input);
    expect(result.times.map(({ start, kind }) => [start, kind])).toEqual([
      [1, 'compile'], [4, 'execution'], [7, 'compile'], [9, 'execution'], [12, 'execution'],
    ]);
    expect(result.io.map(row => row.start)).toEqual([3]);
    expect(result.warnings).toEqual([{ code: 'other-line', count: 1, line: 11 }]);
  });

  it.each(['-1', '+1', '1.5', '1e10', 'NaN', String(maxCounter + 1), '9'.repeat(100_000)]
    .map(value => ({ label: value.length > 20 ? '100,000 digits' : value, value })))('rejects invalid CPU without losing elapsed ($label)', ({ value }) => {
    const parsed = parseStatistics('SQL Server Execution Times:\nCPU time = ' + value + ' ms, elapsed time = 0 ms.');
    expect(parsed.times[0]).toMatchObject({ cpu: null, elapsed: 0 });
    expect(parsed.warnings.map(item => item.code)).toEqual(['invalid-number', 'incomplete-time']);
  });

  it('rejects duplicates and orphaned values and accepts the exact upper bound', () => {
    const parsed = parseStatistics('CPU time = 928 ms.\nSQL Server Execution Times:\n' +
      'CPU time = 4 ms, CPU time = 4 ms, CPU time = 4 ms, elapsed time = ' + maxCounter + ' ms.');
    expect(parsed.times[0]).toMatchObject({ cpu: null, elapsed: maxCounter });
    expect(parsed.warnings).toEqual([
      { code: 'unmatched-time', line: 1, count: 1 },
      { code: 'duplicate-field', line: 2, count: 2 },
      { code: 'incomplete-time', line: 2, count: 1 },
    ]);
  });

  it('keeps missing, unsupported units and truncated endings visible', () => {
    const parsed = parseStatistics('SQL Server Execution Times:\n CPU time = 0 s, elapsed time = 9 ms');
    expect(parsed.times[0]).toMatchObject({ cpu: null, elapsed: 9 });
    expect(parsed.warnings.map(w => w.code)).toEqual(['unmatched-time', 'incomplete-time']);
    const noValues = parseStatistics('SQL Server Execution Times:').times[0];
    expect(noValues).toMatchObject({ cpu: null, elapsed: null });
  });
});

describe('SSMS STATISTICS IO', () => {
  it('extracts all official counters independently, with swapped order and wrapped lines', () => {
    const result = parseStatistics("Table 'SalesSample'. physical reads 0, logical reads 1200,\r\n" +
      'scan count 1, read-ahead reads 24, page server reads 3, page server read-ahead reads 5,\r\n' +
      'lob logical reads 4, lob physical reads 6, lob read-ahead reads 2, lob page server reads 7,\r\n' +
      'lob page server read-ahead reads 8.');
    expect(result).toEqual({ times: [], warnings: [], io: [{ start: 1, end: 4, table: 'SalesSample', kind: 'table',
      fields: { scans: 1, logical: 1200, physical: 0, readAhead: 24, pageServer: 3, pageServerAhead: 5,
        lobLogical: 4, lobPhysical: 6, lobAhead: 2, lobPageServer: 7, lobPageServerAhead: 8 } }] });
  });

  it('preserves repeated tables, Worktable, Workfile and an escaped apostrophe', () => {
    const line = (table: string, n: number) => "Table '" + table + "'. Scan count 0, logical reads " + n + ', physical reads 0, read-ahead reads 0.';
    const result = parseStatistics([line("Test''s", 10), line('Worktable', 11), line('Workfile', 12), line("Test''s", 14)].join('\n'));
    expect(result.io.map(row => [row.table, row.kind, row.fields.logical])).toEqual([
      ["Test's", 'table', 10], ['Worktable', 'Worktable', 11], ['Workfile', 'Workfile', 12], ["Test's", 'table', 14],
    ]);
  });

  it('warns about unknown, wrong, duplicate, missing, and truncated fields while preserving valid zero', () => {
    const result = parseStatistics("Table 'Synthetic'. logical reads 0,\nphysical reads -1, Page fault reads 100, Scan count 1, Scan count 2,\n" +
      "lob logical reads 0,\n" + execution);
    expect(result.io[0]).toMatchObject({ start: 1, end: 3, fields: { logical: 0, lobLogical: 0 } });
    expect(result.io[0].fields).not.toHaveProperty('physical');
    expect(result.io[0].fields).not.toHaveProperty('scans');
    expect(result.warnings.map(w => w.code)).toEqual(['invalid-number', 'unknown-field', 'duplicate-field', 'incomplete-io']);
    expect(result.times[0].start).toBe(4);
  });

  it('keeps object and hostile characters local and does not store unsupported output in warnings', () => {
    const result = parseStatistics("Table '<img src=x> [test](https://example.invalid)'. logical reads 5.\n" +
      "Object 'PRIVATE VERSION'. Tempdb versions read 100.\nSQL Server 실행 시간:");
    expect(result.io[0].table).toBe('<img src=x> [test](https://example.invalid)');
    expect(result.warnings.map(w => w.code)).toEqual(['incomplete-io', 'other-line']);
    expect(JSON.stringify(result.warnings)).not.toContain('PRIVATE');
  });

  it('never accepts a localized grouped number as its leading digits', () => {
    const result = parseStatistics("Table 'Synthetic'. Scan count 1, logical reads 1,234, physical reads 0, read-ahead reads 2.");
    expect(result.io[0].fields).toEqual({ scans: 1, physical: 0, readAhead: 2 });
    expect(result.warnings.map(item => item.code)).toContain('invalid-number');
  });
});

describe('SSMS input bounds and file decoding', () => {
  it('rejects over-limit bytes, excess blocks, NULs and corrupt encodings', async () => {
    expect(() => parseStatistics('한'.repeat(Math.ceil(maxMessageBytes / 3)))).toThrow(/2 MiB/);
    expect(() => parseStatistics((execution + '\n').repeat(maxRecords + 1))).toThrow(/4,096/);
    expect(() => parseStatistics(execution + '\0')).toThrow(/NUL/);
    await expect(readStatisticsFile(new Blob([new Uint8Array([0xc3, 0x28])]))).rejects.toThrow(/UTF-8/);
    await expect(readStatisticsFile(new Blob([new Uint8Array([65, 0, 66, 0])]))).rejects.toThrow(/UTF-16LE/);
    await expect(readStatisticsFile(new Blob([]))).rejects.toThrow(/2 MiB/);
    await expect(readStatisticsFile(new Blob([' '.repeat(maxMessageBytes + 1)]))).rejects.toThrow(/2 MiB/);
  });

  it('decodes UTF-8 with and without BOM and UTF-16LE with BOM', async () => {
    const input = "Table '합성'. logical reads 1.";
    await expect(readStatisticsFile(new Blob([input]))).resolves.toBe(input);
    await expect(readStatisticsFile(new Blob(['\uFEFF' + input]))).resolves.toBe(input);
    const utf16 = Uint8Array.from([255, 254, ...Array.from(input).flatMap(ch => [ch.charCodeAt(0) & 255, ch.charCodeAt(0) >> 8])]);
    await expect(readStatisticsFile(new Blob([utf16]))).resolves.toBe(input);
  });

  it('bounds long malformed rows and parses near-limit inputs without leaking records or diagnostics', () => {
    const long = execution + '\n' + "Table 'Bound'. " + ('   '.repeat(300_000)) + 'garbage'.repeat(80_000);
    const parsed = parseStatistics(long);
    expect(parsed.times).toHaveLength(1);
    expect(parsed.io[0].fields).toEqual({});
    expect(parsed.warnings.map(w => w.code)).toEqual(['unknown-field', 'incomplete-io']);
    expect(parseStatistics(execution.padEnd(maxMessageBytes, ' ')).times[0].elapsed).toBe(80);
  });
});
