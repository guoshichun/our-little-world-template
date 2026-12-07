import assert from 'node:assert/strict';
import { X509Certificate, createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

const project = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);

// Credentials are not loaded. Tests supply explicit module doubles for every server boundary.
export function loadTs(relativePath, mocks = {}, options = {}) {
  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename);
    const exports = {};
    cache.set(filename, exports);
    const output = ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(output, {
      exports, URL, URLSearchParams, FormData, Date, Intl, Buffer, Blob, File, Request, Response, Headers, ReadableStream, Uint8Array, AbortController, AbortSignal, TextEncoder, TextDecoder,
      ...options.globals,
      console: options.console ?? { log() {}, error() {}, warn() {} },
      process: { env: options.env ?? {} },
      require(name) {
        if (Object.hasOwn(mocks, name)) return mocks[name];
        if (name === 'node:crypto' && ['deployment-target.mjs', 'retired-targets.mjs'].includes(path.basename(filename))) {
          return { X509Certificate, createHash };
        }
        if (options.allowModules?.includes(name)) return require(name);
        if (name.startsWith('@/') || name.startsWith('.')) {
          const base = name.startsWith('@/') ? path.join(project, 'src', name.slice(2)) : path.resolve(path.dirname(filename), name);
          const target = [base, `${base}.ts`, `${base}.tsx`].find(value => existsSync(value));
          assert.ok(target, `Cannot resolve ${name}`);
          return load(target);
        }
        if (options.react && ['react', 'react/jsx-runtime', 'react-dom/server'].includes(name)) return require(name);
        throw new Error(`Unmocked module boundary: ${name}`);
      },
    }, { filename });
    return exports;
  }
  return load(path.join(project, relativePath));
}
