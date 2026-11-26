import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { Session } from 'node:inspector/promises';
import { createServer } from 'vite';
import { bottleneckScalePlan } from './bottleneck-workflow.mjs';
import { startStack } from './support.mjs';

const destination = process.argv[2];
if (!destination) throw new Error('Provide a local JSON output path.');

const median = numbers => Number([...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)].toFixed(3));
const fresh = statements => statements.map(statement => ({ ...statement }));

// Attribute elapsed profiler samples to the nearest relevant function on the JS stack.
function sampledMs(profile) {
  const parentById = new Map();
  for (const node of profile.nodes) for (const child of node.children ?? []) parentById.set(child, node.id);
  const frames = new Map(profile.nodes.map(node => [node.id, node.callFrame.functionName]));
  const totals = { operatorCandidate: 0, rankMetric: 0 };
  for (let index = 0; index < (profile.samples?.length ?? 0); index++) {
    let id = profile.samples[index];
    while (id !== undefined) {
      const name = frames.get(id);
      if (Object.hasOwn(totals, name)) {
        totals[name] += (profile.timeDeltas?.[index] ?? 0) / 1000;
        break;
      }
      id = parentById.get(id);
    }
  }
  return totals;
}

async function profileAnalysis(analyze, statements) {
  const inspector = new Session();
  inspector.connect();
  const rounds = 500;
  try {
    await inspector.post('Profiler.enable');
    await inspector.post('Profiler.setSamplingInterval', { interval: 100 });
    await inspector.post('Profiler.start');
    for (let iteration = 0; iteration < rounds; iteration++) fresh(statements).flatMap(analyze);
    const { profile } = await inspector.post('Profiler.stop');
    return { rounds, sampledAverageMs: Object.fromEntries(Object.entries(sampledMs(profile))
      .map(([name, total]) => [name, Number((total / rounds).toFixed(3))])) };
  } finally { inspector.disconnect(); }
}

const stack = await startStack();
let vite;
try {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' });
  const { bottleneckScopes, metrics } = await vite.ssrLoadModule('/src/bottleneckAnalysis.ts');
  const results = [];
  for (const [nodes, groups, kind] of [[10, 1, 'all'], [100, 5, 'all'], [500, 1, 'all'],
    [500, 10, 'all'], [501, 1, 'partial'], [500, 10, 'estimated']]) {
    const xml = bottleneckScalePlan(nodes, groups, kind);
    const api = [];
    let data;
    for (let iteration = 0; iteration < 13; iteration++) {
      const start = performance.now();
      const response = await fetch(new URL('/api/execution-plan/analyze', stack.api), {
        method: 'POST', headers: { 'Content-Type': 'application/xml' }, body: xml,
      });
      assert.equal(response.status, 200);
      data = await response.json();
      if (iteration >= 3) api.push(performance.now() - start);
    }
    assert.equal(data.statements.reduce((sum, statement) => sum + statement.operators.length, 0), nodes);
    const compute = [];
    let analyses;
    for (let iteration = 0; iteration < 60; iteration++) {
      const statements = fresh(data.statements);
      const start = performance.now();
      analyses = statements.flatMap(bottleneckScopes);
      if (iteration >= 10) compute.push(performance.now() - start);
    }
    assert.ok(analyses.some(analysis => analysis.operators > 0));
    const entry = { nodes, groups, kind,
      existingDiagnostics: data.statements.flatMap(statement => statement.diagnostics).length,
      candidates: analyses.reduce((sum, analysis) => sum + analysis.candidates.length, 0),
      comparable: Object.fromEntries(metrics.map(metric => [metric,
        analyses.reduce((sum, analysis) => sum + analysis.rankings[metric].rows.length, 0)])),
      apiMedianMs: median(api), candidatesAndRankingMedianMs: median(compute) };
    if (nodes === 500 && groups === 1) entry.profile = await profileAnalysis(bottleneckScopes, data.statements);
    results.push(entry);
  }
  assert.doesNotMatch(stack.apiLog(), /<ShowPlanXML|StatementText|ParameterCompiledValue=/i);
  await writeFile(destination, JSON.stringify({ node: process.version, chrome: stack.browser.version(), results }, null, 2));
} finally {
  try { await vite?.close(); } finally { await stack.stop(); }
}
