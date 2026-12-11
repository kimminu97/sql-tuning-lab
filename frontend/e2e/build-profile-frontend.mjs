import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { build } from 'vite';

const [directory, reference] = process.argv.slice(2);
assert.ok(directory, 'Specify a separate directory for the profiling assets.');
const paths = ['/src/integrated/integratedAnalysis.ts', '/src/components/ExecutionPlanGraph.tsx'];
const sourceOverrides = reference ? await Promise.all(paths.map(async path => [path, await readFile(join(reference, basename(path)), 'utf8')])) : [];
const loadedOverrides = new Set();
let instrumented = false;

await build({
  resolve: { alias: [{ find: /^react-dom\/client$/, replacement: 'react-dom/profiling' }] },
  build: { outDir: resolve(directory) },
  plugins: [{
    name: 'isolated-react-profiler',
    enforce: 'pre',
    load(id) {
      const match = sourceOverrides.find(([path]) => id.endsWith(path));
      if (!match) return;
      loadedOverrides.add(match[0]);
      return match[1];
    },
    transform(code, id) {
      if (!id.endsWith('/src/main.tsx')) return;
      assert.ok(code.includes('<App />') && code.includes('{ StrictMode }'), 'Update the profiling wrapper for the current entry point.');
      instrumented = true;
      return code.replace('{ StrictMode }', '{ Profiler, StrictMode }').replace('<App />',
        '<Profiler id="SQL Tuning Lab" onRender={(_id, _phase, actualDuration) => ' +
          'window.dispatchEvent(new CustomEvent("sqltl-profile-render", { detail: actualDuration }))}><App /></Profiler>');
    },
  }],
});
assert.ok(instrumented, 'The profiling assets must contain the Profiler wrapper.');
assert.equal(loadedOverrides.size, sourceOverrides.length, 'All requested reference sources must be included.');
