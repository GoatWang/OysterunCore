// P598: the Android back key follows the App's ← map (OysterunAndroidBackKey.ts) and the App start page URL is per
// platform (OysterunDevice.ts getOysterunAppStartPageUrl).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import ts from 'typescript';

const transpile = (path) =>
  ts.transpileModule(readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;

// P648: the back key's target without ← depends on the page; the default is a Session's Chat.
function loadBackKey({ android = true, url = 'https://host.test/app/sessions/s1/chat' } = {}) {
  const dom = new JSDOM(
    '<!doctype html><body><div id="root"></div><div id="portalContainer"></div></body>',
    { url }
  );
  const { window } = dom;
  // jsdom has no layout: an element is shown unless it or an ancestor is [hidden].
  window.Element.prototype.getClientRects = function getClientRects() {
    return this.closest('[hidden]') ? [] : [{}];
  };
  const calls = { minimize: 0, listeners: [] };
  const App = {
    minimizeApp: async () => {
      calls.minimize += 1;
    },
    addListener: async (name, listener) => {
      calls.listeners.push({ name, listener });
      return { remove: async () => {} };
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(transpile('oysterun/OysterunAndroidBackKey.ts'), {
    module,
    exports: module.exports,
    window,
    document: window.document,
    KeyboardEvent: window.KeyboardEvent,
    HTMLElement: window.HTMLElement,
    PopStateEvent: window.PopStateEvent,
    Promise,
    WeakSet,
    require: (id) =>
      id === '@capacitor/app'
        ? { App }
        : id === './device/OysterunDevice'
        ? { isOysterunAndroidApp: () => android }
        : id === './OysterunEntryDestination'
        ? { OYSTERUN_SESSIONS_ENTRY_PATH: '/app/sessions' }
        : (() => {
            throw new Error(`unexpected import ${id}`);
          })(),
  });
  return { ...module.exports, window, document: window.document, calls };
}

function add(document, html, parent = document.getElementById('root')) {
  const holder = document.createElement('div');
  holder.innerHTML = html;
  const element = holder.firstElementChild;
  parent.appendChild(element);
  return element;
}

test('an open menu in #portalContainer closes with Escape before anything else', async () => {
  const k = loadBackKey();
  add(k.document, '<button data-oysterun-back-action="primary">←</button>');
  const menu = add(
    k.document,
    '<div class="menu"><button>Session Profile</button></div>',
    k.document.getElementById('portalContainer')
  );
  let escapes = 0;
  k.document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    escapes += 1;
    menu.remove();
  });
  const step = k.decideOysterunBackKeyStep();
  assert.equal(step.kind, 'close_overlay');
  await k.runOysterunBackKeyStep(step);
  assert.equal(escapes, 1);
  assert.equal(k.calls.minimize, 0);
  assert.equal(k.decideOysterunBackKeyStep().kind, 'back_action');
});

test('an ARIA modal drawer counts as an overlay; a hidden one does not', () => {
  const k = loadBackKey();
  const drawer = add(k.document, '<aside role="dialog" aria-modal="true">Sessions</aside>');
  assert.equal(k.decideOysterunBackKeyStep().kind, 'close_overlay');
  drawer.hidden = true;
  assert.equal(k.decideOysterunBackKeyStep().kind, 'first_level');
});

test('an overlay that Escape does not close is skipped in the same press and afterwards', async () => {
  const k = loadBackKey();
  add(k.document, '<ul role="listbox"><li>always visible</li></ul>');
  const back = add(k.document, '<button data-oysterun-back-action="primary">←</button>');
  let clicks = 0;
  back.addEventListener('click', () => {
    clicks += 1;
  });
  await k.runOysterunBackKeyStep(k.decideOysterunBackKeyStep());
  assert.equal(clicks, 1);
  assert.equal(k.decideOysterunBackKeyStep().kind, 'back_action');
});

test('a page with ← does what its ← does; hidden or disabled ← controls are ignored', async () => {
  const k = loadBackKey();
  const hidden = add(
    k.document,
    '<div hidden><button data-oysterun-back-action="primary">←</button></div>'
  );
  const disabled = add(
    k.document,
    '<button data-oysterun-back-action="primary" disabled>←</button>'
  );
  const visible = add(k.document, '<a data-oysterun-back-action="primary" href="#chat">←</a>');
  const clicked = [];
  for (const [name, element] of [
    ['hidden', hidden.firstElementChild],
    ['disabled', disabled],
    ['visible', visible],
  ]) {
    element.addEventListener('click', (event) => {
      event.preventDefault();
      clicked.push(name);
    });
  }
  const step = k.decideOysterunBackKeyStep();
  assert.equal(step.kind, 'back_action');
  await k.runOysterunBackKeyStep(step);
  assert.deepEqual(clicked, ['visible']);
  assert.equal(k.calls.minimize, 0);
});

test('the in-app browser: back is its previous page, then its Close once there is none', () => {
  const k = loadBackKey();
  const previous = add(k.document, '<button data-oysterun-back-action="primary">‹</button>');
  const close = add(k.document, '<button data-oysterun-back-action="exit">×</button>');
  assert.equal(k.decideOysterunBackKeyStep().control, previous);
  previous.disabled = true;
  assert.equal(k.decideOysterunBackKeyStep().control, close);
});

test('a first-level page without ← sends the App to the background (Owner decision point)', async () => {
  const k = loadBackKey();
  assert.equal(k.OYSTERUN_ANDROID_FIRST_LEVEL_BACK, 'background');
  const step = k.decideOysterunBackKeyStep();
  assert.deepEqual(
    { kind: step.kind, action: step.action },
    { kind: 'first_level', action: 'background' }
  );
  await k.runOysterunBackKeyStep(step);
  assert.equal(k.calls.minimize, 1);
});

test('P648: a page without ← that is not the Chat home goes back to the Chat entry', async () => {
  for (const page of [
    '/app/scheduler',
    '/app/settings',
    '/app/usage',
    '/app/explorer',
    '/app/session-setup',
    '/app/terminal',
  ]) {
    const k = loadBackKey({ url: `https://host.test${page}` });
    let popstates = 0;
    k.window.addEventListener('popstate', () => {
      popstates += 1;
    });
    const step = k.decideOysterunBackKeyStep();
    assert.equal(step.kind, 'to_chat', page);
    await k.runOysterunBackKeyStep(step);
    assert.equal(k.window.location.pathname, '/app/sessions', page);
    assert.equal(popstates, 1, page);
    assert.equal(k.calls.minimize, 0, page);
  }
});

test('P648: only the Chat home sends the App to the background', () => {
  for (const page of ['/app', '/app/', '/app/sessions', '/app/sessions/', '/app/sessions/abc/chat']) {
    const k = loadBackKey({ url: `https://host.test${page}` });
    assert.equal(k.decideOysterunBackKeyStep().kind, 'first_level', page);
  }
  // A ← control and an open overlay still come before the Chat entry.
  const k = loadBackKey({ url: 'https://host.test/app/scheduler' });
  const back = add(k.document, '<button data-oysterun-back-action="primary">←</button>');
  assert.equal(k.decideOysterunBackKeyStep().control, back);
  add(k.document, '<div role="dialog">Delete?</div>');
  assert.equal(k.decideOysterunBackKeyStep().kind, 'close_overlay');
});

test('the back listener is installed once and only in the Android App', async () => {
  const web = loadBackKey({ android: false });
  web.installOysterunAndroidBackKey();
  assert.equal(web.calls.listeners.length, 0);
  const k = loadBackKey();
  k.installOysterunAndroidBackKey();
  k.installOysterunAndroidBackKey();
  assert.deepEqual(
    k.calls.listeners.map((entry) => entry.name),
    ['backButton']
  );
  k.calls.listeners[0].listener({ canGoBack: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(k.calls.minimize, 1);
});

function loadDevice(platform) {
  const module = { exports: {} };
  vm.runInNewContext(transpile('oysterun/device/OysterunDevice.ts'), {
    module,
    exports: module.exports,
    require: (id) =>
      id === '@capacitor/core'
        ? {
            Capacitor: { isNativePlatform: () => platform !== 'web', getPlatform: () => platform },
            registerPlugin: () => ({}),
          }
        : id === 'react'
        ? { useEffect: () => {}, useState: (value) => [value, () => {}] }
        : id === './OysterunDevicePolicy'
        ? {}
        : (() => {
            throw new Error(`unexpected import ${id}`);
          })(),
  });
  return module.exports;
}

test('the App start page is capacitor://localhost on iOS and https://localhost on Android', () => {
  assert.equal(loadDevice('ios').getOysterunAppStartPageUrl(), 'capacitor://localhost/index.html');
  assert.equal(loadDevice('android').getOysterunAppStartPageUrl(), 'https://localhost/index.html');
  assert.equal(loadDevice('android').isOysterunAndroidApp(), true);
  assert.equal(loadDevice('ios').isOysterunAndroidApp(), false);
  assert.throws(
    () => loadDevice('web').getOysterunAppStartPageUrl(),
    /only inside the Oysterun App/
  );
});

test('every Route C ← control is marked for the Android back key', () => {
  const marked = {
    'oysterun/surfaces/shared/SharedHostFrame.tsx': 'id="topbar-back-btn"',
    'oysterun/surfaces/mail/MailSurface.tsx': 'id="topbar-back-btn"',
    'oysterun/preview/PreviewSurface.tsx': 'aria-label="Go back"',
    'oysterun/surfaces/loop/LoopSurface.tsx': 'aria-label="Go back"',
    'oysterun/surfaces/utilities/StandaloneUtilitySurfaces.tsx': 'aria-label="Back"',
    'oysterun/surfaces/search/OysterunMessageSearchPage.tsx': 'aria-label="Previous Page"',
    'oysterun/surfaces/explorer/ExplorerSurface.tsx': 'aria-label="Return to Chat"',
    'oysterun/surfaces/explorer/StandaloneBrowseSurfaces.tsx':
      'aria-label="Return to previous page"',
    'oysterun/surfaces/profile/ProfileSurface.tsx': 'aria-label="Return to Chat"',
  };
  for (const [path, anchor] of Object.entries(marked)) {
    const source = readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
    const index = source.indexOf(anchor);
    assert.notEqual(index, -1, `${path}: ${anchor}`);
    const tag = source.slice(source.lastIndexOf('<', index), source.indexOf('>', index) + 1);
    assert.match(tag, /^<OysterunArrow\b/, path);
  }
  const controls = readFileSync(new URL('../src/oysterun/OysterunControls.tsx', import.meta.url), 'utf8');
  assert.match(controls, /data-oysterun-back-action=\{forward \? undefined : 'primary'\}/);
  const chrome = readFileSync(
    new URL('../src/oysterun/surfaces/standalone/OriginalStandaloneChrome.tsx', import.meta.url),
    'utf8'
  );
  assert.match(
    chrome,
    /data-oysterun-back-action=\{kind === 'close' \? 'exit' : undefined\}/
  );
  const bootstrap = readFileSync(
    new URL('../capacitor-bootstrap/index.html', import.meta.url),
    'utf8'
  );
  assert.match(bootstrap, /id="qr-back-button"[\s\S]{0,120}data-oysterun-back-action="primary"/);
  assert.match(bootstrap, /addListener\('backButton'/);
});
function loadSystemBars(android, html) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`);
  const { window } = dom;
  // jsdom has no layout: the "point" is the element marked data-at-top.
  window.document.elementFromPoint = () => window.document.querySelector('[data-at-top]');
  const calls = [];
  const module = { exports: {} };
  vm.runInNewContext(transpile('oysterun/OysterunAndroidSystemBars.ts'), {
    module,
    exports: module.exports,
    console,
    window,
    document: window.document,
    require: (id) =>
      id === '@capacitor/core'
        ? {
            SystemBars: { setStyle: async (options) => calls.push(options.style) },
            SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT' },
          }
        : id === './device/OysterunDevice'
        ? { isOysterunAndroidApp: () => android }
        : (() => {
            throw new Error(`unexpected import ${id}`);
          })(),
  });
  return { ...module.exports, calls, document: window.document };
}

test('Android bar icons follow the colour painted under the status bar (D2), not the stored theme', () => {
  // A dark Chat header: light icons.
  let k = loadSystemBars(
    true,
    '<header style="background-color: rgb(30, 30, 32)"><span data-at-top>Chat</span></header>'
  );
  k.syncOysterunAndroidSystemBars();
  // The same dark theme on a page that stays light (Profile, Mail, ...): dark icons.
  k.document.body.innerHTML =
    '<div style="background-color: rgb(255, 253, 250)"><span data-at-top>Profile</span></div>';
  k.syncOysterunAndroidSystemBars();
  // No change: no new call.
  k.syncOysterunAndroidSystemBars();
  assert.deepEqual([...k.calls], ['DARK', 'LIGHT']);
  // A light gradient header (the Oysterun theme) and a transparent element over it.
  k = loadSystemBars(
    true,
    '<div style="background-image: linear-gradient(180deg, rgb(248, 241, 232), rgb(255, 253, 250))"><span style="background-color: rgba(0, 0, 0, 0)" data-at-top>x</span></div>'
  );
  k.syncOysterunAndroidSystemBars();
  assert.deepEqual([...k.calls], ['LIGHT']);
  assert.equal(k.isOysterunDarkColor({ r: 17, g: 17, b: 17, a: 1 }), true);
  assert.equal(
    k.isOysterunDarkColor(null),
    false,
    'nothing painted: keep dark icons for the light App'
  );
  const web = loadSystemBars(
    false,
    '<header style="background-color: rgb(0, 0, 0)"><span data-at-top>x</span></header>'
  );
  web.syncOysterunAndroidSystemBars();
  assert.deepEqual([...web.calls], []);
  const manager = readFileSync(
    new URL('../src/app/pages/ThemeManager.tsx', import.meta.url),
    'utf8'
  );
  assert.match(
    manager,
    /useEffect\(\(\) => scheduleOysterunAndroidSystemBarsSync\(\), \[routeScopedTheme, pathname\]\)/
  );
  const bootstrap = readFileSync(
    new URL('../capacitor-bootstrap/index.html', import.meta.url),
    'utf8'
  );
  assert.match(
    bootstrap,
    /function openScannerView\(\) \{[\s\S]{0,200}setAndroidSystemBarsStyle\('DARK'\)/
  );
  assert.match(
    bootstrap,
    /function closeScannerView\(\) \{[\s\S]{0,250}setAndroidSystemBarsStyle\('LIGHT'\)/
  );
});

function loadSaveFile(android) {
  const dom = new JSDOM('<!doctype html><body></body>', {
    url: 'https://h-good.tunnel.oysterun.com/app',
  });
  const { window } = dom;
  const calls = [];
  let clicked = null;
  window.HTMLAnchorElement.prototype.click = function click() {
    clicked = { download: this.download, href: this.href };
  };
  const module = { exports: {} };
  vm.runInNewContext(transpile('oysterun/OysterunSaveFile.ts'), {
    module,
    exports: module.exports,
    window,
    document: window.document,
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
    btoa: (text) => Buffer.from(text, 'binary').toString('base64'),
    Uint8Array,
    String,
    require: (id) =>
      id === '@capacitor/core'
        ? {
            registerPlugin: () => ({
              begin: async (o) => (calls.push(['begin', o.filename, o.mimeType]), { id: 'd1' }),
              append: async (o) =>
                calls.push(['append', Buffer.from(o.dataBase64, 'base64').length]),
              finish: async () => (
                calls.push(['finish']), { filename: 'report (1).pdf', location: 'Downloads' }
              ),
              cancel: async () => calls.push(['cancel']),
            }),
          }
        : id === './device/OysterunDevice'
        ? { isOysterunAndroidApp: () => android }
        : (() => {
            throw new Error(`unexpected import ${id}`);
          })(),
  });
  return { ...module.exports, calls, clicked: () => clicked };
}

test('item 11: the Android App saves the bytes through the native Downloads plugin in chunks; a browser keeps <a download>', async () => {
  const k = loadSaveFile(true);
  const bytes = new Uint8Array(1300 * 1024).fill(7);
  const saved = await k.saveOysterunFile(
    new Blob([bytes], { type: 'application/pdf' }),
    'report/.pdf'
  );
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), {
    where: 'downloads',
    filename: 'report (1).pdf',
  });
  assert.deepEqual(JSON.parse(JSON.stringify(k.calls)), [
    ['begin', 'report_.pdf', 'application/pdf'],
    ['append', 524288],
    ['append', 524288],
    ['append', 282624],
    ['finish'],
  ]);
  const web = loadSaveFile(false);
  const result = await web.saveOysterunFile(new Blob(['x']), 'a.txt');
  assert.equal(result.where, 'browser');
  assert.equal(web.clicked().download, 'a.txt');
  assert.deepEqual(JSON.parse(JSON.stringify(web.calls)), []);
});
