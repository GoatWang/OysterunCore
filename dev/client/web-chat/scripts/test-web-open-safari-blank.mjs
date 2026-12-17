import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { formatHostActionError } from '../../../../host-service/user-error-translation.mjs';

const webChat = path.resolve(import.meta.dirname, '..');
const read = (relative) => readFileSync(path.join(webChat, relative), 'utf8');
const compile = (relative) =>
  ts.transpileModule(read(relative), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
const compiled = { exports: {} };
vm.runInNewContext(compile('src/oysterun/surfaces/standalone/openWebsiteBrowser.ts'), {
  module: compiled,
  exports: compiled.exports,
  URL,
});
const { openWebsiteBrowser, websiteBrowserDestination: openWebsiteBrowserDestination } = compiled.exports;
const popupCompiled = { exports: {} };
vm.runInNewContext(compile('src/app/features/room/routeCWebsitePopup.ts'), {
  module: popupCompiled,
  exports: popupCompiled.exports,
  URL,
  require: (id) => {
    if (id === '../../../oysterun/OysterunShellNotice') {
      return { showOysterunShellNotice() {} };
    }
    if (id === '../../../oysterun/oysterunUserError') {
      return { oysterunHostActionErrorText: formatHostActionError };
    }
    throw new Error(`Unexpected popup dependency: ${id}`);
  },
});

const browserPath = '/app/browser?target=%2Fsites%2Fready%2F&source=web&return_path=%2Fapp%2Fweb';
const open = (access, internal = false, directSite = false) => {
  const opened = [];
  const navigated = [];
  let prevented = 0;
  openWebsiteBrowser({
    event: { preventDefault: () => { prevented += 1; } },
    entryPath: '/sites/ready/',
    browserPath,
    access,
    internal,
    directSite,
    origin: 'https://host.example',
    navigate: (route) => navigated.push(route),
    openPopup: (...args) => { opened.push(args); return null; },
  });
  assert.equal(prevented, 1);
  return { opened, navigated };
};

test('P457 public and password sites open the site itself inside the click', () => {
  for (const access of ['public', 'password']) {
    const { opened, navigated } = open(access);
    assert.deepEqual(navigated, []);
    assert.deepEqual(opened, [['https://host.example/sites/ready/', '_blank', 'noopener,noreferrer']]);
  }
});

test('P457 owner_only and any unknown access open the Browser page, never about:blank', () => {
  for (const access of ['owner_only', 'unknown', '', undefined, 'PUBLIC']) {
    const { opened, navigated } = open(access);
    assert.deepEqual(navigated, []);
    assert.deepEqual(opened, [[`https://host.example${browserPath}`, '_blank', 'noopener,noreferrer']]);
  }
});

test('P734 desktop entries open the complete site URL for every access', () => {
  for (const access of ['owner_only', undefined, 'unknown', 'public', 'password']) {
    assert.equal(openWebsiteBrowserDestination('/sites/ready/doc?q=1#section', browserPath, access, true),
      '/sites/ready/doc?q=1#section');
    assert.deepEqual(open(access, false, true).opened,
      [['https://host.example/sites/ready/', '_blank', 'noopener,noreferrer']]);
  }
});

test('P457 the App opens the in-App Browser page for every access and no popup', () => {
  for (const access of ['public', 'password', 'owner_only', 'unknown']) {
    const { opened, navigated } = open(access, true);
    assert.deepEqual(navigated, [browserPath]);
    assert.deepEqual(opened, []);
  }
});

test('BrowserSurface remains the owner-only handoff owner and shows existing handoff errors', () => {
  const website = read('src/oysterun/surfaces/standalone/WebsiteSurface.tsx');
  const browser = read('src/oysterun/surfaces/standalone/BrowserSurface.tsx');
  const host = read('src/oysterun/OysterunHostClient.ts');
  assert.match(website, /getOysterunHostBrowserPath\(entry\.entryPath/);
  assert.match(website, /openWebsiteBrowser\(\{/);
  assert.doesNotMatch(website, /about:blank/);
  assert.match(browser, /runtime\s*\.createHandoff\(currentTarget\)/);
  assert.match(browser, /setError\(formatOysterunWebsiteHandoffError\(cause\)\)/);
  assert.match(host, /hostJson<unknown>\(\s*'\/api\/browser\/handoff'/);
  assert.match(host, /method:\s*'POST'/);
  assert.equal(
    popupCompiled.exports.formatOysterunWebsiteHandoffError({ status: 401 }),
    'Sign in to the Host dashboard to open this website.'
  );
  assert.equal(
    popupCompiled.exports.formatOysterunWebsiteHandoffError(new Error('Failed to fetch')),
    "Couldn't open this website (Failed to fetch). Check your connection and try again."
  );
  assert.equal(
    popupCompiled.exports.formatOysterunWebsiteHandoffError({}),
    "Couldn't open this website."
  );
});

test('P457 the Chat header Website entry uses the same helper and carries the site access', () => {
  const header = read('src/app/features/room/RoomViewHeader.tsx');
  assert.match(header, /openWebsiteBrowser\(\{/);
  assert.match(header, /access: routeCWebsiteTarget\.access/);
  assert.match(header, /browserPath: routeCWebsiteBrowserPath/);
  assert.doesNotMatch(header, /handleOysterunRouteCWebsiteClick/);
  assert.match(read('src/oysterun/OysterunHostClient.ts'), /access: website\.access \?\? undefined,/);
});

test('P457 no entry keeps the blank-tab path', () => {
  const palette = read('src/oysterun/OysterunShortcutController.tsx');
  assert.match(palette, /openWebsiteBrowser\(\{/);
  assert.match(palette, /access: websiteTarget\.access/);
  const mail = read('src/oysterun/surfaces/mail/MailSurface.tsx');
  assert.match(mail, /openWebsiteBrowser\(\{/);
  assert.match(mail, /access: siteAccessOf\(target\)/);
  const helper = read('src/app/features/room/routeCWebsitePopup.ts');
  assert.doesNotMatch(helper, /about:blank|handleOysterunRouteCWebsiteClick/);
});

test('P457 a site link in an HTML Mail carries its destination, no script needed', () => {
  const consumer = read('src/oysterun/surfaces/mail/OriginalMailConsumer.ts');
  assert.doesNotMatch(consumer, /allow-top-navigation/);
  assert.match(consumer, /sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"/);
  assert.match(consumer, /new WeakMap\(\)/);
  // A Mail can write any attribute, so no site-link state lives in its DOM.
  assert.doesNotMatch(consumer, /dataset\.mailSite/);
  assert.match(consumer, /runtime\.siteLink\(target, route\.mailId\)/);
  assert.match(consumer, /refreshSiteLinks\(\)/);
  const mail = read('src/oysterun/surfaces/mail/MailSurface.tsx');
  assert.match(mail, /websiteBrowserDestination\(target, browserPath, siteAccessOf\(target\), isOysterunDesktopBrowser\(\)\)/);
  assert.equal(openWebsiteBrowserDestination('/sites/a/', '/app/browser', 'public'), '/sites/a/');
  assert.equal(openWebsiteBrowserDestination('/sites/a/', '/app/browser', undefined), '/app/browser');
});

test('P605 Owner walk: a Scheduler link in a Mail is a working link (App or P613 desktop in-page hand-off, new tab on Cmd), other app pages stay text', () => {
  const consumer = read('src/oysterun/surfaces/mail/OriginalMailConsumer.ts');
  // P695: the Mail link check lives in mailLinkTarget.js (direct behavior test:
  // test-p695-mail-links.mjs); file preview and Explorer use the same hand-off.
  const linkTarget = read('src/oysterun/surfaces/mail/mailLinkTarget.js');
  assert.match(linkTarget, /export const MAIL_APP_PAGE_PATH = '\/app\/scheduler';/);
  // Kept by the Mail link check, parsed as an app page, and opened through the site-link hand-off.
  assert.match(linkTarget, /resolved\.pathname === MAIL_APP_PAGE_PATH \|\|\n\s*resolved\.pathname\.startsWith\('\/sites\/'\)\n\s*\) \{\n\s*return `\$\{resolved\.pathname\}/);
  assert.match(linkTarget, /MAIL_SAME_PAGE_KINDS = Object\.freeze\(\['app-page', 'file-preview', 'explorer'\]\)/);
  assert.match(consumer, /kind: "app-page",/);
  assert.match(consumer, /const samePage = MAIL_SAME_PAGE_KINDS\.includes\(safeKind\);/);
  // P613: on desktop the Scheduler link keeps its clean address; a plain click opens it in this page
  // through the frame hand-off and Cmd or a middle click opens that address in a new tab.
  assert.match(consumer, /const href = target;/);
  // P687: a website link opens in a new tab on desktop (P457).
  assert.match(consumer, /if \(!appPage\) \{[^]*runtime\.siteLink\(target, route\.mailId\)\.href\);\s*anchor\.setAttribute\("target", "_blank"\);/);
  // Other /app pages are still not linkable from a Mail.
  assert.doesNotMatch(consumer, /resolved\.pathname\.startsWith\("\/app\/"\)/);
  assert.doesNotMatch(linkTarget, /resolved\.pathname\.startsWith\('\/app\/'\)/);
});
