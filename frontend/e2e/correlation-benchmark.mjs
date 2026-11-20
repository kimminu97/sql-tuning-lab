import { createServer } from 'vite';

const vite = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true, ws: false, watch: null } });
try {
  const { parseStatistics, maxMessageBytes } = await vite.ssrLoadModule('/src/statistics/ssmsParser.ts');
  const { summarizeWithLob } = await vite.ssrLoadModule('/src/statistics/ssmsMeasurements.ts');
  const { planEvidence, correlate, makeLink } = await vite.ssrLoadModule('/src/statistics/planStatistics.ts');
  const { emptyMeasurements } = await vite.ssrLoadModule('/src/report/measurements.ts');
  const { correlationBlocks } = await vite.ssrLoadModule('/src/report/planStatisticsReport.ts');
  const { toHtml, toMarkdown } = await vite.ssrLoadModule('/src/report/reportExport.ts');

  const makePlan = (count, category, cost) => {
    const operators = Array.from({ length: count }, (_, i) =>
      ({ operatorKey: 'op:' + i, category, counterCount: 0, logicalOp: category }));
    return planEvidence({}, { statementKey: 'statement:1', statementIndex: 1, id: 1, batch: 1, operators, warnings: [],
      estimatedCost: cost, missingIndexes: [] }, { planKey: 'plan:1', planIndex: 1, operatorKeys: operators.map(op => op.operatorKey) });
  };
  const time = 'SQL Server Execution Times:\nCPU time = 120 ms, elapsed time = 230 ms.\n';
  const io = "Table 'BenchmarkSynthetic'. Scan count 1, logical reads 400, physical reads 0, read-ahead reads 4, lob logical reads 3.\n";
  const candidates = [
    { label: 'one', text: time + io, runs: 1, plans: 1 },
    { label: '24-runs', text: time + io.repeat(180), runs: 24, plans: 500 },
    { label: 'exact-2-MiB', text: (time + io.repeat(1650)).padEnd(maxMessageBytes, ' '), runs: 1, plans: 500 },
  ];

  function measure(work, batch = 1) {
    work();
    const samples = Array.from({ length: 9 }, () => {
      const start = performance.now();
      for (let i = 0; i < batch; i++) work();
      return (performance.now() - start) / batch;
    }).sort((a, b) => a - b);
    return Number(samples[4].toFixed(3));
  }
  for (const item of candidates) {
    const parsed = parseStatistics(item.text);
    const entries = Array.from({ length: item.runs }, (_, index) => ({
      id: index + 1, parsed, confirmed: true, timeLine: 1, excluded: false,
      ioLines: new Set(parsed.io.map(row => row.start)),
    }));
    const rows = entries.map(entry => ({ ...entry, revision: {}, ioLines: [...entry.ioLines] }));
    const { summary, lob } = summarizeWithLob(entries);
    const measured = { summary: { source: 'ssms-selected', targetConfirmed: true, conditions: emptyMeasurements.conditions,
      sides: { before: summary, after: summary } }, lob: { before: lob, after: lob }, runs: { before: rows, after: rows } };
    const plans = { before: makePlan(item.plans, 'Index Scan', 2), after: makePlan(item.plans, 'Index Seek', 1) };
    const scope = {};
    const basis = { kind: 'actual', sameRun: false, includeOperator: false, note: '', capturedAt: '' };
    const links = { before: makeLink(plans.before, rows, scope, basis), after: makeLink(plans.after, rows, scope, basis) };
    const compare = () => correlate(plans, measured, links, scope);
    const model = compare();
    const report = () => {
      const document = { title: '합성 측정', authoredAt: '2026-01-01T00:00:00Z',
        sections: [{ title: '통합 분석', blocks: correlationBlocks(model) }] };
      toHtml(document);
      toMarkdown(document);
    };
    console.log(JSON.stringify({ case: item.label, bytes: Buffer.byteLength(item.text), runsPerSide: item.runs, nodesPerSide: item.plans,
      parseMs: measure(() => parseStatistics(item.text)), aggregateMs: measure(() => { summarizeWithLob(entries); summarizeWithLob(entries); }, 10),
      correlationMs: measure(compare, 50), reportMs: measure(report, 20) }));
  }
} finally {
  await vite.close();
}
