// P681 (Owner 2026-11-26 "Why it take so long and change three version of the loading page before I can get into
// the login page?"): the sign-in check and login page are their own entry and do not wait for the app body; index.html
// preloads both; there is one loading card. Checked on the built web files (the isolation runner builds
// dev/client/web-chat/dist before host-service tests) and on the sources.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webChat = path.join(repoRoot, "dev/client/web-chat");
const dist = path.join(webChat, "dist");
const read = (relative) => readFileSync(path.join(webChat, relative), "utf8");
const builtHtml = readFileSync(path.join(dist, "index.html"), "utf8");

// Built file for an href in dist/index.html (base prefix + assets/<file>).
const assetFile = (href) => path.join(dist, "assets", href.split("/assets/")[1]);
const preloads = [...builtHtml.matchAll(/<link rel="modulepreload" crossorigin href="([^"]+)">/g)].map((m) => m[1]);
const stylePreloads = [...builtHtml.matchAll(/<link rel="preload" as="style" href="([^"]+)">/g)].map((m) => m[1]);
const authEntryHref = preloads.find((href) => /\/assets\/auth-entry-[^/]+\.js$/.test(href));
const bodyEntryHref = preloads.find((href) => /\/assets\/matrix-entry-[^/]+\.js$/.test(href));

// Static import closure of a built chunk (relative "./x.js" imports only; dynamic import() is not followed).
function staticClosure(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const source = readFileSync(file, "utf8");
  for (const match of source.matchAll(/(?:^|[;\n}])\s*import\s*(?:[\w${},*\s]+from\s*)?["'](\.\/[^"']+\.js)["']/g)) {
    staticClosure(path.join(path.dirname(file), match[1]), seen);
  }
  return seen;
}
const bytes = (files) => [...files].reduce((total, file) => total + statSync(file).size, 0);

test("P681 index.html preloads the sign-in entry, the app body and their CSS by their built names", () => {
  assert.ok(authEntryHref, "auth-entry is preloaded");
  assert.ok(bodyEntryHref, "matrix-entry (app body) is preloaded");
  for (const href of [...preloads, ...stylePreloads]) assert.ok(existsSync(assetFile(href)), `${href} is a built file`);
  assert.ok(stylePreloads.some((href) => /\/assets\/matrix-entry-[^/]+\.css$/.test(href)), "the app body CSS is preloaded");
  assert.ok(builtHtml.indexOf(authEntryHref) < builtHtml.indexOf("<body"), "preloads are in <head>");
});

test("P681 the sign-in entry does not contain or statically load the app body", () => {
  const authClosure = staticClosure(assetFile(authEntryHref));
  const bodyFile = assetFile(bodyEntryHref);
  assert.equal(authClosure.has(bodyFile), false, "the app body is only a dynamic import of the sign-in entry");
  const authSource = readFileSync(assetFile(authEntryHref), "utf8");
  assert.match(authSource, /import\(["'][^"']*matrix-entry-[^"']+\.js["']\)|matrix-entry-[^"']+\.js/,
    "the sign-in entry starts the app body download");
  const bodyClosure = staticClosure(bodyFile);
  const authOnly = [...authClosure].filter((file) => !bodyClosure.has(file));
  const authBytes = bytes(authClosure);
  const bodyBytes = bytes(bodyClosure);
  console.log(JSON.stringify({ auth_closure_bytes: authBytes, auth_only_bytes: bytes(authOnly), body_closure_bytes: bodyBytes,
    auth_files: authClosure.size, body_files: bodyClosure.size }));
  assert.ok(authBytes < bodyBytes * 0.5, `sign-in closure ${authBytes} B is well below the app body ${bodyBytes} B`);
  // The Matrix client is part of the app body only.
  for (const file of authClosure) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /matrix_sdk_crypto_wasm|MatrixClient\.prototype|createRoomTimeline/, path.basename(file));
  }
});

test("P681 one loading card: the React card has index.html's markup, text and classes", () => {
  const html = read("index.html");
  const card = read("src/oysterun/OysterunPageLoadingCard.tsx");
  for (const className of ["oysterun-web-chat-loading-shell", "oysterun-web-chat-loading-card", "oysterun-web-chat-loading-mark",
    "oysterun-web-chat-loading-eyebrow", "oysterun-web-chat-loading-title", "oysterun-web-chat-loading-copy"]) {
    assert.ok(html.includes(`class="${className}"`), `index.html ${className}`);
    assert.ok(card.includes(`className="${className}"`), `React card ${className}`);
  }
  assert.match(html, /<div class="oysterun-web-chat-loading-eyebrow">Oysterun<\/div>/);
  assert.match(card, /<div className="oysterun-web-chat-loading-eyebrow">Oysterun<\/div>/);
  assert.match(html, /<h1 class="oysterun-web-chat-loading-title">Opening Oysterun\.\.\.<\/h1>/);
  assert.match(card, /title = 'Opening Oysterun\.\.\.'/);
  assert.match(html, /<p class="oysterun-web-chat-loading-copy">Loading sessions\.\.\.<\/p>/);
  assert.match(card, /copy = 'Loading sessions\.\.\.'/);
  // The card is styled in index.html only, with the system font, so it never changes typeface.
  const shellStyle = html.slice(html.indexOf(".oysterun-web-chat-loading-shell {"), html.indexOf(".oysterun-web-chat-loading-card {"));
  assert.doesNotMatch(shellStyle, /Inter/);
  const boundary = read("src/oysterun/OysterunHostAuthBoundary.tsx");
  assert.match(boundary, /<OysterunPageLoadingCard\n\s+authCheck/);
  assert.doesNotMatch(boundary, /oysterun-host-auth-check-card/);
});

test("P681 wiring: index -> sign-in entry -> app body; the body only renders inside the sign-in check", () => {
  assert.match(read("src/index.tsx"), /import\('\.\/auth-entry'\)/);
  const authEntry = read("src/auth-entry.tsx");
  assert.match(authEntry, /const appBody = import\('\.\/matrix-entry'\);/, "the body download starts at once");
  // P681 verify R1: the body's loading card keeps the P509 load watch (test-p681-p509-watcher.tsx).
  assert.match(authEntry, /<OysterunHostAuthBoundary>\s*<OysterunAppBodyLoadBoundary isLoadError=\{[^\n]*\}>\s*<Suspense fallback=\{<OysterunPageLoadingCard watchPageLoad \/>\}>\s*<AppBody \/>/);
  assert.match(authEntry, /__oysterunPageLoad\?\.fail\(/, "P509: a body that fails to load shows Reload");
  const body = read("src/matrix-entry.tsx");
  assert.doesNotMatch(body, /createRoot|OysterunHostAuthBoundary/);
  assert.match(body, /export default App;/);
  // P509 Reload refetches both main scripts by name.
  assert.match(read("index.html"), /\/assets\\\/\(\?:matrix\|auth\)-entry-/);
});
