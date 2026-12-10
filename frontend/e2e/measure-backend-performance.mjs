import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { cpus, platform, release, totalmem } from 'node:os';
import { once } from 'node:events';
import { join } from 'node:path';
import { createServer } from 'vite';
import { indexScalePlan } from './index-workflow.mjs';
import { planWithNodes } from './plan-diagnostics-workflow.mjs';
import { fixture, startStack, withPage } from './support.mjs';

const [beforePath, afterPath, outputPath] = process.argv.slice(2);
if (!beforePath || !outputPath) throw new Error('Usage: measure-backend-performance.mjs before.dll after.dll|- output.json');
const assemblies = afterPath === '-' ? [beforePath] : [beforePath, afterPath];
const warmups = Number(process.env.SQL_TUNING_BENCH_WARMUP ?? 4);
const rounds = Number(process.env.SQL_TUNING_BENCH_ROUNDS ?? 24);
const serverHeaders = /^([a-z-]+);dur=([\d.]+)$/;
assert.ok(Number.isSafeInteger(warmups) && warmups >= 0 && Number.isSafeInteger(rounds) && rounds > 0);

function distribution(data) {
  const values = [...data].sort((a, b) => a - b);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return { n: values.length, min: values[0], max: values.at(-1), mean,
    median: (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2,
    p95NearestRank: values[Math.ceil(values.length * .95) - 1],
    populationDeviation: Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length) };
}

