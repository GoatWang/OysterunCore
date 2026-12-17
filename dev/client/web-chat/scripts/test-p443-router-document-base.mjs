// P443: Message Search went blank when the window crossed a phone, tablet or
// desktop width. App.tsx rebuilds the router on every such crossing, and the
// rebuilt router took its basename from the current URL: /app/... gave '/',
// anything else the build base '/app/chat-assets/'. Message Search lives at
// /home/search/, so the rebuilt router no longer matched it and rendered
// nothing. The basename is now decided once per document.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { matchRoutes } from 'react-router-dom';
import ts from 'typescript';

const here = path.dirname(fileURLToPath(import.meta.url));
const pages = path.resolve(here, '../src/app/pages');
const BUILD_BASE = '/app/chat-assets/';
const SEARCH_URL = '/home/search/';

function loadResolver() {
  const file = path.join(pages, 'routerDocumentBase.ts');
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, { module, exports: module.exports });
  return module.exports.resolveRouterDocumentBase;
}

const plain = (value) => JSON.parse(JSON.stringify(value));
// The Chat client's route shape for Message Search (Router.tsx HOME_PATH > _SEARCH_PATH).
const routes = [{ path: '/home/', children: [{ path: 'search/' }] }];
const rendersSearch = (basename) => matchRoutes(routes, SEARCH_URL, basename) !== null;

test('a document opened on a Chat page keeps basename "/" when rebuilt on Message Search', () => {
  const resolve = loadResolver();
  const first = resolve(undefined, {
    hashRouterEnabled: false,
    migratedAppPath: true,
    buildBase: BUILD_BASE,
  });
  assert.deepEqual(plain(first), { hash: false, basename: '/' });
  // Width crossing while Message Search is open: the current URL is no longer /app/....
  const rebuilt = resolve(first, {
    hashRouterEnabled: false,
    migratedAppPath: false,
    buildBase: BUILD_BASE,
  });
  assert.equal(rebuilt, first);
  assert.ok(rendersSearch(rebuilt.basename), 'Message Search still matches after the rebuild');
});

test('the decision taken from the current URL alone left Message Search outside the router', () => {
  const resolve = loadResolver();
  const fromCurrentUrl = resolve(undefined, {
    hashRouterEnabled: false,
    migratedAppPath: false,
    buildBase: BUILD_BASE,
  });
  assert.equal(fromCurrentUrl.basename, BUILD_BASE);
  assert.equal(rendersSearch(fromCurrentUrl.basename), false, 'the blank page before P443');
});

test('the first decision keeps the existing hash-router rule', () => {
  const resolve = loadResolver();
  const hash = resolve(undefined, {
    hashRouterEnabled: true,
    hashRouterBasename: '/',
    migratedAppPath: false,
    buildBase: BUILD_BASE,
  });
  assert.deepEqual(plain(hash), { hash: true, basename: '/' });
  const appPath = resolve(undefined, {
    hashRouterEnabled: true,
    hashRouterBasename: '/',
    migratedAppPath: true,
    buildBase: BUILD_BASE,
  });
  assert.deepEqual(plain(appPath), { hash: false, basename: '/' });
  assert.equal(
    resolve(hash, { hashRouterEnabled: false, migratedAppPath: true, buildBase: BUILD_BASE }),
    hash
  );
});

test('Router.tsx remembers the first decision for the document', () => {
  const router = fs.readFileSync(path.join(pages, 'Router.tsx'), 'utf8');
  const app = fs.readFileSync(path.join(pages, 'App.tsx'), 'utf8');
  // The rebuild on a width crossing is what makes the memory necessary.
  assert.match(app, /createRouter\(clientConfig, screenSize\)/);
  assert.match(router, /let oysterunDocumentRouterBase: RouterDocumentBase \| undefined;/);
  const tail = router.slice(router.indexOf('const routerBase = resolveRouterDocumentBase('));
  assert.match(tail, /^const routerBase = resolveRouterDocumentBase\(oysterunDocumentRouterBase, \{/);
  assert.match(tail, /oysterunDocumentRouterBase = routerBase;/);
  assert.match(tail, /createBrowserRouter\(routes, \{ basename: routerBase\.basename \}\)/);
  assert.match(tail, /createHashRouter\(routes, \{ basename: routerBase\.basename \}\)/);
  assert.doesNotMatch(tail, /basename: oysterunMigratedAppPath/);
});
