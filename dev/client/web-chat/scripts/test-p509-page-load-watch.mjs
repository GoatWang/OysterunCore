import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

// P509: the page shown before the app starts. It runs the real watch script from index.html on a controlled clock:
// slow but working loads never fail, a real load error and a load with no progress show "could not load" with
// Reload, and nothing is aborted.
const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const authEntryTsx = await readFile(new URL('../src/auth-entry.tsx', import.meta.url), 'utf8');
const watchScript = html.match(/<script>\s*(\/\/ P509:[\s\S]*?)<\/script>/)?.[1];
assert.ok(watchScript, 'index.html has the P509 watch script');
const shellMarkup = html.match(/<div id="root">[\s\S]*?<div id="portalContainer">/)?.[0];
assert.ok(shellMarkup, 'index.html has the loading page');

function page({ head = '', app = false, platform = 'ios' } = {}) {
  const dom = new JSDOM(`<!doctype html><head>${head}</head><body>${shellMarkup}</div></body>`, {
    url: 'https://host.test/app/sessions',
    runScripts: 'outside-only',
  });
  const win = dom.window;
  const fetches = [];
  let reloads = 0;
  let fetchResult = () => Promise.resolve({ ok: true });
  win.__testFetch = (url, init) => {
    fetches.push({ url, cache: init?.cache });
    return fetchResult(url);
  };
  win.__testReload = () => {
    reloads += 1;
  };
  const replaced = [];
  const cleared = [];
  win.__testReplace = (url) => replaced.push(url);
  const timeouts = [];
  win.__testSetTimeout = (fn, ms) => timeouts.push({ fn, ms });
  if (app)
    win.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => platform,
      Plugins: { OysterunDashboardAuth: { clear: (options) => (cleared.push(options), Promise.resolve()) } },
    };
  let now = 0;
  const intervals = [];
  win.Date.now = () => now;
  win.setInterval = (fn, ms) => intervals.push({ fn, ms, next: ms }) && intervals.length;
  win.clearInterval = (id) => { if (intervals[id - 1]) intervals[id - 1].fn = null; };
  // The page's own import() and full reload, observed (the script text is otherwise unchanged).
  win.eval(
    watchScript
      .replace(/\bfetch\(/g, '__testFetch(')
      .replace(/window\.location\.reload\(\)/g, '__testReload()')
      .replace(/window\.location\.replace\(/g, '__testReplace(')
      .replace(/window\.setTimeout\(/g, '__testSetTimeout(')
  );
  const advance = (ms) => {
    const end = now + ms;
    while (now < end) {
      now += 500;
      intervals.forEach((t) => t.fn && now >= t.next && (t.next += t.ms, t.fn()));
    }
  };
  const shell = () => win.document.getElementById('oysterun-web-chat-pre-react-loading');
  const view = () => {
    const el = shell();
    if (!el) return { gone: true };
    return {
      stage: el.getAttribute('data-oysterun-loading-stage'),
      title: el.querySelector('.oysterun-web-chat-loading-title').textContent,
      copy: el.querySelector('.oysterun-web-chat-loading-copy').textContent,
      reload: !el.querySelector('.oysterun-web-chat-loading-reload').hidden,
      ...(el.querySelector('.oysterun-web-chat-loading-logout').hidden ? {} : { logout: true }),
      failure: el.getAttribute('data-oysterun-loading-failure'),
    };
  };
  // The app started: createRoot().render() replaces the loading page.
  const appStarts = () => win.document.getElementById('root').replaceChildren();
  return {
    win,
    advance,
    view,
    appStarts,
    load: win.__oysterunPageLoad,
    fetches,
    replaced,
    cleared,
    timeouts,
    reloads: () => reloads,
    setFetchResult: (fn) => {
      fetchResult = fn;
    },
  };
}

let cases = 0;
const check = (name, fn) => {
  cases += 1;
  fn();
  console.log(`PASS ${name}`);
};

check('normal load (2 s): unchanged page, no note, no error', () => {
  const p = page();
  p.advance(2000);
  assert.deepEqual(
    { stage: p.view().stage, title: p.view().title, reload: p.view().reload },
    { stage: 'document_shell', title: 'Opening Oysterun...', reload: false }
  );
  p.appStarts();
  p.advance(120000);
  assert.equal(p.view().gone, true);
});

for (const seconds of [20, 40]) {
  check(`slow but working load (${seconds} s): "still loading" note, never an error`, () => {
    const p = page();
    p.advance(9500);
    assert.equal(p.view().stage, 'document_shell', 'no note before 10 s');
    p.advance(1000);
    assert.equal(p.view().stage, 'still_loading');
    assert.equal(p.view().title, 'Still opening Oysterun...');
    assert.equal(p.view().reload, false);
    p.load.progress(); // handoff / cookie restore / first script done
    p.advance(seconds * 1000 - 10500);
    assert.equal(p.view().reload, false, 'no error while it still works');
    p.appStarts();
    p.advance(120000);
    assert.equal(p.view().gone, true);
  });
}

check('real load error (main script or its style failed): "could not load" with Reload at once', () => {
  const p = page();
  p.advance(3000);
  p.load.fail('TypeError');
  assert.deepEqual(p.view(), {
    stage: 'failed',
    title: 'Oysterun could not load',
    copy: 'Check your connection, then reload the page.',
    reload: true,
    failure: 'TypeError',
  });
});

check('Vite preload error event: the same message', () => {
  const p = page();
  p.win.dispatchEvent(new p.win.Event('vite:preloadError'));
  assert.equal(p.view().stage, 'failed');
  assert.equal(p.view().failure, 'preload_error');
});

check('never settles: no progress for 60 s -> "could not load" with Reload; nothing before', () => {
  const p = page();
  p.load.progress();
  p.advance(59500);
  assert.equal(p.view().stage, 'still_loading');
  p.advance(500);
  assert.equal(p.view().stage, 'failed');
  assert.equal(p.view().failure, 'no_progress');
  assert.equal(p.view().reload, true);
});

check('App handoff exchange that never answers: still loading at 10 s, the message at 60 s', () => {
  const p = page(); // the handoff promise never settles, so no progress is reported
  p.advance(10000);
  assert.equal(p.view().stage, 'still_loading');
  p.advance(50000);
  assert.equal(p.view().stage, 'failed');
});

check('progress resets the 60 s limit', () => {
  const p = page();
  p.advance(50000);
  p.load.progress();
  p.advance(50000);
  assert.equal(p.view().stage, 'still_loading');
  p.advance(10000);
  assert.equal(p.view().stage, 'failed');
});

check('the app arriving after the message still replaces it (nothing was aborted)', () => {
  const p = page();
  p.advance(61000);
  assert.equal(p.view().stage, 'failed');
  p.appStarts();
  assert.equal(p.view().gone, true);
});

check('the Reload button asks the watch (a full reload when the watch is missing)', () => {
  const button = new JSDOM(shellMarkup).window.document.querySelector('[data-oysterun-loading-reload]');
  assert.equal(
    button.getAttribute('onclick'),
    'window.__oysterunPageLoad ? window.__oysterunPageLoad.reload() : window.location.reload()'
  );
  assert.equal(button.textContent.trim(), 'Reload');
});

const MAIN = 'https://host.test/app/chat-assets/assets/matrix-entry-AbC123.js';
const STYLE = 'https://host.test/app/chat-assets/assets/matrix-entry-XyZ789.css';
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

await (async () => {
  cases += 1;
  // Corrections 1 and 2: after a failed main script, Reload refreshes its normal address (and its style) in the HTTP
  // cache, then reloads the page; the app never runs from a second address (F2), and the App's web view gets a fresh
  // main script (F1).
  const p = page({ head: `<link rel="modulepreload" href="${MAIN}"><link rel="stylesheet" href="${STYLE}">` });
  p.load.fail('TypeError');
  p.load.reload();
  assert.deepEqual(
    p.fetches.map((f) => [f.url, f.cache]),
    [[MAIN, 'reload'], [STYLE, 'reload']],
    'the normal addresses, bypassing the HTTP cache'
  );
  assert.equal(p.view().stage, 'retrying');
  assert.equal(p.view().title, 'Opening Oysterun...');
  assert.equal(p.view().reload, false);
  assert.equal(p.reloads(), 0, 'the page reloads after the refresh');
  await flush();
  await flush();
  assert.equal(p.reloads(), 1);
  console.log('PASS correction 2: Reload refreshes the main script at its normal address, then reloads the page');
})();

await (async () => {
  cases += 1;
  const p = page({ head: `<link rel="modulepreload" href="${MAIN}">` });
  p.setFetchResult(() => Promise.reject(new TypeError('offline')));
  p.load.fail('TypeError');
  p.load.reload();
  await flush();
  await flush();
  assert.equal(p.reloads(), 1, 'a failed refresh still reloads the page');
  console.log('PASS correction 2: a refresh that fails still reloads the page');
})();

check('correction 2: the address found from resource timing when there is no preload link', () => {
  const p = page();
  p.win.performance.getEntriesByType = (type) => (type === 'resource' ? [{ name: `${MAIN}?x=1` }] : []);
  p.load.fail('TypeError');
  p.load.reload();
  assert.deepEqual(p.fetches.map((f) => f.url), [MAIN], 'query removed, the normal address');
});

check('correction 2: no progress (a hang) and no known main script: a page reload at once, nothing fetched', () => {
  const hang = page({ head: `<link rel="modulepreload" href="${MAIN}">` });
  hang.advance(61000);
  assert.equal(hang.view().failure, 'no_progress');
  hang.load.reload();
  assert.deepEqual([hang.fetches.length, hang.reloads()], [0, 1]);
  const unknown = page();
  unknown.load.fail('TypeError');
  unknown.load.reload();
  assert.deepEqual([unknown.fetches.length, unknown.reloads()], [0, 1]);
});

check('correction 2 (F2): the app never runs from a second address; only Reload bypasses the cache', () => {
  const watch = html.slice(html.indexOf('// P509:'), html.indexOf('window.global ||= window;'));
  assert.doesNotMatch(watch, /oysterun_retry|\bimport\(/, 'no one-time address and no in-page import');
  assert.equal(watch.split('cache: "reload"').length - 1, 1, 'one place bypasses the cache');
  assert.ok(watch.indexOf('cache: "reload"') > watch.indexOf('const reload = () => {'), 'inside reload()');
  const chain = html.slice(html.indexOf('const progress = () => window.__oysterunPageLoad?.progress();'));
  assert.doesNotMatch(chain, /cache: "reload"|oysterun_retry/, 'normal loads keep the cached main script');
});

// P514 (Owner Q-2 B): in the App, "could not load" also offers the existing "Log out and open login".
const settleLogout = () => new Promise((resolve) => setImmediate(resolve));
check('P514 browser: "could not load" keeps Reload only', () => {
  const p = page();
  p.load.fail('TypeError');
  assert.equal(p.view().reload, true);
  assert.equal(p.view().logout, undefined);
});

check('P514 App: the button appears beside Reload only on "could not load"', () => {
  const p = page({ app: true });
  p.advance(10500);
  assert.equal(p.view().stage, 'still_loading');
  assert.equal(p.view().logout, undefined, 'not while still loading');
  p.load.fail('no_progress');
  assert.equal(p.view().reload, true);
  assert.equal(p.view().logout, true);
  const button = p.win.document.querySelector('[data-oysterun-loading-logout]');
  assert.equal(button.textContent.trim(), 'Log out and open login');
  assert.equal(button.previousElementSibling.getAttribute('data-oysterun-loading-reload'), 'true');
});

const appLogout = async (hostAnswers, platform = 'ios') => {
  const p = page({ app: true, platform });
  p.win.localStorage.setItem('oysterun_token', 'tok');
  p.setFetchResult(() => (hostAnswers ? Promise.resolve({ ok: true }) : new Promise(() => {})));
  p.load.fail('TypeError');
  // jsdom 'outside-only' does not run onclick attributes: check the wiring, then call what it calls.
  assert.equal(
    p.win.document.querySelector('[data-oysterun-loading-logout]').getAttribute('onclick'),
    'window.__oysterunPageLoad?.logOutAndOpenLogin()'
  );
  p.load.logOutAndOpenLogin();
  await settleLogout();
  return p;
};
cases += 1;
{
  const p = await appLogout(true);
  assert.deepEqual(p.fetches.at(-1), { url: '/auth/logout', cache: undefined });
  assert.deepEqual(JSON.parse(JSON.stringify(p.cleared)), [{ origin: 'https://host.test' }]);
  assert.equal(p.win.localStorage.getItem('oysterun_token'), null);
  assert.deepEqual([...p.replaced], ['capacitor://localhost/index.html?logged_out=1']);
  console.log('PASS P514 App: the button logs out, forgets both saved sign-ins and opens the App sign-in page');
}
cases += 1;
{
  const p = await appLogout(false);
  assert.equal(p.replaced.length, 0, 'waits for the Host first');
  assert.equal(p.timeouts.at(-1).ms, 3000);
  p.timeouts.at(-1).fn();
  await settleLogout();
  assert.deepEqual([...p.replaced], ['capacitor://localhost/index.html?logged_out=1']);
  assert.equal(p.win.localStorage.getItem('oysterun_token'), null);
  console.log('PASS P514 App: an unreachable Host does not hold the user for more than 3 s');
}
cases += 1;
{
  const p = await appLogout(true, 'android');
  assert.deepEqual([...p.replaced], ['https://localhost/index.html?logged_out=1']);
  assert.equal(p.win.localStorage.getItem('oysterun_token'), null);
  console.log('PASS P598 Android App: the button opens the Android App sign-in page at https://localhost');
}

// Wiring: the module chain reports progress and failure; index.tsx reports a failed main script.
const indexTsx = await readFile(new URL('../src/index.tsx', import.meta.url), 'utf8');
check('wiring: index.html module chain and index.tsx report to the watch', () => {
  const chain = html.slice(html.indexOf('const progress = () => window.__oysterunPageLoad?.progress();'));
  assert.match(chain, /window\.__oysterunAppHandoffPromise\?\.then\(progress\);/);
  assert.match(
    chain,
    /\]\)\s*\.then\(progress\)\s*\.then\(\(\) => import\("\.\/src\/index\.tsx"\)\)\s*\.then\(progress\)\s*\.catch\(\(error\) => window\.__oysterunPageLoad\?\.fail/
  );
  // P681: index.tsx loads the sign-in entry, which loads the app body and reports its failure the same way.
  assert.match(indexTsx, /import\('\.\/auth-entry'\)\.catch\(/);
  assert.match(authEntryTsx, /appBody\.catch\([\s\S]*__oysterunPageLoad\?\.fail\(/);
  assert.match(indexTsx, /__oysterunPageLoad\?\.fail\(/);
  assert.doesNotMatch(html.slice(html.indexOf('// P509:')), /AbortController|\.abort\(/, 'nothing is aborted');
});

console.log(`${cases}/${cases} P509 page load checks passed`);
