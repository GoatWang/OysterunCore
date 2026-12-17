import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// P681 regression R1 (team-verifier3): signed in, when the app body (matrix-entry) fails to load after the sign-in
// entry replaced index.html's loading page, P509's "could not load" with Reload must still appear, with P509's
// timing. The real watch script from index.html runs on a controlled clock; the real OysterunPageLoadingCard
// (the app body's loading card) is rendered with React into the same page.

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const watchScript = html.match(/<script>\s*(\/\/ P509:[\s\S]*?)<\/script>/)?.[1];
assert.ok(watchScript, 'index.html has the P509 watch script');
const shellMarkup = html.match(/<div id="root">[\s\S]*?<div id="portalContainer">/)?.[0];
assert.ok(shellMarkup);
const MAIN = 'https://host.test/app/chat-assets/assets/matrix-entry-AbC123.js';
const AUTH = 'https://host.test/app/chat-assets/assets/auth-entry-QwE456.js';

let React: typeof import('react').default;
let act: typeof import('react-dom/test-utils').act;
let createRoot: typeof import('react-dom/client').createRoot;
let OysterunPageLoadingCard: typeof import('../src/oysterun/OysterunPageLoadingCard').OysterunPageLoadingCard;
let OysterunAppBodyLoadBoundary: typeof import('../src/oysterun/OysterunAppBodyLoadBoundary').OysterunAppBodyLoadBoundary;

function page() {
  const dom = new JSDOM(
    `<!doctype html><head><link rel="modulepreload" href="${AUTH}"><link rel="modulepreload" href="${MAIN}"></head><body>${shellMarkup}</div></body>`,
    { url: 'https://host.test/app/sessions', runScripts: 'outside-only', pretendToBeVisual: true }
  );
  const win = dom.window;
  const fetches: Array<{ url: string; cache?: string }> = [];
  let reloads = 0;
  (win as unknown as Record<string, unknown>).__testFetch = (url: string, init?: { cache?: string }) => {
    fetches.push({ url, cache: init?.cache });
    return Promise.resolve({ ok: true });
  };
  (win as unknown as Record<string, unknown>).__testReload = () => {
    reloads += 1;
  };
  let now = 0;
  const intervals: Array<{ fn: (() => void) | null; ms: number; next: number }> = [];
  win.Date.now = () => now;
  (win as unknown as { setInterval: unknown }).setInterval = (fn: () => void, ms: number) =>
    intervals.push({ fn, ms, next: ms });
  (win as unknown as { clearInterval: unknown }).clearInterval = (id: number) => {
    if (intervals[id - 1]) intervals[id - 1].fn = null;
  };
  win.eval(
    watchScript!
      .replace(/\bfetch\(/g, '__testFetch(')
      .replace(/window\.location\.reload\(\)/g, '__testReload()')
  );
  const advance = (ms: number) => {
    const end = now + ms;
    while (now < end) {
      now += 500;
      intervals.forEach((t) => t.fn && now >= t.next && ((t.next += t.ms), t.fn()));
    }
  };
  const globals = globalThis as Record<string, unknown>;
  globals.window = win;
  globals.document = win.document;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  const root = win.document.getElementById('root')!;
  let reactRoot: ReturnType<typeof createRoot> | null = null;
  const render = async (node: React.ReactNode) => {
    await act(async () => {
      if (!reactRoot) reactRoot = createRoot(root); // replaces index.html's loading page, as React does
      reactRoot.render(node);
    });
  };
  const view = () => {
    const el = win.document.getElementById('oysterun-web-chat-pre-react-loading');
    if (!el) return { gone: true };
    return {
      stage: el.getAttribute('data-oysterun-loading-stage'),
      title: el.querySelector('.oysterun-web-chat-loading-title')!.textContent,
      reload: !(el.querySelector('.oysterun-web-chat-loading-reload') as HTMLButtonElement).hidden,
      failure: el.getAttribute('data-oysterun-loading-failure'),
    };
  };
  const load = (win as unknown as { __oysterunPageLoad: Record<string, (...a: unknown[]) => void> }).__oysterunPageLoad;
  return { win, advance, render, view, load, fetches, reloads: () => reloads, unmount: () => act(async () => reactRoot?.unmount()) };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
let passed = 0;
const check = async (name: string, fn: () => Promise<void>) => {
  await fn();
  passed += 1;
  console.log(`PASS ${name}`);
};

// React needs a DOM global before it loads.
const boot = new JSDOM('<!doctype html><body></body>');
(globalThis as Record<string, unknown>).window = boot.window;
(globalThis as Record<string, unknown>).document = boot.window.document;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: boot.window.navigator });
React = (await import('react')).default;
({ act } = await import('react-dom/test-utils'));
({ createRoot } = await import('react-dom/client'));
({ OysterunPageLoadingCard } = await import('../src/oysterun/OysterunPageLoadingCard'));
({ OysterunAppBodyLoadBoundary } = await import('../src/oysterun/OysterunAppBodyLoadBoundary'));
const Card = () => <OysterunPageLoadingCard watchPageLoad />;
const SignIn = () => <div id="login">Sign in</div>;

// The structure auth-entry renders: the body is lazy; a body that fails to load makes lazy() throw its error.
function appTree(p: ReturnType<typeof page>, body: Promise<{ default: React.ComponentType }>) {
  let loadError: unknown = null;
  body.catch((error: Error) => {
    loadError = error;
    p.load.fail(error?.name || 'load_error');
  });
  const Body = React.lazy(() => body);
  return (
    <OysterunAppBodyLoadBoundary isLoadError={(error) => error !== null && error === loadError}>
      <React.Suspense fallback={<OysterunPageLoadingCard watchPageLoad />}>
        <Body />
      </React.Suspense>
    </OysterunAppBodyLoadBoundary>
  );
}

