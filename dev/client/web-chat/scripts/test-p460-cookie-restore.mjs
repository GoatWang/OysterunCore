import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const documentSource = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const match = documentSource.match(/\(function prepareOysterunAppHandoff\(\) \{[\s\S]*?\n      \}\)\(\);/);
assert.ok(match, 'pre-React handoff bootstrap exists');
const moduleMatch = documentSource.match(/<script type="module">([\s\S]*?)<\/script>/);
assert.ok(moduleMatch, 'pre-React module gate exists');
assert.match(
  documentSource,
  /Promise\.all\(\[\s*window\.__oysterunAppHandoffPromise,\s*Promise\.race\(\[\s*window\.__oysterunDashboardCookieRestorePromise,\s*new Promise\(\(resolve\) => window\.setTimeout\(resolve, 2000\)\),/,
  'React waits at most two seconds for stored-token cookie restoration'
);

{
  let releaseRestore;
  let releaseTimer;
  let reactStarts = 0;
  const restore = new Promise((resolve) => {
    releaseRestore = resolve;
  });
  const window = {
    __oysterunDashboardCookieRestorePromise: restore,
    __startReact() {
      reactStarts += 1;
    },
    setTimeout(resolve, delay) {
      assert.equal(delay, 2000, 'the pre-React wait is bounded to two seconds');
      releaseTimer = resolve;
    },
  };
  const moduleSource = moduleMatch[1].replace(
    'import("./src/index.tsx")',
    'window.__startReact()'
  );
  vm.runInNewContext(moduleSource, { window, Promise });
  await Promise.resolve();
  assert.equal(reactStarts, 0, 'React still gives a fast cookie restore its bounded chance');
  releaseTimer();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reactStarts, 1, 'React starts when the two-second budget expires');
  releaseRestore();
  await restore;
  assert.equal(reactStarts, 1, 'a late restore continues without starting React twice');
}

function environment({ token = '', hash = '', pathname = '/app/sessions', search = '?from=test', lastChat, fetchImpl }) {
  const storage = new Map(token ? [['oysterun_token', token]] : []);
  if (lastChat) storage.set('oysterun.last_chat_session.v1', lastChat);
  const historyCalls = [];
  const window = {
    location: {
      href: `https://managed.example${pathname}${search}${hash}`,
      pathname,
      search,
      hash,
    },
    history: {
      state: null,
      replaceState(_state, _title, url) {
        historyCalls.push(url);
      },
    },
    localStorage: {
      getItem(key) {
        return storage.get(key) ?? null;
      },
      setItem(key, value) {
        storage.set(key, String(value));
      },
      removeItem(key) {
        storage.delete(key);
      },
    },
  };
  window.window = window;
  vm.runInNewContext(match[0], {
    window,
    URL,
    URLSearchParams,
    fetch: fetchImpl,
    Error,
    JSON,
  });
  return { window, storage, historyCalls };
}

{
  const calls = [];
  environment({ token: '', fetchImpl: async (...args) => calls.push(args) });
  assert.equal(calls.length, 0, 'a page without a stored token makes no handoff request');
}

{
  const calls = [];
  const token = 'valid-dashboard-token';
  const env = environment({
    token,
    fetchImpl: async (path, init) => {
      calls.push({ path, init });
      if (path === '/auth/app-handoff') {
        return { ok: true, json: async () => ({ code: 'one-time-code' }) };
      }
      return { ok: true, json: async () => ({ token }) };
    },
  });
  await env.window.__oysterunDashboardCookieRestorePromise;
  assert.deepEqual(calls.map(({ path }) => path), [
    '/auth/app-handoff',
    '/auth/app-handoff/exchange',
  ]);
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${token}`);
  assert.deepEqual(JSON.parse(calls[0].init.body), { target_path: '/app/sessions?from=test' });
  assert.deepEqual(JSON.parse(calls[1].init.body), { code: 'one-time-code' });
  assert.equal(calls.some(({ path }) => String(path).includes(token)), false, 'token never enters a URL');
}

{
  const calls = [];
  const env = environment({
    token: 'expired-token',
    fetchImpl: async (...args) => {
      calls.push(args);
      return { ok: false, json: async () => ({}) };
    },
  });
  await env.window.__oysterunDashboardCookieRestorePromise;
  assert.equal(calls.length, 1, 'an invalid stored token fails silently without exchange retries');
  assert.equal(env.storage.get('oysterun_token'), 'expired-token', 'failure does not log the page out');
}

{
  let releaseIssue;
  const issueReady = new Promise((resolve) => {
    releaseIssue = resolve;
  });
  const calls = [];
  const env = environment({
    token: 'logout-race-token',
    fetchImpl: async (path, init) => {
      calls.push({ path, init });
      if (path === '/auth/app-handoff') {
        await issueReady;
        return { ok: true, json: async () => ({ code: 'late-code' }) };
      }
      throw new Error('exchange must not run after another tab logs out');
    },
  });
  env.storage.delete('oysterun_token');
  releaseIssue();
  await env.window.__oysterunDashboardCookieRestorePromise;
  assert.equal(calls.length, 1, 'a second tab cannot exchange after shared logout removes the token');
  assert.equal(env.storage.has('oysterun_token'), false);
}

{
  const calls = [];
  const env = environment({
    token: 'existing-token',
    hash: '#oysterun_app_handoff=app-code',
    fetchImpl: async (path, init) => {
      calls.push({ path, init });
      return { ok: true, json: async () => ({ token: 'app-token' }) };
    },
  });
  await env.window.__oysterunAppHandoffPromise;
  assert.deepEqual(calls.map(({ path }) => path), ['/auth/app-handoff/exchange']);
  assert.equal(env.storage.get('oysterun_token'), 'app-token', 'the existing App handoff remains intact');
  assert.deepEqual(env.historyCalls, ['/app/sessions?from=test'], 'the one-time handoff is removed from the visible URL');
}

// Only a successful exchange for the still-running remembered Chat can open it directly.
for (const [pathname, active, exchangeOk, expected] of [
  ['/app', true, true, '/app/sessions/last/chat'],
  ['/app/', false, true, '/app/'],
  ['/app', true, false, '/app'],
  ['/app/terminal', true, true, '/app/terminal'],
]) {
  const env = environment({
    pathname, search: '', lastChat: 'last', hash: '#oysterun_app_handoff=once',
    fetchImpl: async (path, init) => {
      assert.equal(path, '/auth/app-handoff/exchange');
      const request = JSON.parse(init.body);
      assert.equal(request.last_chat_session_id, pathname === '/app/terminal' ? undefined : 'last');
      return { ok: exchangeOk, json: async () => ({
        token: 'exchanged', ...(active ? { last_chat_session_id: 'last' } : {}),
      }) };
    },
  });
  await env.window.__oysterunAppHandoffPromise;
  assert.equal(env.historyCalls.at(-1), expected);
  assert.equal(Boolean(env.window.__oysterunMatchesAppHandoff?.('exchanged')), exchangeOk);
  assert.equal(Boolean(env.window.__oysterunMatchesAppHandoff?.('other-token')), false);
}

console.log('PASS P460 dashboard cookie restore bootstrap');
