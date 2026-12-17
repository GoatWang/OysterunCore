// P658: on iOS WebKit and Android the Session row's ••• keeps its button for VoiceOver and TalkBack (no
// aria-haspopup there); desktop keeps aria-haspopup="menu". The helper is taken from OysterunSessionSwitcher.tsx and
// run against several browsers.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/oysterun/OysterunSessionSwitcher.tsx', import.meta.url), 'utf8');
const start = source.indexOf('function sessionActionsHasPopup()');
const end = source.indexOf('\n}\n', start) + 3;
assert.ok(start > 0 && end > start, 'sessionActionsHasPopup is defined in OysterunSessionSwitcher.tsx');
const helper = ts.transpileModule(source.slice(start, end), {
  compilerOptions: { module: ts.ModuleKind.None, target: ts.ScriptTarget.ES2020 },
}).outputText;

function hasPopup(navigator) {
  const context = navigator === undefined ? {} : { navigator };
  vm.runInNewContext(`${helper}\nresult = sessionActionsHasPopup();`, context);
  return context.result;
}

test('iOS WebKit: the ••• has no aria-haspopup, so iOS keeps its button role', () => {
  for (const userAgent of [
    // The iPhone App (WKWebView) and Safari on iPhone.
    'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  ]) {
    assert.equal(hasPopup({ userAgent, maxTouchPoints: 5 }), undefined, userAgent);
  }
  // iPad reports a Mac user agent but a touch screen.
  assert.equal(hasPopup({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', maxTouchPoints: 5 }), undefined);
});

test('Android (the App WebView and Chrome): the ••• has no aria-haspopup, so TalkBack reaches it', () => {
  for (const userAgent of [
    'Mozilla/5.0 (Linux; Android 16; Pixel 9 Pro XL Build/BP4A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Linux; Android 16; Pixel 9 Pro XL) Chrome/140.0 Mobile',
  ]) {
    assert.equal(hasPopup({ userAgent, maxTouchPoints: 5 }), undefined, userAgent);
  }
});

test('desktop and contexts without navigator keep aria-haspopup="menu"', () => {
  assert.equal(hasPopup({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', maxTouchPoints: 0 }), 'menu');
  assert.equal(hasPopup({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0', maxTouchPoints: 0 }), 'menu');
  assert.equal(hasPopup({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0', maxTouchPoints: 0 }), 'menu');
  assert.equal(hasPopup(undefined), 'menu');
});

test('the Session row ••• uses it, with its name and menu state unchanged', () => {
  assert.match(source, /aria-label=\{`Session actions for \$\{title\}`\}\s*aria-haspopup=\{sessionActionsHasPopup\(\)\}\s*aria-expanded=\{actionsExpanded\}/);
  assert.doesNotMatch(source, /aria-haspopup="menu"/, 'no fixed aria-haspopup left on the row ••• in this file');
});
