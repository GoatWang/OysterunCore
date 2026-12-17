import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => readFileSync(resolve(root, relative), 'utf8');
const statusBarSource = read('src/oysterun/OysterunInternalConnectivityStatusBar.tsx');
const clientRootSource = read('src/app/pages/client/ClientRoot.tsx');

const parsed = ts.createSourceFile(
  'OysterunInternalConnectivityStatusBar.tsx',
  statusBarSource,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
const visibilityDeclaration = parsed.statements.find(
  (node) =>
    ts.isFunctionDeclaration(node) &&
    node.name?.text === 'isOysterunInternalConnectivityStatusBarVisible'
);
assert.ok(visibilityDeclaration, 'the debug-row route predicate must be explicit and testable');
const module = { exports: {} };
vm.runInNewContext(
  ts.transpileModule(`export ${visibilityDeclaration.getText(parsed)}`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText,
  { module, exports: module.exports }
);
const visible = module.exports.isOysterunInternalConnectivityStatusBarVisible;

for (const path of [
  '/app/sessions',
  '/app/scheduler',
  '/app/sessions/session-a/explorer',
  '/app/settings',
  '/app/usage',
  '/app/mail',
  '/home/search',
]) {
  assert.equal(visible(path), false, `${path} must not show the Chat debug connection bar`);
}
assert.equal(visible('/app/sessions/session-a/chat'), true);
assert.equal(visible('/app/sessions/session-a/chat/'), true);
assert.deepEqual(
  [
    '/app/sessions',
    '/app/sessions/session-a/chat',
    '/app/sessions',
    '/app/sessions/session-a/chat',
  ].map(visible),
  [false, true, false, true],
  'the debug row must disappear and return immediately as navigation changes'
);

assert.match(clientRootSource, /isOysterunInternalConnectivityStatusBarVisible\(location\.pathname\)/);
assert.match(
  clientRootSource,
  /debugStatusBarVisible=\{oysterunDebugConnectionStatusBarShown\}/
);
assert.match(
  clientRootSource,
  /originalStatusBar=\{oysterunHostPageShown \? null : <SyncStatus mx=\{mx\} \/>\}/,
  'R1027 SyncStatus ownership must remain unchanged'
);
assert.match(
  statusBarSource,
  /if \(!debugStatusBarVisible \|\| !isOysterunRouteCInternalConnectivityStatusBarEnabled\(\)\) \{\s*return originalStatusBar;/,
  'Host-page hiding and the existing off toggle must both omit the debug row'
);

console.log('PASS P446 debug connection bar is Chat-only');
