// P305: ordinary desktop activation of the current Session's Explorer / rendered Preview routes in place.
// P613 widened the rule to every same-Host App page and website; this keeps the P305 path cases.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as hostOrigins from '../src/oysterun/OysterunHostOrigins.js';

const source = readFileSync(new URL('../src/oysterun/useOysterunInlineLinkHandlers.ts', import.meta.url), 'utf8');
const ast = ts.createSourceFile('inline-links.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const fn = (name) => ast.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === name).getText(ast);
const ctx = { exports: {}, URL, getOysterunHostSessionBrowserPathOrTargetFallback: (t) => `/app/browser?target=${encodeURIComponent(t)}`, window: { location: { origin: 'https://host.example', pathname: '/app/sessions/s1/chat' } }, isOysterunNativeApp: () => false, isOysterunThisHostOrigin: hostOrigins.isOysterunThisHostOrigin, isOysterunThisHostSiteOrigin: hostOrigins.isOysterunThisHostSiteOrigin };
// P744: the route also recognizes this Host's websites addresses (readOysterunThisHostSitePath).
vm.runInNewContext(ts.transpileModule(`${fn('readOysterunThisHostSitePath')}\n${fn('readOysterunSameHostInPageTarget')}\n${fn('hasOysterunNewTabIntent')}\nglobalThis.route = readOysterunSameHostInPageTarget; globalThis.intent = hasOysterunNewTabIntent;`, {}).outputText, ctx);
const q = (surface, path, extra = '') => `/app/sessions/s1/${surface}?${new URLSearchParams({ path })}${extra}`;
for (const path of ['/root/docs', '/root/space folder', '/root/中文資料夾', "/root/special #&%+'() folder"]) {
  const explorer = q('explorer', path, '&return_path=%2Fapp%2Fsessions%2Fs1%2Fchat');
  const preview = q('file-preview', `${path}/a b.md`, '&mode=rendered');
  assert.equal(ctx.route(explorer), explorer, path);
  assert.equal(ctx.route(preview), preview, path);
  assert.equal(new URL(ctx.route(q('explorer', path)), 'https://host.example').searchParams.get('path'), path, 'path survives encoding');
}
assert.equal(ctx.route(q('file-preview', '/root/a.md')), q('file-preview', '/root/a.md'));
assert.equal(ctx.route('/app/sessions/s2/explorer?path=%2Froot'), '/app/sessions/s2/explorer?path=%2Froot', 'P613: another Session too');
assert.equal(ctx.route('https://other.example/app/sessions/s1/explorer?path=%2Froot'), undefined, 'cross-origin');
assert.equal(ctx.route('/sites/a/'), undefined, 'P687: a desktop website opens in a new tab');
assert.equal(ctx.route('/api/health'), undefined, 'not an App page or website');
const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
assert.equal(ctx.intent(click), false);
for (const k of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey']) assert.equal(ctx.intent({ ...click, [k]: true }), true, k);
assert.equal(ctx.intent({ ...click, button: 1 }), true, 'middle button');
assert.match(source, /anchor\.getAttribute\('data-oysterun-local-path-disclosure'\) === 'collapsed_first_click'/);
assert.match(source, /openOysterunRouteCInlineLinkTarget\(routeTarget, navigate, hasOysterunNewTabIntent\(evt\)\)/);
console.log('PASS P305 same-document Explorer/Preview activation (P613: every same-Host App page), encoded space/Chinese/special paths, rendered mode, new-tab intent kept, disclosure marker honoured');
