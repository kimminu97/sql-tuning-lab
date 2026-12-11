import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { after, before, test } from 'node:test';
import { startStack, withPage } from './support.mjs';

const run = promisify(execFile);
const executable = process.env.SQL_TUNING_E2E_WINDOWS_EXE;
assert.ok(executable && process.platform === 'win32', 'Set SQL_TUNING_E2E_WINDOWS_EXE to the packaged Windows app.');
const analyzePath = '/api/analyze';
const json = { 'Content-Type': 'application/json' };
const sample = JSON.stringify({ sql: 'SELECT * FROM dbo.PackageSynthetic', dialect: 'tsql' });

function send(address, path, options = {}) {
  return new Promise((done, fail) => {
    const req = request(new URL(path, address), { method: options.method, headers: options.headers }, response => {
      const text = [];
      response.on('data', value => text.push(value));
      response.on('error', fail);
      response.on('end', () => done({ status: response.statusCode, headers: response.headers,
        body: Buffer.concat(text).toString() }));
    });
    req.setTimeout(5000, () => req.destroy(new Error('Local HTTP response timed out.')));
    req.on('error', fail);
    req.end(options.body);
  });
}

let occupied;
let app;
before(async () => {
  occupied = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<!doctype html><title>Separate local origin</title>');
  }).listen(0, '127.0.0.1');
  await new Promise((done, fail) => { occupied.once('listening', done); occupied.once('error', fail); });
  const port = occupied.address().port;
  app = await startStack({ environment: {
    ASPNETCORE_ENVIRONMENT: 'Development', ASPNETCORE_URLS: `http://0.0.0.0:${port}`,
    DOTNET_URLS: `http://0.0.0.0:${port}`, ASPNETCORE_HTTP_PORTS: String(port),
    ASPNETCORE_HTTPS_PORTS: String(port), DOTNET_ENVIRONMENT: 'Development',
    ASPNETCORE_PREFERHOSTINGURLS: 'true', Kestrel__Endpoints__Configured__Url: `http://0.0.0.0:${port}`,
  } });
});
after(async () => {
  try { await app?.stop(); }
  finally { if (occupied?.listening) await new Promise(done => occupied.close(done)); }
});

test('01 loopback only, ignores hosting configuration, another instance has its own port', { timeout: 25_000 }, async () => {
  const address = new URL(app.url);
  assert.equal(address.hostname, '127.0.0.1');
  assert.notEqual(Number(address.port), occupied.address().port);
  const { stdout } = await run('netstat.exe', ['-ano', '-p', 'tcp'], { windowsHide: true, timeout: 5000 });
  const listeners = stdout.split(/\r?\n/).map(line => line.trim().split(/\s+/))
    .filter(([protocol, , remote, , pid]) => protocol === 'TCP' &&
      (remote === '0.0.0.0:0' || remote === '[::]:0') && pid === String(app.pid));
  assert.deepEqual(listeners.map(fields => fields[1]), [address.host]);

  const second = await startStack();
  try {
    assert.notEqual(second.url, app.url);
    assert.equal((await send(second.url, '/')).status, 200);
    assert.equal((await send(app.url, '/')).status, 200);
  } finally { await second.stop(); }
  await assert.rejects(send(second.url, '/'), { code: 'ECONNREFUSED' });
  assert.equal((await send(app.url, '/')).status, 200);
});

test('02 static bundle and refresh, isolated public files, API and asset 404s', async () => {
  const index = await send(app.url, '/');
  assert.equal(index.status, 200);
  assert.match(index.headers['content-type'], /^text\/html/);
  for (const [extension, type] of [['js', /javascript/], ['css', /text\/css/]]) {
    const path = index.body.match(new RegExp(`"(/assets/[\\w-]+\\.${extension})"`))?.[1];
    assert.ok(path);
    const response = await send(app.url, path);
    assert.equal(response.status, 200);
    assert.match(response.headers['content-type'], type);
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
  }
  for (const path of ['/api/unknown', '/assets/absent.js', '/assets/absent', '/assets/%2e%2e/SqlTuningLab.Api.dll',
    '/wwwroot/index.html', '/SqlTuningLab.Api.dll', '/SqlTuningLab.Api.runtimeconfig.json', '/appsettings.json', '/.git/config']) {
    const response = await send(app.url, path);
    assert.equal(response.status, 404, path);
    assert.doesNotMatch(response.body, /<!doctype html/i, path);
  }
  assert.equal((await send(app.url, analyzePath)).status, 405);
  await withPage(app, async page => {
    const editor = page.getByRole('textbox', { name: 'T-SQL 입력' });
    await editor.waitFor();
    assert.equal((await page.reload()).status(), 200);
    await editor.waitFor();
  });
});

