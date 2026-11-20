import { describe, expect, it } from 'vitest';
import { emptyMeasurements } from '../report/measurements';
import { buildReport } from '../report/reportDocument';
import { toHtml, toMarkdown } from '../report/reportExport';
import { makeProject, restoreDraft, validateProject } from '../project/localProject';
import { maxCounter, parseStatistics } from './ssmsParser';
import { comparisonStatus, ssmsRows, summarizeRuns, summarizeSamples, type MeasurementRun, type SsmsSummary } from './ssmsMeasurements';

const time = (cpu: number, elapsed?: number) => 'SQL Server Execution Times:\nCPU time = ' + cpu + ' ms' +
  (elapsed === undefined ? '.' : ', elapsed time = ' + elapsed + ' ms.');
const io = (logical: number, physical: number | null) => "Table 'SECRET_TABLE_[link](https://example.invalid)'. Scan count 2, logical reads " +
  logical + (physical === null ? '' : ', physical reads ' + physical) + ', read-ahead reads 15, lob logical reads 1000.';
const run = (id: number, message: string, patches: Partial<MeasurementRun> = {}): MeasurementRun => {
  const parsed = parseStatistics(message);
  return { id, parsed, timeLine: parsed.times.find(row => row.kind === 'execution')?.start ?? null,
    ioLines: new Set(parsed.io.map(row => row.start)), confirmed: true, excluded: false, ...patches };
};
const example = () => {
  const before = [
    run(1, [time(240, 400), io(230, 0), io(10, 0)].join('\n')),
    run(2, [time(300, 440), io(280, null)].join('\n')),
    run(3, time(100_000, 200_000), { excluded: true }),
  ];
  const after = [run(1, [time(90, 105), io(60, 4)].join('\n'))];
  const summary: SsmsSummary = { source: 'ssms-selected', targetConfirmed: true,
    conditions: emptyMeasurements.conditions, sides: summarizeRuns({ before, after }) };
  return { before, after, summary };
};

describe('SSMS samples and comparison', () => {
  it.each([
    { samples: [], expected: { n: 0, median: null, min: null, max: null } },
    { samples: [0], expected: { n: 1, median: 0, min: 0, max: 0 } },
    { samples: [3, 0], expected: { n: 2, median: 1.5, min: 0, max: 3 } },
    { samples: [10_000, 5, 1], expected: { n: 3, median: 5, min: 1, max: 10_000 } },
    { samples: [maxCounter - 1, maxCounter], expected: { n: 2, median: maxCounter - 0.5, min: maxCounter - 1, max: maxCounter } },
  ])('computes an independent median and range for $expected.n samples', ({ samples, expected }) => {
    expect(summarizeSamples(samples)).toEqual(expected);
  });

  it('uses each confirmed metric independently and re-includes an excluded extreme only when selected', () => {
    const { before, after, summary } = example();
    expect(summary.sides.before.metrics).toEqual({
      elapsed: { n: 2, median: 420, min: 400, max: 440 },
      cpu: { n: 2, median: 270, min: 240, max: 300 },
      logical: { n: 2, median: 260, min: 240, max: 280 },
      physical: { n: 1, median: 0, min: 0, max: 0 },
    });
    expect(ssmsRows(summary).map(row => [row.key, row.delta, row.rate])).toEqual([
      ['elapsed', -315, '감소 75%'], ['cpu', -180, '감소 66.6666666667%'],
      ['logical', -200, '감소 76.9230769231%'], ['physical', 4, '보류 · 전 값 0'],
    ]);
    const included = summarizeRuns({ before: before.map(row => ({ ...row, excluded: false })), after });
    expect(included.before.metrics.elapsed).toEqual({ n: 3, median: 440, min: 400, max: 200_000 });
  });

  it('does not pair multiple TIME blocks, use compilation time, impute missing IO or overflow totals', () => {
    const message = [
      'SQL Server parse and compile time: CPU time = 404 ms, elapsed time = 999 ms.',
      time(11, 22), time(55), io(maxCounter, 0), io(1, null),
    ].join('\n');
    const before = [run(1, message, { timeLine: 4 }), run(2, message, { timeLine: 1, ioLines: new Set(), confirmed: false })];
    const summary = summarizeRuns({ before, after: [] });
    expect(summary.before.metrics).toEqual({
      elapsed: { n: 0, median: null, min: null, max: null },
      cpu: { n: 1, median: 55, min: 55, max: 55 },
      logical: { n: 0, median: null, min: null, max: null },
      physical: { n: 0, median: null, min: null, max: null },
    });
    expect(summary.before.runs.map(row => row.state)).toEqual(['chosen', 'pending']);
  });

  it('holds uncertain targets and absent measures, exposes condition differences without implying causality', () => {
    const { before, summary } = example();
    const held = { ...summary, targetConfirmed: false };
    expect(comparisonStatus(held)).toContain('측정 대상 불확실');
    expect(ssmsRows(held).every(row => row.delta === null)).toBe(true);
    expect(comparisonStatus(summary)).toContain('조건 검증 부족');
    const different: SsmsSummary = { ...summary, conditions: { ...summary.conditions, method: 'different' } };
    expect(comparisonStatus(different)).toContain('서로 다른 측정 조건');
    expect(ssmsRows(different)[0].delta).toBe(-315);
    expect(comparisonStatus({ ...summary, sides: summarizeRuns({ before, after: [] }) })).toContain('비교 보류');
  });
});

