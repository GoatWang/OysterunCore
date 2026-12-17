import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToString } from 'react-dom/server';
import {
  CHUNK_RELOAD_STORAGE_KEY,
  CHUNK_RELOAD_WINDOW_MS,
  isChunkLoadError,
  loadWithChunkReload,
} from '../src/oysterun/lazyWithChunkReload';
import { OysterunRouteErrorView } from '../src/oysterun/OysterunRouteErrorScreen';

// P619: a page left open across a Host update loads a lazily loaded file that is gone (404).
// It reloads once; a second failure within 30 s shows the "could not load" screen; every
// other error is not reloaded and keeps its original text.

const makeDeps = (start: number) => {
  const store = new Map<string, string>();
  const state = { reloads: 0, time: start };
  return {
    state,
    store,
    deps: {
      storage: {
        getItem: (key: string) => (store.has(key) ? (store.get(key) as string) : null),
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
      reload: () => {
        state.reloads += 1;
      },
      now: () => state.time,
    },
  };
};
const webkitError = () => new TypeError('Importing a module script failed.');
const settled = async (promise: Promise<unknown>) =>
  Promise.race([
    promise.then(
      () => 'resolved',
      () => 'rejected'
    ),
    new Promise((resolve) => setTimeout(() => resolve('pending'), 20)),
  ]);
let passed = 0;
const check = async (name: string, body: () => Promise<void> | void) => {
  await body();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
};

await check("the browsers' chunk-load messages are recognised, other errors are not", () => {
  assert.equal(isChunkLoadError(webkitError()), true);
  assert.equal(
    isChunkLoadError(
      new TypeError(
        'Failed to fetch dynamically imported module: https://h/app/chat-assets/assets/TerminalSurface-B1.js'
      )
    ),
    true
  );
  assert.equal(isChunkLoadError(new TypeError('error loading dynamically imported module')), true);
  assert.equal(
    isChunkLoadError(new Error('Unable to preload CSS for /app/chat-assets/assets/x.css')),
    true
  );
  assert.equal(isChunkLoadError(new Error('xterm failed to start')), false);
  assert.equal(isChunkLoadError('Importing a module script failed.'), false);
});

await check('first failure reloads once, stays pending and remembers the attempt', async () => {
  const { state, store, deps } = makeDeps(1_000_000);
  const result = loadWithChunkReload(() => Promise.reject(webkitError()), deps);
  assert.equal(await settled(result), 'pending');
  assert.equal(state.reloads, 1);
  assert.equal(store.get(CHUNK_RELOAD_STORAGE_KEY), '1000000');
});

await check(
  'a failure right after that reload (offline) is shown, with no reload loop',
  async () => {
    const { state, store, deps } = makeDeps(1_000_000);
    store.set(CHUNK_RELOAD_STORAGE_KEY, String(1_000_000 - 5_000));
    await assert.rejects(
      loadWithChunkReload(() => Promise.reject(webkitError()), deps),
      /Importing a module script failed/
    );
    assert.equal(state.reloads, 0);
  }
);

await check('an attempt older than the window does not block a new reload', async () => {
  const { state, store, deps } = makeDeps(1_000_000);
  store.set(CHUNK_RELOAD_STORAGE_KEY, String(1_000_000 - CHUNK_RELOAD_WINDOW_MS - 1));
  assert.equal(
    await settled(loadWithChunkReload(() => Promise.reject(webkitError()), deps)),
    'pending'
  );
  assert.equal(state.reloads, 1);
});

await check('success returns the module and clears the attempt', async () => {
  const { state, store, deps } = makeDeps(1_000_000);
  store.set(CHUNK_RELOAD_STORAGE_KEY, '999999');
  const module = await loadWithChunkReload(() => Promise.resolve({ default: 'Terminal' }), deps);
  assert.deepEqual(module, { default: 'Terminal' });
  assert.equal(store.has(CHUNK_RELOAD_STORAGE_KEY), false);
  assert.equal(state.reloads, 0);
});

await check(
  'an error that is not a chunk-load failure is never reloaded and keeps its error',
  async () => {
    const { state, store, deps } = makeDeps(1_000_000);
    await assert.rejects(
      loadWithChunkReload(() => Promise.reject(new Error('xterm failed to start')), deps),
      /xterm failed to start/
    );
    assert.equal(state.reloads, 0);
    assert.equal(store.has(CHUNK_RELOAD_STORAGE_KEY), false);
  }
);

// The root route's errorElement is OysterunRouteErrorScreen = this view with useRouteError().
const renderRouteError = async (error: unknown) =>
  renderToString(<OysterunRouteErrorView error={error} />);
(globalThis as unknown as { window: unknown }).window = globalThis;

await check(
  'a repeated chunk-load failure shows the existing "could not load" screen with Reload',
  async () => {
    const html = await renderRouteError(webkitError());
    assert.match(html, /Oysterun could not load/);
    assert.match(html, /Check your connection, then reload the page\./);
    assert.match(html, /data-oysterun-loading-reload="true"[^>]*>Reload</);
    assert.doesNotMatch(html, /Unexpected Application Error!/);
    assert.doesNotMatch(html, /Log out and open login/, 'only in the App');
  }
);

await check('any other route error keeps the original error text', async () => {
  const html = await renderRouteError(new Error('xterm failed to start'));
  assert.match(html, /Unexpected Application Error!/);
  assert.match(html, /<h3[^>]*>xterm failed to start<\/h3>/);
  assert.doesNotMatch(html, /Oysterun could not load/);
});

await check(
  'the Terminal page and both code-highlight loaders use the reload helper; the root route has the screen',
  () => {
    const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
    const router = read('src/app/pages/Router.tsx');
    assert.match(
      router,
      /const TerminalSurface = lazyWithChunkReload\(\s*\(\) => import\('..\/..\/oysterun\/surfaces\/terminal\/TerminalSurface'\)/
    );
    assert.match(
      router,
      /<Route element=\{<OysterunUnifiedAppRoot \/>\} errorElement=\{<OysterunRouteErrorScreen \/>\}>/
    );
    assert.match(
      read('src/app/components/text-viewer/TextViewer.tsx'),
      /const ReactPrism = lazyWithChunkReload\(/
    );
    assert.match(
      read('src/app/plugins/react-custom-html-parser.tsx'),
      /const ReactPrism = lazyWithChunkReload\(/
    );
    for (const path of [
      'src/app/pages/Router.tsx',
      'src/app/components/text-viewer/TextViewer.tsx',
      'src/app/plugins/react-custom-html-parser.tsx',
    ]) {
      assert.doesNotMatch(
        read(path),
        /(?:React\.)?\blazy\(\s*\(\) => import/,
        `${path} has no plain lazy import left`
      );
    }
  }
);

console.log(`# pass ${passed}`);
console.log('# fail 0');