test('03 Host, Origin, Fetch Metadata and preflight on real HTTP requests', async () => {
  const origin = new URL(app.url).origin;
  const post = (headers, path = analyzePath, body = sample) =>
    send(app.url, path, { method: 'POST', headers: { ...json, ...headers }, body });
  for (const Host of ['rebind.example', '127.0.0.1', '127.0.0.1:1', 'localhost:' + new URL(app.url).port]) {
    assert.equal((await post({ Host })).status, 400);
    assert.equal((await send(app.url, '/', { headers: { Host } })).status, 400);
  }
  for (const Origin of ['https://example.invalid', 'null', 'http://127.0.0.1:1', `${origin}, ${origin}`]) {
    const response = await post({ Origin, 'Sec-Fetch-Site': 'same-origin' });
    assert.equal(response.status, 403);
    assert.equal(response.headers['access-control-allow-origin'], undefined);
  }
  for (const site of ['cross-site', 'same-site', 'none'])
    assert.equal((await post({ 'Sec-Fetch-Site': site })).status, 403);
  const upload = await send(app.url, '/api/execution-plan/analyze', { method: 'POST',
    headers: { Origin: 'https://example.invalid', 'Content-Type': 'application/xml' }, body: '<local-test />' });
  assert.equal(upload.status, 403);
  for (const Origin of ['https://example.invalid', origin]) {
    const response = await send(app.url, analyzePath, { method: 'OPTIONS',
      headers: { Origin, 'Access-Control-Request-Method': 'POST' } });
    assert.equal(response.status, 403);
    assert.equal(response.headers['access-control-allow-origin'], undefined);
  }
  for (const headers of [{}, { Origin: origin, 'Sec-Fetch-Site': 'same-origin' }]) {
    const response = await post(headers);
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(response.body).findings[0].ruleId, 'SQL001');
    assert.equal(response.headers['access-control-allow-origin'], undefined);
  }
  assert.equal((await post({}, analyzePath, '{broken')).status, 400);
  const rewriteSql = 'SELECT Id FROM dbo.PackageSynthetic WHERE ISNULL(Id,0)=0;';
  const edit = 'ISNULL(Id,0)=0';
  const rewrite = JSON.stringify({ sql: rewriteSql, dialect: 'tsql', pattern: 'isnull-int',
    sourceStart: rewriteSql.indexOf(edit), sourceLength: edit.length });
  const rewritePath = analyzePath + '/rewrite';
  assert.equal((await post({ Origin: 'https://example.invalid' }, rewritePath, rewrite)).status, 403);
  const local = await post({ Origin: origin, 'Sec-Fetch-Site': 'same-origin' }, rewritePath, rewrite);
  assert.equal(local.status, 200);
  assert.equal(JSON.parse(local.body).validation, 'passed');
  assert.equal(local.headers['access-control-allow-origin'], undefined);

  await withPage(app, async page => {
    await page.goto(`http://127.0.0.1:${occupied.address().port}/`);
    const target = origin + analyzePath;
    const blocked = page.waitForResponse(response => response.url() === target && response.request().method() === 'POST');
    await page.evaluate(url => fetch(url, { method: 'POST', mode: 'no-cors', body: 'local request policy test' }), target);
    assert.equal((await blocked).status(), 403);
  });
});

test('04 missing static files give actionable startup failure and no listener', { timeout: 25_000 }, async () => {
  const parent = resolve(tmpdir());
  const sandbox = await mkdtemp(join(parent, 'sql-tuning-package-'));
  try {
    const source = dirname(resolve(executable));
    await cp(source, sandbox, { recursive: true, filter: path => path !== join(source, 'wwwroot') });
    await assert.rejects(run(join(sandbox, basename(executable)), ['--no-browser'],
      { cwd: parent, windowsHide: true, timeout: 7000 }), error => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, /wwwroot/);
      assert.doesNotMatch(error.stdout, /Now listening on/);
      return true;
    });
  } finally {
    assert.equal(dirname(resolve(sandbox)), parent);
    assert.match(basename(sandbox), /^sql-tuning-package-/);
    await rm(sandbox, { recursive: true, force: true });
  }
});

test('05 local API marks analysis and error responses as no-store', async () => {
  const healthy = await send(app.url, analyzePath, { method: 'POST', headers: json, body: sample });
  assert.equal(healthy.status, 200);
  assert.equal(healthy.headers['cache-control'], 'no-store');
  const invalid = await send(app.url, analyzePath, { method: 'POST', headers: json, body: '{}' });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers['cache-control'], 'no-store');
  const page = await send(app.url, '/');
  assert.equal(page.status, 200);
  assert.equal(page.headers['x-frame-options'], 'DENY');
});