describe('SSMS data and report boundary', () => {
  const identity = { projectId: '12345678-1234-4567-89ab-123456789abc', createdAt: '2026-01-01T00:00:00.000Z' };
  const draft = { title: '합성 보고서', purpose: '', memo: '직접 작성 메모', measurements: emptyMeasurements };
  const observed = { invalid: false, hasValues: false, repetitions: { value: null }, rows: [] };
  const sources = { analysis: null, plan: null, comparison: null };

  it('keeps V1 until a verified SSMS selection is made and roundtrips a safe V2 summary', () => {
    const original = validateProject(makeProject(draft, identity, null, identity.createdAt));
    expect(original.schemaVersion).toBe(1);
    expect(restoreDraft(original).ssms).toBeUndefined();
    const updated = makeProject({ ...restoreDraft(original), ssms: example().summary }, original, null, identity.createdAt);
    const serialized = JSON.stringify(updated);
    const restored = restoreDraft(validateProject(JSON.parse(serialized)));
    expect(updated.schemaVersion).toBe(2);
    expect(restored.ssms?.sides.before.metrics.elapsed.median).toBe(420);
    expect(restored.memo).toBe('직접 작성 메모');
    expect(serialized).not.toMatch(/SECRET_TABLE|Execution Times|lodash|https:/);
  });

  it('rejects unsupported versions, unknown secret fields, impossible counts and inconsistent values', () => {
    const good = () => makeProject({ ...draft, ssms: structuredClone(example().summary) }, identity, null, identity.createdAt);
    const extra = good();
    Object.assign(extra.content.ssms!, { raw: 'PRIVATE_MESSAGE' });
    expect(() => validateProject(extra)).toThrow(/속성/);
    const count = good();
    count.content.ssms!.sides.before.metrics.elapsed.n = 3;
    expect(() => validateProject(count)).toThrow();
    const value = good();
    value.content.ssms!.sides.before.metrics.elapsed.median = 426;
    expect(() => validateProject(value)).toThrow();
    expect(() => validateProject({ ...good(), schemaVersion: 3 })).toThrow(/버전/);
  });

  it('labels source and restoration in both formats and omits object names and raw text', () => {
    const report = buildReport({ ...draft, authoredAt: identity.createdAt }, sources, emptyMeasurements, observed,
      'unlinked', { summary: example().summary, association: 'reconnect', restored: true });
    expect(report.sections.map(section => section.title)).toContain('이전 SSMS 측정 기록 · 프로젝트에서 복원됨');
    const markdown = toMarkdown(report);
    expect(markdown).toContain('\n| --- | --- | --- | --- | --- |\n');
    for (const rendered of [toHtml(report), markdown.replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))]) {
      expect(rendered).toContain('SSMS STATISTICS IO/TIME');
      expect(rendered).toContain('-315');
      expect(rendered).toContain('감소 75%');
      expect(rendered).toContain('집계 제외');
      expect(rendered).not.toMatch(/SECRET_TABLE|Execution Times|example.invalid/);
    }
  });
});
