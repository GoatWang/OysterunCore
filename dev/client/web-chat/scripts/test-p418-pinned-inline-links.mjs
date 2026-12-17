// P418: Chat and pinned-message bodies use one link policy, including P83 local-path disclosure.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const handlerUrl = new URL('../src/oysterun/useOysterunInlineLinkHandlers.ts', import.meta.url);
const timelineUrl = new URL('../src/app/features/room/RoomTimeline.tsx', import.meta.url);
const pinsUrl = new URL('../src/app/features/room/room-pin-menu/RoomPinMenu.tsx', import.meta.url);
const handlerSource = readFileSync(handlerUrl, 'utf8');
const timelineSource = readFileSync(timelineUrl, 'utf8');
const pinsSource = readFileSync(pinsUrl, 'utf8');

assert.match(timelineSource, /useOysterunInlineLinkHandlers\(\)/);
assert.match(
  pinsSource,
  /useOysterunInlineLinkHandlers\(\{[\s\S]*onSameHostMessageLinkActivate: requestClose/
);
// R1027-OW14: a local path (File Preview) or other route link that changes the
// page closes the Pinned Messages panel too; a new-tab open leaves it open.
assert.match(pinsSource, /onInPageNavigate: requestClose/);
// R1027-OW14: a local path whose relative path equals its name expands to the
// absolute path, so the first click visibly expands it (Chat and Pinned Messages).
const renderBodySource = readFileSync(
  new URL('../src/app/components/message/RenderBody.tsx', import.meta.url),
  'utf8'
);
assert.match(renderBodySource, /relativeExpandedText === collapsedDisplayText/);
assert.match(renderBodySource, /readOysterunAnnotationText\(annotation\.file_path\)/);
assert.match(
  handlerSource,
  /if \(openOysterunRouteCInlineLinkTarget\(routeTarget, navigate, hasOysterunNewTabIntent\(evt\)\)\) \{\s*onInPageNavigate\?\.\(\);/
);
assert.match(handlerSource, /'noopener,noreferrer'\s*\);\s*return false;/);
assert.match(timelineSource, /onClick=\{oysterunInlineLinkHandlers\.onClick\}/);
assert.match(timelineSource, /onKeyDown=\{oysterunInlineLinkHandlers\.onKeyDown\}/);
assert.match(pinsSource, /onClick=\{oysterunInlineLinkHandlers\.onClick\}/);
assert.match(pinsSource, /onKeyDown=\{oysterunInlineLinkHandlers\.onKeyDown\}/);
assert.doesNotMatch(timelineSource, /function readOysterunRouteCInlineLinkTarget/);
assert.doesNotMatch(pinsSource, /function readOysterunRouteCInlineLinkTarget/);

const ast = ts.createSourceFile(
  'inline-links.ts',
  handlerSource,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TS
);
const variable = (name) =>
  ast.statements
    .filter(ts.isVariableStatement)
    .find((statement) =>
      statement.declarationList.declarations.some(
        (declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === name
      )
    )
    .getText(ast)
    .replace(/^export\s+/, '');
const fn = (name) =>
  ast.statements
    .find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === name)
    .getText(ast)
    .replace(/^export\s+/, '');

const dom = new JSDOM(
  `<!doctype html><div id="surface">
  <a id="a" href="/app/sessions/s1/file-preview?path=%2Fa.txt&mode=rendered"
     data-oysterun-inline-link-kind="internal_app_route"
     data-oysterun-local-path-disclosure="collapsed_first_click"
     data-oysterun-inline-link-collapsed-text="Local file"
     data-oysterun-inline-link-expanded-text="/root/a.txt"
     data-oysterun-inline-link-expanded="false" aria-expanded="false">Local file</a>
  <span id="dead">dead area</span>
  <button id="button">control</button>
  <a id="b" href="/app/sessions/s1/file-preview?path=%2Fb.txt&mode=rendered"
     data-oysterun-inline-link-kind="file_preview_link"
     data-oysterun-local-path-disclosure="collapsed_first_click"
     data-oysterun-inline-link-collapsed-text="B"
     data-oysterun-inline-link-expanded-text="/root/b.txt"
     data-oysterun-inline-link-expanded="false" aria-expanded="false">B</a>
</div>`,
  { url: 'https://host.example/app/sessions/s1/chat' }
);
const ctx = {
  Element: dom.window.Element,
  HTMLAnchorElement: dom.window.HTMLAnchorElement,
};
vm.createContext(ctx);
const executable = [
  variable('OYSTERUN_ROUTE_C_INLINE_LINK_SELECTOR'),
  variable('OYSTERUN_ROUTE_C_LOCAL_PATH_DISCLOSURE_SELECTOR'),
  fn('resetOysterunLocalPathLink'),
  fn('collapseOysterunLocalPathLink'),
  fn('expandOysterunLocalPathLink'),
  fn('collapseOysterunLocalPathLinks'),
  fn('resetOysterunLocalPathLinks'),
  fn('isOysterunLocalPathDisclosureDeadArea'),
  fn('hasOysterunNewTabIntent'),
  'globalThis.api = { resetOysterunLocalPathLinks, collapseOysterunLocalPathLinks, expandOysterunLocalPathLink, isOysterunLocalPathDisclosureDeadArea, hasOysterunNewTabIntent };',
].join('\n');
vm.runInContext(ts.transpileModule(executable, {}).outputText, ctx);

const root = dom.window.document.getElementById('surface');
const a = dom.window.document.getElementById('a');
const b = dom.window.document.getElementById('b');
ctx.api.expandOysterunLocalPathLink(a);
assert.equal(a.textContent, '/root/a.txt');
assert.equal(a.getAttribute('aria-expanded'), 'true');
ctx.api.expandOysterunLocalPathLink(b);
assert.equal(ctx.api.collapseOysterunLocalPathLinks(root, b), true, 'expanding B collapses A');
assert.equal(a.textContent, 'Local file');
assert.equal(b.textContent, '/root/b.txt');
assert.equal(
  ctx.api.isOysterunLocalPathDisclosureDeadArea(dom.window.document.getElementById('dead')),
  true
);
assert.equal(
  ctx.api.isOysterunLocalPathDisclosureDeadArea(dom.window.document.getElementById('button')),
  false
);
assert.equal(
  ctx.api.collapseOysterunLocalPathLinks(root),
  true,
  'dead-area/Escape policy can collapse B'
);
assert.equal(b.getAttribute('aria-expanded'), 'false');
ctx.api.expandOysterunLocalPathLink(a);
assert.equal(
  ctx.api.resetOysterunLocalPathLinks(root),
  true,
  'successful open resets the disclosure'
);
assert.equal(a.textContent, 'Local file');

const plain = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
assert.equal(ctx.api.hasOysterunNewTabIntent(plain), false);
for (const key of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey']) {
  assert.equal(ctx.api.hasOysterunNewTabIntent({ ...plain, [key]: true }), true, key);
}
assert.equal(ctx.api.hasOysterunNewTabIntent({ ...plain, button: 1 }), true, 'middle button');

for (const untouched of [
  '../src/app/features/message-search/MessageSearch.tsx',
  '../src/app/pages/client/inbox/Notifications.tsx',
]) {
  assert.doesNotMatch(
    readFileSync(new URL(untouched, import.meta.url), 'utf8'),
    /useOysterunInlineLinkHandlers/
  );
}

console.log(
  'PASS P418 shared Chat/pin link policy: disclosure, A/dead-area/B collapse, reset, Escape handler wiring, modifiers, and scope boundary'
);
