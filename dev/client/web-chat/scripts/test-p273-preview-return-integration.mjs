import assert from 'node:assert/strict';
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
  ['malformed URL', 'http://[', fallback],
  ['unknown surface', '/app/sessions/session-a/unknown', fallback],
  ['cross-session route', '/app/sessions/session-b/chat', fallback],
  ['app root', '/app', '/app'],
  ['sessions root', '/app/sessions', '/app/sessions'],
  ['same-session root', '/app/sessions/session-a', '/app/sessions/session-a'],
  ['same-session chat', '/app/sessions/session-a/chat?focus_event_id=%24event', '/app/sessions/session-a/chat?focus_event_id=%24event'],
  ['same-session Explorer', '/app/sessions/session-a/explorer?path=%2Ffixture', '/app/sessions/session-a/explorer?path=%2Ffixture'],
  ['legacy mail detail', '/app/mail/message-a', '/app/mail/message-a'],
  ['standalone Preview', '/app/file-preview?path=%2Fother&mode=raw', '/app/file-preview?path=%2Fother&mode=raw'],
  [
    'same Preview reordered query',
    '/app/sessions/session-a/file-preview?mode=rendered&path=%2Ffixture%2Freadme.md',
    fallback,
  ],
  [
    'same Preview with nested return',
    '/app/sessions/session-a/file-preview?return_path=%2Fapp%2Fsessions%2Fsession-a%2Fchat&path=%2Ffixture%2Freadme.md&mode=rendered',
    fallback,
  ],
  [
    'same path different raw mode',
    '/app/sessions/session-a/file-preview?mode=raw&path=%2Ffixture%2Freadme.md',
    '/app/sessions/session-a/file-preview?path=%2Ffixture%2Freadme.md&mode=raw',
  ],
  [
    'different Preview with valid nested return',
    '/app/sessions/session-a/file-preview?return_path=%2Fapp%2Fsessions%2Fsession-a%2Fchat&mode=raw&path=%2Fother.md',
    '/app/sessions/session-a/file-preview?path=%2Fother.md&mode=raw&return_path=%2Fapp%2Fsessions%2Fsession-a%2Fchat',
  ],
];

const adapter = loadAdapter();
cases.forEach(([label, returnPath, expected]) => {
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