await check('signed in, real tree: the lazy app body fails to load -> "could not load" with Reload (not a blank page)', async () => {
  const p = page();
  const failing = Promise.reject(Object.assign(new TypeError('Failed to fetch dynamically imported module'), {}));
  await p.render(appTree(p, failing));
  await act(async () => {
    await flush();
  });
  assert.deepEqual(p.view(), { stage: 'failed', title: 'Oysterun could not load', reload: true, failure: 'TypeError' });
  await p.unmount();
});

await check('signed in, real tree: a body still loading shows the loading card; another render error is not hidden', async () => {
  const p = page();
  await p.render(appTree(p, new Promise(() => {})));
  assert.equal(p.view().stage, 'document_shell');
  await p.unmount();
  const q = page();
  const Crash = () => {
    throw new Error('render crash');
  };
  const boundaryOnly = (
    <OysterunAppBodyLoadBoundary isLoadError={() => false}>
      <Crash />
    </OysterunAppBodyLoadBoundary>
  );
  const originalError = console.error;
  console.error = () => {};
  let thrown: unknown = null;
  try {
    await q.render(boundaryOnly);
  } catch (error) {
    thrown = error;
  } finally {
    console.error = originalError;
  }
  assert.equal(q.view().gone, true, 'a render crash is not turned into the loading card');
  assert.ok(thrown === null || String(thrown).includes('render crash'));
});

await check('signed in: the app body fails to load after the sign-in entry took over -> "could not load" with Reload at once', async () => {
  const p = page();
  p.advance(2000);
  await p.render(<Card />); // signed in: the app body's loading card while the body loads
  assert.equal(p.view().stage, 'document_shell');
  assert.equal(p.view().reload, false);
  p.load.fail('TypeError'); // auth-entry: import('./matrix-entry') rejected
  assert.deepEqual(p.view(), { stage: 'failed', title: 'Oysterun could not load', reload: true, failure: 'TypeError' });
  await p.unmount();
});

await check('the body failed while the sign-in check was on screen: the card shows it when it appears', async () => {
  const p = page();
  await p.render(<div id="auth-check">Checking sign-in</div>);
  p.load.fail('TypeError');
  assert.equal(p.view().gone, true, 'nothing on the sign-in check page');
  await p.render(<Card />);
  assert.equal(p.view().stage, 'failed');
  assert.equal(p.view().reload, true);
  await p.unmount();
});

await check('a slow body after sign-in: "Still opening" at 10 s, "could not load" after 60 s without progress', async () => {
  const p = page();
  await p.render(<Card />);
  p.advance(9500);
  assert.equal(p.view().stage, 'document_shell');
  p.advance(1000);
  assert.equal(p.view().title, 'Still opening Oysterun...');
  assert.equal(p.view().reload, false);
  p.advance(49500);
  assert.equal(p.view().stage, 'failed');
  assert.equal(p.view().failure, 'no_progress');
  await p.unmount();
});

await check('Reload on the app body card fetches auth-entry and matrix-entry again, then reloads the page', async () => {
  const p = page();
  await p.render(<Card />);
  p.load.fail('TypeError');
  const button = p.win.document.querySelector('[data-oysterun-loading-reload]') as HTMLButtonElement;
  await act(async () => {
    button.dispatchEvent(new p.win.MouseEvent('click', { bubbles: true }));
  });
  await flush();
  await flush();
  assert.deepEqual(p.fetches.map((f) => [f.url, f.cache]).sort(), [[AUTH, 'reload'], [MAIN, 'reload']]);
  assert.equal(p.reloads(), 1);
  await p.unmount();
});

await check('the body loaded: the watch ends, later failures and timers change nothing', async () => {
  const p = page();
  await p.render(<Card />);
  p.load.done();
  p.load.fail('TypeError');
  p.advance(120000);
  assert.equal(p.view().stage, 'document_shell');
  assert.equal(p.view().reload, false);
  await p.unmount();
});

await check('signed out: the login page stays as it is when the body fails in the background', async () => {
  const p = page();
  await p.render(<SignIn />);
  p.load.fail('TypeError');
  p.advance(5000);
  assert.ok(p.win.document.getElementById('login'), 'login page unchanged');
  assert.equal(p.view().gone, true);
  await p.unmount();
});

await check('auth-entry wires the watch: done when the body loads, fail when it does not; the body card watches', async () => {
  const source = readFileSync(new URL('../src/auth-entry.tsx', import.meta.url), 'utf8');
  assert.match(source, /appBody\.catch\([\s\S]*__oysterunPageLoad\?\.fail\(\s*error\?\.name \|\| 'load_error'/);
  assert.match(source, /appBody\.then\(\s*\(\) => [^\n]*__oysterunPageLoad\?\.done\?\.\(\),\s*\(\) => undefined\s*\)/);
  assert.match(source, /<OysterunAppBodyLoadBoundary isLoadError=\{\(error\) => error !== null && error === appBodyLoadError\}>\s*<Suspense fallback=\{<OysterunPageLoadingCard watchPageLoad \/>\}>\s*<AppBody \/>/);
  assert.match(source, /appBody\.catch\(\(error: Error\) => \{\s*appBodyLoadError = error;/);
});

console.log(`p681 P509 watch after the sign-in entry: ${passed} passed`);
process.exit(0);
