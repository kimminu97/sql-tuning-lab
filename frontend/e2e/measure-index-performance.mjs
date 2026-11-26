import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { Session } from 'node:inspector/promises';
import { createServer } from 'vite';
import { indexScalePlan } from './index-workflow.mjs';
import { startStack } from './support.mjs';

const destination = process.argv[2];
if (!destination) throw new Error('Provide a local JSON output path.');
const sink = values => {
  const order = values.toSorted((a, b) => a - b);
  return { min: +order[0].toFixed(3), median: +order[order.length >> 1].toFixed(3), max: +order.at(-1).toFixed(3) };
};
async function measure(warmup, rounds, work) {
  const durations = [];
  let result;
  for (let i = 0; i < warmup + rounds; i++) {
    const started = performance.now();
    result = await work();
    if (i >= warmup) durations.push(performance.now() - started);
  }
  return { timing: sink(durations), result };
}
async function profileIndexes(work) {
  const profiler = new Session();
  profiler.connect();
  const rounds = 400;
  try {
    await profiler.post('Profiler.enable');
    await profiler.post('Profiler.setSamplingInterval', { interval: 100 });
    await profiler.post('Profiler.start');
    for (let i = 0; i < rounds; i++) work();
    const { profile } = await profiler.post('Profiler.stop');
    const parents = new Map();
    for (const node of profile.nodes) for (const child of node.children ?? []) parents.set(child, node.id);
    const names = new Map(profile.nodes.map(node => [node.id, node.callFrame.functionName]));
    const elapsed = { fromProposal: 0, layout: 0, relationships: 0 };
    for (let i = 0; i < profile.samples.length; i++) {
      for (let id = profile.samples[i]; id !== undefined; id = parents.get(id)) {
        const name = names.get(id);
        if (Object.hasOwn(elapsed, name)) {
          elapsed[name] += (profile.timeDeltas[i] ?? 0) / 1000;
          break;
        }
      }
    }
    return { rounds, sampledMeanMs: Object.fromEntries(Object.entries(elapsed).map(([key, ms]) => [key, +(ms / rounds).toFixed(3)])) };
  } finally { profiler.disconnect(); }
}

const stack = await startStack();
let vite;
try {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'error' });
  const { analyzeIndexes } = await vite.ssrLoadModule('/src/indexAnalysis.ts');
  async function post(route, body, type) {
    const response = await fetch(new URL(route, stack.api), { method: 'POST', headers: { 'Content-Type': type }, body });
    assert.equal(response.status, 200);
    return response.json();
  }
  const output = { chrome: stack.browser.version(), node: process.version, warmup: 3, rounds: 15, results: [] };
  for (const [proposals, nodes, plans, spread] of [[10, 10, 1, false], [50, 100, 5, false], [100, 100, 5, true],
    [500, 500, 5, false], [500, 501, 1, true]]) {
    const xml = indexScalePlan(proposals, nodes, plans, spread);
    const { timing: api, result: data } = await measure(3, 15, () => post('/api/execution-plan/analyze', xml, 'application/xml'));
    const work = () => analyzeIndexes(data.statements.slice(), data.planInformation.build);
    const { timing: analysis, result: model } = await measure(3, 15, work);
    assert.equal(model.proposals.length, proposals);
    assert.equal(model.eligible, proposals);
    const source = model.proposals[0].raw;
    const input = JSON.stringify({ database: source.database, schema: source.schema, table: source.table,
      build: data.planInformation.build, columnGroups: source.review.columnGroups });
    const { timing: draft, result } = await measure(3, 15, () => post('/api/execution-plan/index-draft', input, 'application/json'));
    assert.match(result.sql, /CREATE NONCLUSTERED INDEX/);
    const row = { proposals, nodes, plans, spread, bytes: Buffer.byteLength(xml), targets: model.targets.size,
      compositions: model.compositions.size, relationships: model.relationshipTotal, unreviewedPairs: model.unreviewedPairs,
      access: model.access.length, eligible: model.eligible, api, analysis, draft };
    if (proposals === 500 && !spread) row.profile = await profileIndexes(work);
    output.results.push(row);
  }
  assert.doesNotMatch(stack.apiLog(), /<ShowPlanXML|SyntheticDb|CREATE NONCLUSTERED INDEX/i);
  await writeFile(destination, JSON.stringify(output, null, 2));
} finally {
  try { await vite?.close(); } finally { await stack.stop(); }
}
