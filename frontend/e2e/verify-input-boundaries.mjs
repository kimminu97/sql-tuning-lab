import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { freemem } from 'node:os';
import { fixture, startStack } from './support.mjs';

const [dist, output] = process.argv.slice(2);
assert.ok(dist && output, 'Specify a Release frontend directory and a local JSON output file.');
const samples = [];
const fileLimit = 10 * 1024 * 1024;
const planPath = '/api/execution-plan/analyze';
const comparePath = '/api/execution-plan/compare';
const schemaPath = '/api/schema/import';
const validSql = 'SELECT 1;';
const validXml = (await readFile(fixture('estimated-2012.sqlplan'), 'utf8')).trimEnd();
const sizedXml = size => validXml + ' '.repeat(size - Buffer.byteLength(validXml));
const analysis = sql => JSON.stringify({ sql, dialect: 'tsql' });
const ddl = 'USE BoundaryLab; CREATE TABLE dbo.Synthetic(Id int NOT NULL);';
const catalog = (await readFile(new URL('../../backend/SqlTuningLab.Tests/Fixtures/Golden/schema-metadata.json', import.meta.url), 'utf8')).trimEnd();
const schema = (kind, text) => JSON.stringify({ kind, text });
const offsets = [-1, 0, 1];
const memoryFloor = 1536 * 1024 ** 2;
const stack = await startStack({ dist });

async function request(label, path, body, status, contentType = 'application/json') {
  assert.ok(freemem() >= memoryFloor, 'Stopped at the published system memory floor.');
  const start = performance.now();
  const response = await fetch(stack.api + path, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: contentType ? { 'Content-Type': contentType } : undefined, body,
  }).catch(error => { throw new Error(label + ' did not complete', { cause: error }); });
  const bytes = await response.arrayBuffer();
  samples.push({ label, status: response.status, responseBytes: bytes.byteLength, elapsedMs: Math.round(performance.now() - start) });
  assert.equal(response.status, status, label);
  return bytes;
}

function plans(before, after) {
  const files = new FormData();
  files.set('before', new Blob([before], { type: 'application/xml' }), 'before.sqlplan');
  files.set('after', new Blob([after], { type: 'application/xml' }), 'after.sqlplan');
  return files;
}

try {
  for (const offset of offsets) {
    const size = 200_000 + offset;
    const sql = (validSql + ' -- ').padEnd(size, '가');
    assert.equal(sql.length, size);
    await request('SQL UTF-16 units ' + size, '/api/analyze', analysis(sql), offset > 0 ? 413 : 200);
  }
  for (const offset of offsets) {
    const size = fileLimit + offset;
    const xml = sizedXml(size);
    assert.equal(Buffer.byteLength(xml), size);
    await request('Showplan XML bytes ' + size, planPath, xml, offset > 0 ? 413 : 200, 'application/xml');
  }
  await request('Two 10 MiB Showplan files', comparePath,
    plans(sizedXml(fileLimit), sizedXml(fileLimit)), 200, null);
  await request('Second Showplan file one byte beyond its limit', comparePath,
    plans(validXml, sizedXml(fileLimit + 1)), 413, null);
  const normalDdl = await request('Unpadded DDL', schemaPath, schema('ddl', ddl), 200);
  const objects = JSON.parse(new TextDecoder().decode(normalDdl)).snapshot.objects;
  assert.deepEqual(objects.map(({ database, schema, name }) => [database, schema, name]),
    [['BoundaryLab', 'dbo', 'Synthetic']]);
  for (const offset of offsets) {
    const size = 1_000_000 + offset;
    const result = await request('DDL UTF-16 units ' + size, schemaPath, schema('ddl', ddl.padEnd(size)), offset > 0 ? 413 : 200);
    if (offset <= 0) assert.deepEqual(result, normalDdl, 'Trailing DDL spaces preserve schema bytes.');
  }
  for (const offset of offsets) {
    const size = fileLimit + offset;
    const text = catalog + ' '.repeat(size - Buffer.byteLength(catalog));
    await request('Catalog UTF-8 bytes ' + size, schemaPath, schema('json', text), offset > 0 ? 413 : 200);
  }
  for (const offset of offsets) {
    const count = 2000 + offset;
    const text = 'USE BoundaryLab;\n' + Array.from({ length: count }, (_, n) =>
      'CREATE TABLE dbo.Synthetic' + n + '(Id int);').join('\n');
    await request('Schema object count ' + count, schemaPath, schema('ddl', text), offset > 0 ? 400 : 200);
  }
  await request('Normal SQL after boundary checks', '/api/analyze', analysis(validSql), 200);
} finally {
  await stack.stop();
  await writeFile(output, JSON.stringify({ chrome: stack.browser.version(), memoryFloor, samples }, null, 2), { flag: 'wx' });
}
