
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const frontend = fileURLToPath(new URL('../', import.meta.url));
const root = resolve(frontend, '..');
export const fixture = name => join(root, 'backend', 'SqlTuningLab.Tests', 'Fixtures', 'Showplan', name);
export const isLoopback = url => ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);
export const payload = (name, text, mimeType = 'application/xml') => ({ name, buffer: Buffer.from(text), mimeType });
export const endpoint = (pathname, method = 'POST') => response =>
  new URL(response.url()).pathname === pathname && response.request().method() === method;
export const finding = (page, id) => page.getByRole('button', { name: new RegExp('^' + id + '\\b') });
export const single = page => page.getByRole('region', { name: '실행계획 파일 분석' });
export const compare = page => page.getByRole('region', { name: '실행계획 비교' });
export const report = page => page.getByRole('region', { name: '튜닝 보고서' });
export const project = page => page.getByRole('region', { name: '로컬 프로젝트' });
export const projectInput = page => project(page).locator('input[type=file]');
export const picker = (page, side) => compare(page).getByLabel(new RegExp('튜닝 ' + side + ' \\.sqlplan'));
export const graph = region => region.getByRole('group', { name: '연산자 그래프' });
export const planInput = page => single(page).getByLabel(/SQL Server 실행계획/);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

export async function enterSql(page, sql) {
  await page.getByRole('textbox', { name: 'T-SQL 입력' }).focus();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(sql);
}

export function analyze(page) { return page.getByRole('button', { name: 'SQL 분석', exact: true }).click(); }
export async function runSql(page, sql) {
  await enterSql(page, sql);
  const result = page.waitForResponse(endpoint('/api/analyze'));
  await analyze(page);
  return result;
}

export async function uploadPlan(page, name) {
  const response = page.waitForResponse(endpoint('/api/execution-plan/analyze'));
  await planInput(page).setInputFiles(fixture(name));
  const received = await response;
  assert.equal(received.status(), 200);
  await single(page).getByText(name + ' 분석이 완료되었습니다.', { exact: true }).waitFor();
  return received.json();
}

export async function uploadPair(page, before, after) {
  const name = typeof before === 'string' ? basename(before) : before.name;
  const ready = compare(page).getByText(name + ' · 유효한 Showplan', { exact: true });
  await picker(page, '전').setInputFiles(before);
  await ready.waitFor();
  const request = page.waitForResponse(endpoint('/api/execution-plan/compare'));
  await picker(page, '후').setInputFiles(after);
  const response = await request;
  assert.equal(response.status(), 200);
  return response;
}

export async function download(page, button, expectedName) {
  const started = page.waitForEvent('download');
  await button.click();
  const file = await started;
  if (expectedName instanceof RegExp) assert.match(file.suggestedFilename(), expectedName);
  else assert.equal(file.suggestedFilename(), expectedName);
  const path = await file.path();
  return { file, bytes: await readFile(path) };
}

// The request reaches the real API. Hold only its delivery to the browser.
export async function holdResponse(page, pathname) {
  const ready = deferred();
  const release = deferred();
  const done = deferred();
  const timer = setTimeout(() => ready.reject(new Error('No intercepted request reached ' + pathname)), 12_000);
  let first = true;
  const pattern = '**' + pathname;
  const handler = async route => {
    if (!first) return route.continue();
    first = false;
    try {
      const result = await route.fetch({ timeout: 8000 });
      ready.resolve(result.status());
      await release.promise;
      // A canceled client can close the interception before the gate opens.
      await route.fulfill({ response: result }).catch(error => {
        if (!/aborted|closed|processed|Invalid InterceptionId/i.test(String(error))) throw error;
      });
      done.resolve();
    } catch (error) {
      ready.reject(error);
      done.reject(error);
    }
  };
  // Assertions await these promises on the normal path. Cleanup can release a gate after a failed assertion.
  const readiness = ready.promise.finally(() => clearTimeout(timer));
  readiness.catch(() => {});
  done.promise.catch(() => {});
  await page.route(pattern, handler);
  return { ready: readiness, finish: async () => { release.resolve(); await done.promise; await page.unroute(pattern, handler); },
    release: () => { clearTimeout(timer); release.resolve(); } };
}

function chromeOptions() {
  if (process.env.SQL_TUNING_CHROME) return { executablePath: process.env.SQL_TUNING_CHROME };
  if (process.platform === 'win32') {
    for (const directory of [process.env.ProgramFiles, process.env.LOCALAPPDATA, process.env['ProgramFiles(x86)']]) {
      const path = directory && join(directory, 'Google', 'Chrome', 'Application', 'chrome.exe');
      if (path && existsSync(path)) return { executablePath: path };
    }
  }
  return {};
}

