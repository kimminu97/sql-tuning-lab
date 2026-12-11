import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { freemem } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const [assembly, hook, fixtures, output, mode = 'natural', count = '50'] = process.argv.slice(2);
const rounds = Number(count);
assert.ok(assembly && hook && fixtures && output && ['natural', 'diagnostic'].includes(mode));
assert.ok(Number.isSafeInteger(rounds) && rounds > 0 && rounds <= 100);
const json = 'application/json';
const xml = 'application/xml';
const comparison = 'multipart/form-data; boundary=sql-tuning-benchmark';
const plan = '/api/execution-plan/analyze';
const analyze = '/api/analyze';
const cases = [
  ['sql-small', analyze], ['sql-dense-1088-expanded', analyze], ['procedure-expanded', analyze],
  ['showplan-500', plan, xml], ['showplan-near-10-mib', plan, xml],
  ['compare-500', '/api/execution-plan/compare', comparison],
  ['schema-ddl-2000', '/api/schema/import'], ['schema-json-2000', '/api/schema/import'],
  ['schema-evaluate-2000', '/api/schema/evaluate'], ['schema-evaluate-500-wide', '/api/schema/evaluate'],
  ['rewrite-2000', '/api/analyze/rewrite'], ['index-draft-schema-2000', '/api/schema/index'],
  ['index-summary-500-same', '/api/schema/index-summary'], ['index-summary-501-spread', '/api/schema/index-summary'],
  ['invalid-json-duplicate', '/api/analyze/rewrite', json, 400],
];
const inputs = new Map(await Promise.all(cases.map(async row => [row[0], await readFile(join(fixtures, row[0]))])));
const large = inputs.get('showplan-near-10-mib');
const part = side => Buffer.from('--sql-tuning-benchmark\r\nContent-Disposition: form-data; name="' + side +
  '"; filename="' + side + '.sqlplan"\r\nContent-Type: application/xml\r\n\r\n');
const largePair = Buffer.concat([part('before'), large, Buffer.from('\r\n'), part('after'), large,
  Buffer.from('\r\n--sql-tuning-benchmark--\r\n')]);
const bad = Buffer.from(large.subarray(0, large.length - 3));
const oversized = Buffer.alloc(10 * 1024 * 1024 + 1, 32);
const samplesFile = resolve(output + '.jsonl');
await assert.rejects(stat(samplesFile), { code: 'ENOENT' });
await assert.rejects(stat(output), { code: 'ENOENT' });
const observations = { mode, rounds, intervalMs: 100, warmups: 2, cases: {}, cycle: [], checkpoints: [], cancelled: 0,
  started: new Date().toISOString(), process: {}, stopped: {}, limit: { availableSystemMiB: 1536, workingSetMiB: 2048 } };
const child = spawn(process.env.SQL_TUNING_DOTNET || 'dotnet', [resolve(assembly), '--urls', 'http://127.0.0.1:0'], {
  windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, ASPNETCORE_ENVIRONMENT: 'Production', Logging__LogLevel__Default: 'Warning',
    'Logging__LogLevel__Microsoft.Hosting.Lifetime': 'Information', DOTNET_STARTUP_HOOKS: resolve(hook),
    SQL_TUNING_MEMORY_SAMPLES: samplesFile, SQL_TUNING_MEMORY_DIAGNOSTIC: mode === 'diagnostic' ? '1' : '0' },
});
let port;
let pending;
let hostStopped = false;
let stderrBytes = 0;
child.stdin.on('error', () => {});
child.stderr.on('data', data => { stderrBytes += data.length; });
const exited = once(child, 'close');
exited.catch(() => {});
const lines = createInterface({ input: child.stdout });
lines.on('line', line => {
  const match = /Now listening on: http:\/\/127\.0\.0\.1:(\d+)/.exec(line);
  if (match) port = Number(match[1]);
  if (line === 'memory-probe-stopped') hostStopped = true;
  if (line.startsWith('memory-probe ') && pending) {
    const result = pending;
    pending = undefined;
    try { result.resolve(JSON.parse(line.slice('memory-probe '.length))); }
    catch (error) { result.reject(error); }
  }
});

async function sample(command = 'sample') {
  assert.ok(!pending);
  const result = Promise.withResolvers();
  pending = result;
  const timeout = setTimeout(() => result.reject(new Error('Memory probe did not answer.')), 12000);
  try {
    child.stdin.write(command + '\n');
    return await result.promise;
  } finally {
    clearTimeout(timeout);
    pending = undefined;
  }
}

