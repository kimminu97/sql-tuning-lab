import { createServer } from 'vite';

const vite = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true, ws: false, watch: null } });
try {
  const { parseStatistics } = await vite.ssrLoadModule('/src/statistics/ssmsParser.ts');
  const { summarizeRuns, ssmsRows } = await vite.ssrLoadModule('/src/statistics/ssmsMeasurements.ts');
  const { emptyMeasurements, evaluateMeasurements } = await vite.ssrLoadModule('/src/report/measurements.ts');
  const { buildReport } = await vite.ssrLoadModule('/src/report/reportDocument.ts');
  const { toMarkdown, toHtml } = await vite.ssrLoadModule('/src/report/reportExport.ts');
  const datasets = [
    { name: 'small', records: 1, spaces: 0, runs: 1 },
    { name: 'medium', records: 180, spaces: 0, runs: 3 },
    { name: 'large', records: 1650, spaces: 1100, runs: 3 },
  ];
  const time = 'SQL Server Execution Times:\nCPU time = 220 ms, elapsed time = 420 ms.';
  const line = "Table 'SyntheticBench'. Scan count 1, logical reads 1200, physical reads 0, read-ahead reads 3.\n";
  const draft = { title: '', purpose: '', authoredAt: '2026-01-01T00:00:00.000Z' };
  const sources = { analysis: null, plan: null, comparison: null };
  const observed = evaluateMeasurements(emptyMeasurements);

  function measure(work, repetitions, batch = 1) {
    work();
    const samples = Array.from({ length: repetitions }, () => {
      const started = performance.now();
      for (let index = 0; index < batch; index++) work();
      return (performance.now() - started) / batch;
    }).sort((a, b) => a - b);
    return Number(samples[Math.floor(samples.length / 2)].toFixed(3));
  }

  for (const { name, records, spaces, runs } of datasets) {
    const bytes = (line + (spaces ? ' '.repeat(spaces) + '\n' : '')).repeat(records) + time;
    const parseMs = measure(() => parseStatistics(bytes), 9);
    globalThis.gc?.();
    const base = process.memoryUsage().heapUsed;
    const parsed = parseStatistics(bytes);
    const ioLines = new Set(parsed.io.map(row => row.start));
    globalThis.gc?.();
    const heapKiB = Math.round((process.memoryUsage().heapUsed - base) / 1024);
    const entries = Array.from({ length: runs }, (_, i) =>
      ({ id: i + 1, parsed, timeLine: parsed.times[0].start, ioLines, confirmed: true, excluded: false }));
    const input = { before: entries, after: entries };
    const aggregateMs = measure(() => summarizeRuns(input), 9, 15);
    const summary = { source: 'ssms-selected', conditions: emptyMeasurements.conditions,
      targetConfirmed: true, sides: summarizeRuns(input) };
    const comparisonMs = measure(() => ssmsRows(summary), 9, 100);
    const reportMs = measure(() => {
      const report = buildReport(draft, sources, emptyMeasurements, observed, 'unlinked', {
        summary, association: 'unlinked', restored: false,
      });
      toMarkdown(report);
      toHtml(report);
    }, 9, 25);
    console.log(JSON.stringify({ name, bytes: Buffer.byteLength(bytes), records: records + 1, runsPerSide: runs,
      parseMs, aggregateMs, comparisonMs, reportMs, heapKiB: globalThis.gc ? heapKiB : null }));
  }
} finally {
  await vite.close();
}