export async function startStack({ environment = {}, dist = process.env.SQL_TUNING_E2E_DIST ?? 'dist' } = {}) {
  const packagedExe = process.env.SQL_TUNING_E2E_WINDOWS_EXE;
  const outDir = resolve(frontend, dist);
  const dll = process.env.SQL_TUNING_E2E_API_DLL || join(root, 'backend', 'SqlTuningLab.Api', 'bin', 'Debug', 'net10.0', 'SqlTuningLab.Api.dll');
  if (packagedExe && !existsSync(packagedExe))
    throw new Error('SQL_TUNING_E2E_WINDOWS_EXE must point to a published SQL Tuning Lab.exe.');
  if (!packagedExe && (!existsSync(dll) || !existsSync(join(outDir, 'index.html'))))
    throw new Error('Build the .NET solution and frontend before running E2E. Check SQL_TUNING_E2E_API_DLL for a custom build.');
  const stopped = deferred();
  const env = { ...process.env, ASPNETCORE_ENVIRONMENT: 'Production',
    DOTNET_ENVIRONMENT: 'Production', 'Logging__LogLevel__Default': 'Information',
    'Logging__LogLevel__Microsoft.Hosting.Lifetime': 'Information', ...environment };
  const started = performance.now();
  const child = packagedExe
    ? spawn(resolve(packagedExe), ['--no-browser'], { cwd: tmpdir(), windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(process.env.SQL_TUNING_DOTNET || 'dotnet', [resolve(dll), '--urls', 'http://127.0.0.1:0'],
      { cwd: root, windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  let browser;
  let ui;
  child.once('close', stopped.resolve);
  async function stop() {
    try { await browser?.close(); }
    finally {
      try { if (ui?.httpServer.listening) await new Promise((finish, reject) =>
        ui.httpServer.close(error => error ? reject(error) : finish())); }
      finally {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await stopped.promise;
      }
    }
  }
  try {
    const address = await new Promise((complete, fail) => {
      const timer = setTimeout(() => fail(new Error('Local ASP.NET Core did not announce a listener within 20 seconds.')), 20_000);
      child.once('error', error => { clearTimeout(timer); fail(new Error('Could not start local ASP.NET Core.', { cause: error })); });
      child.once('exit', code => { clearTimeout(timer); fail(new Error('Local ASP.NET Core exited before startup, code ' + code)); });
      const onData = chunk => {
        log = (log + chunk.toString()).slice(-256_000);
        const listener = /Now listening on:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(log);
        if (listener) { clearTimeout(timer); complete(listener[1]); }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
    });
    const serverReadyMs = performance.now() - started;
    let url = address;
    if (!packagedExe) {
      ui = await preview({ root: frontend, configFile: join(frontend, 'vite.config.ts'), logLevel: 'error',
        build: { outDir },
        preview: { host: '127.0.0.1', port: 0, strictPort: true, proxy: { '/api': address } } });
      url = 'http://127.0.0.1:' + ui.httpServer.address().port;
    }
    browser = await chromium.launch({ ...chromeOptions(), headless: true });
    return { browser, url, api: address, pid: child.pid, serverReadyMs, apiLog: () => log, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

export async function withPage(stack, work, viewport = { width: 1440, height: 900 }, instrumentation) {
  const context = await stack.browser.newContext({ acceptDownloads: true, viewport,
    permissions: ['clipboard-read', 'clipboard-write'] });
  if (instrumentation) await context.addInitScript(instrumentation);
  await context.addInitScript(() => {
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    window.downloadUrls = new Set();
    URL.createObjectURL = blob => {
      const url = create(blob);
      if (/^(application\/json|text\/(markdown|html))\b/i.test(blob.type)) window.downloadUrls.add(url);
      return url;
    };
    URL.revokeObjectURL = url => { window.downloadUrls.delete(url); revoke(url); };
  });
  const external = [];
  const errors = [];
  await context.route('**/*', route => {
    const url = route.request().url();
    if (/^https?:/.test(url) && !isLoopback(url)) {
      external.push(new URL(url).origin);
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => errors.push(error.message));
  try {
    const navigationStarted = performance.now();
    await page.goto(stack.url, { waitUntil: 'load' });
    const result = await work(page, context, navigationStarted);
    await page.waitForFunction(() => window.downloadUrls.size === 0);
    assert.deepEqual(errors, [], 'unexpected browser exceptions');
    assert.deepEqual(external, [], 'unexpected external requests');
    return result;
  } finally { await context.close(); }
}
