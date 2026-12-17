import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import ts from 'typescript/lib/typescript.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const adapterPath = path.join(
  root,
  'dev/client/web-chat/src/oysterun/surfaces/preview/PreviewSurfaceAdapter.ts'
);
const legacyRevision = 'd991edc00322e49184ad6b31c688a1d7f3e66ab5';
const legacyPath = 'dev/client/web/src/browse-route-context.mjs';
const origin = 'http://127.0.0.1:5273';
const fallback = '/app/sessions/session-a/explorer';

const loadAdapter = () => {
  const compiled = ts.transpileModule(readFileSync(adapterPath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: adapterPath,
  });
  const loaded = { exports: {} };
  vm.runInNewContext(compiled.outputText, {
    Blob,
    Error,
    exports: loaded.exports,
    module: loaded,
    navigator: { clipboard: { writeText: async () => undefined } },
    require: (id) => {
      if (id === '../../OysterunHostClient') return {};
      throw new Error(`unexpected dependency ${id}`);
    },
    URL,
    URLSearchParams,
    window: { location: { origin } },
  });
  return loaded.exports.createOysterunPreviewNavigationAdapter;
};

const loadLegacy = () => {
  const source = execFileSync('git', ['show', `${legacyRevision}:${legacyPath}`], {
    cwd: root,
    encoding: 'utf8',
  });
  const context = {
    BASE: origin,
    BROWSE_ROUTE_ORIGIN_CHAT: 'chat',
    BROWSE_ROUTE_ORIGIN_STANDALONE: 'standalone',
    URL,
    decodeURIComponent,
    encodeURIComponent,
    sanitizeRouteText: (value) => String(value ?? '').trim(),
    syncTokenFromStorage: () => '',
  };
  vm.createContext(context);
  vm.runInContext(
    `${source}\nglobalThis.__normalizeFilePreviewReturnPath = normalizeFilePreviewReturnPath;`,
    context
  );
  return (returnPath, route = {}) =>
    context.__normalizeFilePreviewReturnPath(returnPath, {
      sessionId: 'session-a',
      path: '/fixture/readme.md',
      mode: 'rendered',
      origin: 'chat',
      returnTo: 'chat',
      screen: 'file-preview',
      ...route,
    });
};

const invokeReturn = (factory, returnPath, route = {}) => {
  const navigations = [];
  factory((target, options) => navigations.push({ options, target })).returnToSource({
    sessionId: 'session-a',
    path: '/fixture/readme.md',
    mode: 'rendered',
    returnPath,
    ...route,
  });
  assert.equal(navigations.length, 1, 'returnToSource must navigate exactly once');
  return navigations[0];
};

const cases = [
  ['malformed URL', 'http://['],
  ['unknown surface', '/app/sessions/session-a/unknown'],
  ['cross-session route', '/app/sessions/session-b/chat'],
  ['app root', '/app'],
  ['sessions root', '/app/sessions'],
  ['same-session root', '/app/sessions/session-a'],
  ['same-session chat', '/app/sessions/session-a/chat?focus_event_id=%24event'],
  ['same-session Explorer', '/app/sessions/session-a/explorer?path=%2Ffixture'],
  ['legacy mail detail', '/app/mail/message-a'],
  ['standalone Preview', '/app/file-preview?path=%2Fother&mode=raw'],
  [
    'same Preview reordered query',
    '/app/sessions/session-a/file-preview?mode=rendered&path=%2Ffixture%2Freadme.md',
  ],
  [
    'same Preview with nested return',
    '/app/sessions/session-a/file-preview?return_path=%2Fapp%2Fsessions%2Fsession-a%2Fchat&path=%2Ffixture%2Freadme.md&mode=rendered',
  ],
  [
    'same path different raw mode',
    '/app/sessions/session-a/file-preview?mode=raw&path=%2Ffixture%2Freadme.md',
  ],
  [
    'different Preview with valid nested return',
    '/app/sessions/session-a/file-preview?return_path=%2Fapp%2Fsessions%2Fsession-a%2Fchat&mode=raw&path=%2Fother.md',
  ],
];

const adapter = loadAdapter();
const legacy = loadLegacy();
cases.forEach(([label, returnPath]) => {
  const expected = legacy(returnPath) || fallback;
  const actual = invokeReturn(adapter, returnPath);
  assert.equal(actual.target, expected, label);
  assert.equal(actual.options, undefined, `${label}: return must not replace history`);
});

const malformedTop = '/app/sessions/%E0%A4%A/chat';
const malformedNested = `/app/sessions/session-a/file-preview?path=%2Fother.md&mode=raw&return_path=${encodeURIComponent(
  malformedTop
)}`;
assert.equal(invokeReturn(adapter, malformedTop).target, fallback);
assert.equal(
  invokeReturn(adapter, malformedNested).target,
  '/app/sessions/session-a/file-preview?path=%2Fother.md&mode=raw'
);

const historyReturn = invokeReturn(adapter, '/app/sessions/session-a/explorer?path=%2Ffixture', {
  returnViaHistory: true,
});
assert.equal(historyReturn.target, -1, 'P434 Preview return uses the immediately preceding parent');
assert.equal(historyReturn.options, undefined);

const modeNavigations = [];
adapter((target, options) => modeNavigations.push({ options, target })).replaceMode({
  sessionId: 'session-a',
  path: '/fixture/readme.md',
  mode: 'raw',
  returnPath: '/app/sessions/session-a/explorer?path=%2Ffixture',
  returnViaHistory: true,
});
assert.equal(modeNavigations.length, 1);
assert.equal(modeNavigations[0].options.replace, true);
assert.equal(modeNavigations[0].options.state.oysterunPreviewReturnViaHistory, true);

console.log(`PASS final exported returnToSource legacy matrix (${cases.length}/${cases.length})`);
console.log('PASS malformed top-level fallback and nested-return omission (2/2)');
console.log('PASS P434 Preview return and mode changes preserve parent then original history');