async function runApi(path) {
  const processStart = performance.now();
  const child = spawn(process.env.SQL_TUNING_DOTNET || 'dotnet', [path, '--urls', 'http://127.0.0.1:0'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ASPNETCORE_ENVIRONMENT: 'Production', DOTNET_ENVIRONMENT: 'Production',
      Logging__LogLevel__Default: 'Warning', 'Logging__LogLevel__Microsoft.Hosting.Lifetime': 'Information' },
  });
  const done = once(child, 'exit');
  child.stderr.resume();
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await done;
  };
  try {
    const address = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Local benchmark API did not start.')), 12000);
      let buffer = '';
      child.stdout.on('data', chunk => {
        buffer = (buffer + chunk.toString()).slice(-2048);
        const match = buffer.match(/Now listening on: (http:\/\/127\.0\.0\.1:\d+)(?=\r|\n|\s|$)/);
        if (match) { clearTimeout(timeout); resolve(match[1]); }
      });
      child.once('error', error => { clearTimeout(timeout); reject(error); });
      child.once('exit', () => { clearTimeout(timeout); reject(new Error('Local benchmark API exited.')); });
    });
    return { address, launchMs: performance.now() - processStart, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const ddl = (count, width = 2) => 'USE Lab;\n' + Array.from({ length: count }, (_, i) =>
  'CREATE TABLE dbo.T' + i + '(Id int NOT NULL, Stamp datetime2 NOT NULL' +
  Array.from({ length: width - 2 }, (_, column) => ',K' + column + ' varchar(24) NULL').join('') + ');' +
  (width <= 2 ? '' : ' CREATE INDEX ix ON dbo.T' + i + '(Id) INCLUDE (Stamp,K0,K1);')).join('\n');
const selects = count => Array.from({ length: count }, (_, i) => 'SELECT * FROM dbo.T0 WHERE Id=' + i + ';').join('\n');
const predicate = 'YEAR(Stamp)=2026';
const sql = 'SELECT Id FROM dbo.T0 WHERE ' + predicate + ';';
const analyze = (text, expanded = false) => ({ sql: text, dialect: 'tsql', includeStructure: expanded, includeRewrites: expanded });
const procedure = process.env.SQL_TUNING_BENCH_PROCEDURE
  ? await readFile(process.env.SQL_TUNING_BENCH_PROCEDURE, 'utf8')
  : 'CREATE PROC dbo.P AS BEGIN\n' + Array.from({ length: 519 }, (_, i) =>
    'SELECT a.Id FROM dbo.T0 a JOIN dbo.T' + (i % 95 + 1) + ' b ON a.Id=b.Id;').join('\n') + '\nEND;';
const cases = [];
const add = (label, path, body, type = 'application/json', status = 200) => {
  const row = { label, path, body, type, status };
  cases.push(row);
  return row;
};
const setup = async host => {
  const source = (await request(host, { path: '/api/schema/import', type: 'application/json', status: 200,
    body: { kind: 'ddl', text: ddl(2000) } })).result.snapshot;
  assert.equal(source.objects.length, 2000);
  for (const size of [10, 100, 500, 1000, 2000]) {
    const snapshot = { ...source, objects: source.objects.slice(0, size) };
    const schema = { snapshot, database: 'Lab', defaultSchema: 'dbo', planConfirmed: true };
    add('schema-evaluate-' + size, '/api/schema/evaluate', { sql, schema });
    add('rewrite-' + size, '/api/analyze/rewrite', { ...analyze(sql), pattern: 'year-range',
      sourceStart: sql.indexOf(predicate), sourceLength: predicate.length, schema });
    if (size === 500 || size === 2000) {
      add('schema-ddl-' + size, '/api/schema/import', { kind: 'ddl', text: ddl(size) });
      add('schema-json-' + size, '/api/schema/import', { kind: 'json', text: JSON.stringify({ ...snapshot, sourceKind: 'catalog' }) });
    }
    if (size === 2000) {
      const proposal = { database: '[Lab]', schema: '[dbo]', table: '[T0]', build: '16.0.1000.6',
        columnGroups: [{ usage: 'EQUALITY', columns: [{ name: '[Id]', columnId: null }] }] };
      add('index-draft-schema-2000', '/api/schema/index', { schema, generate: true, proposal });
      const devices = snapshot.objects[0].columns.map(column => column.name);
      const indexes = Array.from({ length: 500 }, (_, i) => ({
        name: 'IX' + i, indexId: i + 1, kind: 'nonclustered', unique: false, primaryKey: false, uniqueConstraint: false,
        filtered: false, filter: null, disabled: false, hypothetical: false, columns: [
          { name: devices[0], keyOrdinal: 1, descending: false, included: false },
          { name: devices[1], keyOrdinal: 0, descending: null, included: true }],
      }));
      const indexed = { ...schema, snapshot: { ...snapshot, objects: [{ ...snapshot.objects[0], indexes }] } };
      add('existing-indexes-500', '/api/schema/existing-indexes', { schema: indexed, objectIndex: 0 });
      const reviewed = { ...schema, snapshot: { ...snapshot, objects: [...indexed.snapshot.objects, ...snapshot.objects.slice(1)] } };
      add('index-summary-500-same', '/api/schema/index-summary', { schema: reviewed, proposals: Array(500).fill(proposal) });
      add('index-summary-501-spread', '/api/schema/index-summary', { schema: reviewed,
        proposals: Array.from({ length: 501 }, (_, i) => ({ ...proposal, table: '[T' + i + ']' })) });

      for (const [pattern, predicate] of [
        ['not-in-exists', 't.Id NOT IN (SELECT u.Id FROM dbo.T1 AS u)'],
        ['or-in', 't.Id=1 OR t.Id=2 OR t.Id=3'],
        ['isnull-int', 'ISNULL(t.Id,0)=0'],
        ['optional-null', '@p IS NULL OR t.Id=@p'],
      ]) {
        const text = 'SELECT t.Id FROM dbo.T0 AS t WHERE ' + predicate + ';';
        const analyzed = await request(host, { path: '/api/analyze', type: 'application/json', status: 200, body: analyze(text, true) });
        const rewrite = analyzed.result.rewrites.find(item => item.pattern === pattern && item.state === 'eligible');
        assert.ok(rewrite?.range, pattern);
        const { sourceStart, sourceLength } = rewrite.range;
        add('rewrite-2000-' + pattern, '/api/analyze/rewrite', { ...analyze(text), pattern, sourceStart, sourceLength, schema })
          .check = result => assert.equal(result.validation, 'passed', pattern);
      }
    }
  }
  const wide = await request(host, { path: '/api/schema/import', type: 'application/json', status: 200,
    body: { kind: 'ddl', text: ddl(500, 18) } });
  add('schema-evaluate-500-wide', '/api/schema/evaluate',
    { sql, schema: { snapshot: wide.result.snapshot, database: 'Lab', defaultSchema: 'dbo', planConfirmed: false } });
  add('sql-small', '/api/analyze', analyze(sql));
  add('sql-100', '/api/analyze', analyze(selects(100)));
  const joinSql = "SELECT DISTINCT a.* FROM dbo.T0 a JOIN dbo.T1 b ON CONVERT(varchar(20),a.Id)=b.Id " +
    "WHERE YEAR(a.Stamp)=2026 AND b.X LIKE '%term' AND (a.Id=1 OR a.Id=2 OR a.Id=3) " +
    "AND a.Id NOT IN (SELECT Id FROM dbo.T2) AND ISNULL(b.K,0)=0 AND a.Id+1=7 AND (@id IS NULL OR a.Id=@id);";
  add('sql-joins-100', '/api/analyze', analyze(Array(100).fill(joinSql).join('\n'), true));
  add('sql-500', '/api/analyze', analyze(selects(500)));
  add('sql-dense-1088', '/api/analyze', analyze(selects(1088)));
  add('sql-dense-1088-expanded', '/api/analyze', analyze(selects(1088), true));
  add('procedure-expanded', '/api/analyze', analyze(procedure, true));
  for (const size of [10, 100, 500, 501]) {
    add('showplan-' + size, '/api/execution-plan/analyze', planWithNodes(size, size === 500 ? 'many' : 'none'), 'application/xml');
    add('indexes-' + size, '/api/execution-plan/analyze', indexScalePlan(size, size, 1, size !== 500), 'application/xml');
  }
  const dense = planWithNodes(500, 'many');
  for (const name of ['runtime-2022', 'final-scope-2022', 'advanced-before-2022']) {
    add('showplan-' + name, '/api/execution-plan/analyze', await readFile(fixture(name + '.sqlplan'), 'utf8'), 'application/xml');
  }
  add('plan-objects-500', '/api/schema/plan-objects', dense, 'application/xml');
  add('showplan-near-10-mib', '/api/execution-plan/analyze', '<!--' + 'x'.repeat(9_500_000) + '-->' + planWithNodes(10, 'all'), 'application/xml');
  for (const size of [10, 500]) {
    const boundary = 'sql-tuning-benchmark';
    const part = (side, data) => '--' + boundary + '\r\nContent-Disposition: form-data; name="' + side +
      '"; filename="' + side + '.sqlplan"\r\nContent-Type: application/xml\r\n\r\n' + data + '\r\n';
    const before = planWithNodes(size, 'none');
    const compare = (label, after) => add(label, '/api/execution-plan/compare',
      part('before', before) + part('after', after) + '--' + boundary + '--\r\n', 'multipart/form-data; boundary=' + boundary);
    compare('compare-' + size, before);
    if (size === 500) compare('compare-500-changed', dense);
  }
  add('invalid-json-duplicate', '/api/analyze/rewrite', '{"sql":"SELECT 1","sql":"SELECT 2"}', 'application/json', 400);
};

async function request(host, row) {
  const started = performance.now();
  const body = typeof row.body === 'string' ? row.body : JSON.stringify(row.body);
  const encoded = performance.now();
  const response = await fetch(host + row.path, { method: 'POST', headers: { 'Content-Type': row.type,
    'Accept-Encoding': 'identity' }, body, signal: AbortSignal.timeout(30000) });
  const headers = performance.now();
  assert.equal(response.status, row.status, row.label ?? row.path);
  const bytes = Buffer.from(await response.arrayBuffer());
  const received = performance.now();
  const result = JSON.parse(bytes.toString());
  const parsing = performance.now() - received;
  const timings = Object.fromEntries((response.headers.get('Server-Timing') ?? '').split(',').flatMap(part => {
    const match = serverHeaders.exec(part.trim());
    return match ? [['server-' + match[1], Number(match[2])]] : [];
  }));
  return { result, hash: hash(bytes), requestBytes: Buffer.byteLength(body), responseBytes: bytes.length,
    contentEncoding: response.headers.get('Content-Encoding'),
    sample: { encode: encoded - started, headers: headers - encoded, receive: received - headers,
      parse: parsing, total: received + parsing - started, ...timings } };
}

const servers = [];
const results = [];
try {
  for (const assembly of assemblies) servers.push(await runApi(assembly));
  const cold = [];
  for (const server of servers) {
    const { sample } = await request(server.address,
      { path: '/api/analyze', status: 200, type: 'application/json', body: analyze(sql) });
    cold.push({ launchMs: server.launchMs, firstSqlRequest: sample });
  }
  await setup(servers[0].address);
  const filters = new RegExp(process.env.SQL_TUNING_BENCH_CASES ?? '.');
  const selected = cases.filter(item => filters.test(item.label));
  const fixtureDirectory = process.env.SQL_TUNING_BENCH_FIXTURES;
  if (fixtureDirectory) {
    await mkdir(fixtureDirectory, { recursive: true });
    await Promise.all(selected.map(row => writeFile(join(fixtureDirectory, row.label),
      typeof row.body === 'string' ? row.body : JSON.stringify(row.body))));
  }
  for (const row of selected) {
    const samples = servers.map(() => []);
    const fingerprints = servers.map(() => null);
    let components;
    let counts;
    for (let i = 0; i < warmups + rounds; i++) {
      for (let offset = 0; offset < servers.length; offset++) {
        const index = (i + offset) % servers.length;
        const measured = await request(servers[index].address, row);
        const { hash, requestBytes, responseBytes, contentEncoding, result } = measured;
        row.check?.(result);
        components ??= Object.fromEntries(Object.entries(result)
          .map(([key, value]) => [key, Buffer.byteLength(JSON.stringify(value))]));
        if (/^(existing-indexes|index-summary)-/.test(row.label)) {
          counts ??= Object.fromEntries(Object.entries(result).filter(([, value]) => Number.isSafeInteger(value)));
        }
        const fingerprint = { hash, requestBytes, responseBytes, contentEncoding };
        if (fingerprints[index] !== null) assert.deepEqual(fingerprint, fingerprints[index], row.label);
        fingerprints[index] = fingerprint;
        if (i >= warmups) samples[index].push(measured.sample);
      }
    }
    for (const fingerprint of fingerprints) assert.deepEqual(fingerprint, fingerprints[0], row.label);
    const statistics = samples.map(group => Object.fromEntries(Object.keys(group[0])
      .map(key => [key, distribution(group.map(sample => sample[key]))])));
    results.push({ label: row.label, ...fingerprints[0], components, counts, statistics, samples });
    console.log(row.label, statistics.map(side => side.total.median.toFixed(2)).join(' / ') + ' ms');
  }
  const info = { os: platform() + ' ' + release(), cpu: cpus()[0].model, logicalCores: cpus().length,
    bytesMemory: totalmem(), node: process.version, warmups, rounds, cold, results };
  if (process.env.SQL_TUNING_BENCH_INDEX_MODEL === '1') {
    const vite = await createServer({ configFile: false, server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
    try {
      const { analyzeIndexes } = await vite.ssrLoadModule('/src/indexAnalysis.ts');
      info.indexModel = [];
      for (const row of selected.filter(item => item.label.startsWith('indexes-'))) {
        const { result } = await request(servers.at(-1).address, row);
        const elapsed = [];
        let counts;
        for (let i = 0; i < warmups + rounds; i++) {
          // Give each invocation a new array identity so the preexisting model cache cannot answer it.
          const statements = [...result.statements];
          const start = performance.now();
          const model = analyzeIndexes(statements, result.planInformation.build);
          const ms = performance.now() - start;
          if (i >= warmups) elapsed.push(ms);
          const current = { possible: model.possiblePairs, reviewed: model.reviewedPairs, ineligible: model.ineligiblePairs,
            unreviewed: model.unreviewedPairs, relationships: model.relationshipTotal };
          if (counts) assert.deepEqual(current, counts);
          counts = current;
        }
        info.indexModel.push({ label: row.label, counts, statistics: distribution(elapsed), samples: elapsed });
      }
    } finally { await vite.close(); }
  }
  await writeFile(outputPath, JSON.stringify(info, null, 2));
  if (process.env.SQL_TUNING_BENCH_BROWSER === '1') {
    const browser = [];
    for (const assembly of assemblies) {
      process.env.SQL_TUNING_E2E_API_DLL = assembly;
      const stack = await startStack();
      try {
        browser.push(await withPage(stack, async page => {
          const targets = cases.filter(item => ['sql-dense-1088-expanded', 'showplan-500', 'schema-evaluate-2000', 'rewrite-2000'].includes(item.label));
          const samples = await page.evaluate(async ({ targets, rounds, warmups }) => {
            const tests = [];
            for (const row of targets) {
              const observations = [];
              for (let i = 0; i < rounds + warmups; i++) {
                const start = performance.now();
                const body = typeof row.body === 'string' ? row.body : JSON.stringify(row.body);
                const encoded = performance.now();
                const response = await fetch(row.path, { method: 'POST', headers: { 'Content-Type': row.type }, body });
                const headers = performance.now();
                if (response.status !== row.status) throw new Error('Unexpected browser status.');
                const text = await response.text();
                const received = performance.now();
                JSON.parse(text);
                const parsed = performance.now();
                await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
                const resource = performance.getEntriesByName(response.url, 'resource').at(-1);
                if (i >= warmups) observations.push({ encode: encoded - start, headers: headers - encoded,
                  receive: received - headers, parse: parsed - received, paintOpportunity: performance.now() - parsed,
                  protocol: resource?.nextHopProtocol, connect: resource && resource.connectEnd - resource.connectStart,
                  transferSize: resource?.transferSize, encodedBodySize: resource?.encodedBodySize,
                  decodedBodySize: resource?.decodedBodySize,
                  requestBytes: new TextEncoder().encode(body).byteLength, responseBytes: new TextEncoder().encode(text).byteLength });
              }
              tests.push({ label: row.label, observations });
            }
            return tests;
          }, { targets, rounds, warmups });
          return { chrome: stack.browser.version(), samples };
        }));
      } finally { await stack.stop(); }
    }
    await writeFile(outputPath, JSON.stringify({ ...info, browser }, null, 2));
  }
} finally {
  await Promise.all(servers.map(server => server.stop()));
}