async function send([name, path, type = json, expected = 200], body = inputs.get(name)) {
  const from = await sample();
  const begin = performance.now();
  const response = await fetch('http://127.0.0.1:' + port + path, {
    method: 'POST', headers: { 'content-type': type }, body, signal: AbortSignal.timeout(30000),
  });
  const headers = performance.now() - begin;
  const bytes = Buffer.from(await response.arrayBuffer());
  const elapsed = performance.now() - begin;
  assert.equal(response.status, expected, name);
  const fingerprint = createHash('sha256').update(bytes).digest('hex');
  const same = observations.cases[name]?.[0];
  if (same) assert.equal(fingerprint, same.fingerprint, name);
  const to = await sample();
  const availableBytes = freemem();
  if (availableBytes < observations.limit.availableSystemMiB * 1024 ** 2 ||
      to.workingSet > observations.limit.workingSetMiB * 1024 ** 2) {
    observations.limitSample = { availableBytes, workingSetBytes: to.workingSet, request: name };
    throw new Error('Stopped at the process or system memory limit.');
  }
  (observations.cases[name] ??= []).push({ status: expected, fingerprint, requestBytes: body.length,
    responseBytes: bytes.length, elapsed, headers, from, to, allocatedDelta: to.allocated - from.allocated });
}

async function cancelUpload() {
  const req = request('http://127.0.0.1:' + port + plan, { method: 'POST',
    headers: { 'content-type': xml, 'content-length': large.length } });
  req.on('error', () => {});
  const closed = new Promise(done => req.once('close', done));
  req.write(large.subarray(0, 64 * 1024));
  await delay(25);
  req.destroy();
  await closed;
  observations.cancelled++;
}

async function checkpoint(cycle) {
  await delay(350);
  const natural = await sample();
  const afterGc = mode === 'diagnostic' ? await sample('gc') : undefined;
  observations.checkpoints.push({ cycle, natural, afterGc });
}

try {
  for (let i = 0; !port && i < 120; i++) {
    if (child.exitCode !== null) throw new Error('The diagnostic API exited before opening its listener.');
    await delay(100);
  }
  assert.ok(port, 'The diagnostic API must listen on loopback.');
  observations.process = { pid: child.pid, parent: process.pid, port };
  for (let i = 0; i < 2; i++) for (const row of cases) await send(row);
  await checkpoint(0);
  for (let cycle = 1; cycle <= rounds; cycle++) {
    const begin = performance.now();
    for (const row of cases) {
      if (row[0] !== 'showplan-near-10-mib' || cycle % 2 === 1) await send(row);
      else {
        const body = Buffer.from(large);
        assert.equal(body.subarray(0, 4).toString(), '<!--');
        body[4] = 65 + cycle % 26;
        await send(['large-xml-varied', plan, xml], body);
      }
    }
    if (cycle % 5 === 0 || cycle === rounds) {
      await send(['compare-near-10-mib', '/api/execution-plan/compare', comparison], largePair);
      await send(['malformed-large-xml', plan, xml, 400], bad);
      await send(['oversized-xml', plan, xml, 413], oversized);
      await cancelUpload();
      await send(['showplan-small', plan, xml], inputs.get('showplan-500'));
      await send(['sql-small', analyze]);
    }
    observations.cycle.push({ cycle, elapsed: performance.now() - begin, usage: await sample() });
    if ([10, 25, 50].includes(cycle) || cycle === rounds) {
      await checkpoint(cycle);
      console.log(mode, 'cycles', cycle, 'of', rounds);
    }
  }
  await delay(2500);
  await checkpoint('idle');
} catch (error) {
  observations.failure = error.message;
  throw error;
} finally {
  if (child.exitCode === null) {
    child.stdin.write('stop\n');
    const finished = await Promise.race([exited, delay(5000, null, { ref: false })]).catch(() => null);
    if (!finished && child.exitCode === null) child.kill();
  }
  const exit = await exited.catch(() => null);
  const stopped = !port || await fetch('http://127.0.0.1:' + port, { signal: AbortSignal.timeout(1000) })
    .then(() => false, error => error.cause?.code === 'ECONNREFUSED');
  observations.stopped = { hostStopped, exit, portReleased: stopped, stderrBytes };
  observations.ended = new Date().toISOString();
  await writeFile(output, JSON.stringify(observations, null, 2), { flag: 'wx' });
  if (!observations.failure) {
    assert.equal(hostStopped, true, 'The owned host must complete graceful shutdown.');
    assert.equal(stopped, true, 'The owned loopback port must be released.');
  }
}
