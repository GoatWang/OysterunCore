// Owner 2026-11-03 (iPhone App): entering a Chat could load forever after the
// App came back from the background or the Host restarted. The real recovery
// module is compiled and driven with a fake clock; the Chat page's wiring is
// checked in its source.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (relative) => fs.readFileSync(path.resolve(here, relative), 'utf8');
const source = read('../src/oysterun/RouteCRoomEntryRecovery.ts');
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText;
const moduleObject = { exports: {} };
vm.runInNewContext(compiled, { module: moduleObject, exports: moduleObject.exports, setTimeout, clearTimeout, Promise });
const recovery = moduleObject.exports;

function fakeClock() {
  let now = 0; let nextId = 1; const timers = new Map();
  return {
    setTimer: (callback, ms) => { const id = nextId++; timers.set(id, { at: now + ms, callback }); return id; },
    clearTimer: (id) => timers.delete(id),
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.callback(); }
    },
    get pending() { return timers.size; },
  };
}

const stuck = (extra = {}) => ({ pending: true, hasClient: true, syncState: 'SYNCING', reconnectingSinceMs: null,
  boundRoomMissing: false, hostReconnecting: false, nowMs: 100_000, ...extra });

test('back in the foreground, a Chat whose room entry is stuck rebuilds its client; a ready or merely starting Chat does not', () => {
  const needs = recovery.routeCRoomEntryNeedsRecovery;
  assert.equal(needs(stuck({ hasClient: false })), true, 'no client');
  assert.equal(needs(stuck({ syncState: 'ERROR' })), true);
  assert.equal(needs(stuck({ syncState: 'STOPPED' })), true);
  assert.equal(needs(stuck({ boundRoomMissing: true })), true, 'synced but the bound room is missing');
  assert.equal(needs(stuck({ syncState: 'RECONNECTING', reconnectingSinceMs: 100_000 - 20_000 })), true, 'reconnecting for 20 s');
  assert.equal(needs(stuck({ syncState: 'RECONNECTING', reconnectingSinceMs: 100_000 - 5_000 })), false, 'a short reconnect is left alone');
  assert.equal(needs(stuck()), false, 'still syncing normally');
  assert.equal(needs(stuck({ pending: false, hasClient: false })), false, 'room entry ready: nothing to do');
  assert.equal(needs(stuck({ hasClient: false, hostReconnecting: true })), false, 'the Host is restarting: wait for it');
});

test('only one client rebuild runs at a time; a superseded rebuild discards the client it built', async () => {
  let release; let runs = 0; const built = []; const retired = [];
  const flight = recovery.createRouteCSingleFlightRecovery(async (trigger, isCurrent) => {
    runs += 1;
    await new Promise((resolve) => { release = resolve; });
    const client = `client-${runs}`;
    built.push(client);
    if (!isCurrent()) { retired.push(client); return; }
  });
  const first = flight.run('room_entry_app_foreground');
  const second = flight.run('room_entry_page_visible');
  assert.equal(first, second, 'the second request joins the running rebuild');
  assert.equal(runs, 1);
  assert.equal(flight.running, true);
  release(); await first;
  assert.equal(flight.running, false);
  assert.deepEqual(built, ['client-1']);
  assert.deepEqual(retired, []);
  const third = flight.run('room_entry_transport_restored');
  assert.equal(runs, 2);
  flight.abort();
  release(); await third;
  assert.deepEqual(retired, ['client-2'], 'the aborted rebuild stops its own client');
});

test('the Chat stops loading after the overall limit and offers Retry; a Host restart is not counted', () => {
  const clock = fakeClock(); let timedOut = 0;
  const deadline = recovery.createRouteCRoomEntryDeadline({ onTimeout: () => { timedOut += 1; },
    setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  assert.equal(recovery.ROUTEC_ROOM_ENTRY_TIMEOUT_MS, 60_000);
  deadline.update({ pending: true, hostReconnecting: false });
  clock.advance(59_999);
  assert.equal(timedOut, 0);
  clock.advance(1);
  assert.equal(timedOut, 1, 'Retry is offered after 60 s');
  // Host restarting: no limit while it is away; it starts again after.
  deadline.update({ pending: true, hostReconnecting: true });
  clock.advance(10 * 60_000);
  assert.equal(timedOut, 1);
  deadline.update({ pending: true, hostReconnecting: false });
  clock.advance(59_000);
  assert.equal(timedOut, 1);
  deadline.update({ pending: false, hostReconnecting: false });
  clock.advance(60_000);
  assert.equal(timedOut, 1, 'a ready Chat never times out');
  assert.equal(clock.pending, 0);
  // Retry starts a fresh limit.
  deadline.update({ pending: true, hostReconnecting: false });
  clock.advance(30_000);
  deadline.restart();
  deadline.update({ pending: true, hostReconnecting: false });
  clock.advance(59_000);
  assert.equal(timedOut, 1);
  clock.advance(1_000);
  assert.equal(timedOut, 2);
});

const clientRoot = read('../src/app/pages/client/ClientRoot.tsx');

test('the Chat listens for the App foreground, the visible page, the Managed connection and the restarting Host coming back', () => {
  assert.match(clientRoot, /addEventListener\('visibilitychange', handleVisibility\)/);
  assert.match(clientRoot, /App\.addListener\('appStateChange', \(\{ isActive \}\) => \{\n\s+if \(isActive\) recoverStuckRoomEntry\('room_entry_app_foreground'\)/);
  assert.match(clientRoot, /if \(connected && managedConnected === false\) recoverStuckRoomEntry\('room_entry_transport_restored'\)/);
  assert.match(clientRoot, /if \(hostReconnectState === 'restored' && previous === 'reconnecting'\) \{\n\s+recoverStuckRoomEntry\('room_entry_host_restored'\);/);
  assert.match(clientRoot, /routeCRoomEntryNeedsRecovery\(\{/);
});

test('a rebuild keeps the dashboard sign-in and Keychain; only the Matrix facade token is fetched again', () => {
  const rebuild = clientRoot.slice(clientRoot.indexOf('recoverRunRef.current = async'), clientRoot.indexOf('const recoveryFlightRef'));
  assert.match(rebuild, /resetOysterunMatrixBootstrap\(trigger\)/);
  assert.doesNotMatch(rebuild, /clearLoginData|logoutClient|localStorage|clearOysterunCapacitorDashboardToken|AfterLogout|oysterun_token/);
  const recoveryCode = clientRoot.slice(clientRoot.indexOf('const roomEntryWatchRef'), clientRoot.indexOf('const retryBootstrap ='));
  assert.doesNotMatch(recoveryCode, /clearLoginData|logoutClient|localStorage|clearOysterunCapacitorDashboardToken|AfterLogout|oysterun_token/);
  const hostClient = read('../src/oysterun/OysterunHostClient.ts');
  const clearStart = hostClient.indexOf('export function clearOysterunMatrixBootstrapCache');
  const clear = hostClient.slice(clearStart, hostClient.indexOf('\n}\n', clearStart));
  assert.doesNotMatch(clear, /localStorage|oysterun_token|Keychain|clearOysterunCapacitorDashboardToken/);
  assert.match(clear, /dashboard_auth_cleared: false/);
});

test('one client at a time: the rebuild is single-flight, a Session switch or leaving the page supersedes it', () => {
  assert.match(clientRoot, /createRouteCSingleFlightRecovery<void>\(/);
  assert.match(clientRoot, /\(trigger: string\) => recoveryFlight\.run\(trigger\)/);
  assert.match(clientRoot, /useEffect\(\(\) => \(\) => recoveryFlight\.abort\(\), \[recoveryFlight\]\)/);
  assert.match(clientRoot, /\/\/ A Session switch supersedes a running client rebuild\.\n\s+recoveryFlightRef\.current\?\.abort\(\);/);
  const rebuild = clientRoot.slice(clientRoot.indexOf('recoverRunRef.current = async'), clientRoot.indexOf('const recoveryFlightRef'));
  assert.equal((rebuild.match(/if \(!isCurrent\(\)\) \{\n\s+discardClient\(nextMx\);/g) || []).length, 2,
    'a superseded rebuild stops the client it built (and keeps it retired), before and after starting it');
});

test('a timed-out or failed room entry shows the existing error page with Retry; the Host restart shows Reconnecting...', () => {
  assert.match(clientRoot, /roomEntryFailure\n\s+\? 'room_entry_timed_out'/);
  assert.match(clientRoot, /const retryBootstrap = roomEntryFailure \? retryRoomEntry :/);
  assert.match(clientRoot, /title="Could not open Oysterun chat"/);
  assert.match(clientRoot, /label: 'Retry',/);
  assert.match(clientRoot, /const ROUTEC_ROOM_ENTRY_RECONNECTING_COPY = 'Reconnecting\.\.\.';/);
  assert.match(clientRoot, /copy=\{hostReconnecting \? ROUTEC_ROOM_ENTRY_RECONNECTING_COPY : undefined\}/);
  assert.match(read('../src/app/pages/client/SyncStatus.tsx'), /Reconnecting\.\.\./, 'the same text the Chat status already uses');
  const splash = read('../src/app/components/splash-screen/SplashScreen.tsx');
  assert.match(splash, /copy = ROUTEC_UNIFIED_LOADING_COPY/);
  assert.match(splash, /aria-label=\{copy\}/);
});

// VM-P454 reproduction 2026-11-03 (3/3): a Chat entered while the Host was down
// stopped at the homeserver versions check and never asked again. The real
// loader is rendered with a controllable versions request.
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import * as ReactDom from 'react-dom';

const compileTsx = (relative) => ts.transpileModule(read(relative), { compilerOptions: {
  target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
const loadModule = (relative, requireMap) => {
  const module = { exports: {} };
  vm.runInNewContext(compileTsx(relative), { module, exports: module.exports, setTimeout, clearTimeout, queueMicrotask, Promise, Error, console, AbortController, fetch: () => { throw Error("no network in this test"); },
    require: (id) => { if (id in requireMap) return requireMap[id]; throw Error(`Unexpected dependency ${id}`); } });
  return module.exports;
};
const useAlive = loadModule('../src/app/hooks/useAlive.ts', { react: React });
const asyncHooks = loadModule('../src/app/hooks/useAsyncCallback.ts', { react: React, 'react-dom': ReactDom, './useAlive': useAlive });

function versionsLoader(requests) {
  const csApi = { specVersions: () => new Promise((resolve, reject) => requests.push({ resolve, reject })) };
  return loadModule('../src/app/components/SpecVersionsLoader.tsx', { react: React, '../hooks/useAsyncCallback': asyncHooks, '../cs-api': csApi });
}
const view = (loader, props) => React.createElement(loader.SpecVersionsLoader, { baseUrl: 'https://host', ...props,
  fallback: () => 'loading', error: () => 'error-with-retry', children: () => 'chat' });
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

test('a versions request that never answers becomes the existing Retry dialog after the limit', async () => {
  const requests = []; const loader = versionsLoader(requests);
  let renderer;
  await act(async () => { renderer = TestRenderer.create(view(loader, { timeoutMs: 300 })); });
  assert.equal(renderer.toJSON(), 'loading');
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
  assert.equal(renderer.toJSON(), 'error-with-retry', 'no endless loading screen');
});

test('the same signals ask again after a failure; a loaded check is not asked again', async () => {
  const requests = []; const loader = versionsLoader(requests);
  let renderer;
  await act(async () => { renderer = TestRenderer.create(view(loader, { reloadSignal: 0 })); });
  await act(async () => { requests[0].reject(new Error('Host down')); });
  await settle();
  assert.equal(renderer.toJSON(), 'error-with-retry');
  await act(async () => { renderer.update(view(loader, { reloadSignal: 1 })); });
  assert.equal(requests.length, 2, 'the Host back (or foreground) asks again');
  await act(async () => { requests[1].resolve({ versions: ['v1.1'] }); });
  await settle();
  assert.equal(renderer.toJSON(), 'chat');
  await act(async () => { renderer.update(view(loader, { reloadSignal: 2 })); });
  assert.equal(requests.length, 2, 'already loaded: no new request');
});

test('the Chat page passes the versions limit and the recovery signal', () => {
  assert.match(read('../src/oysterun/RouteCRoomEntryRecovery.ts'), /ROUTEC_SPEC_VERSIONS_TIMEOUT_MS = 30_000/);
  assert.match(clientRoot, /timeoutMs=\{ROUTEC_SPEC_VERSIONS_TIMEOUT_MS\}\n\s+reloadSignal=\{specVersionsReload\}/);
  assert.match(clientRoot, /\(trigger: string\) => \{\n\s+setSpecVersionsReload\(\(count\) => count \+ 1\);/);
});

test('while the error with Retry shows, the Chat tries again by itself every 15 s for up to 10 minutes', () => {
  const recoveryModule = read('../src/oysterun/RouteCRoomEntryRecovery.ts');
  assert.match(recoveryModule, /ROUTEC_ROOM_ENTRY_AUTO_RETRY_MS = 15_000/);
  assert.match(recoveryModule, /ROUTEC_ROOM_ENTRY_AUTO_RETRY_WINDOW_MS = 10 \* 60_000/);
  const auto = clientRoot.slice(clientRoot.indexOf('const roomEntryErrorShown'), clientRoot.indexOf('const retryRoomEntry'));
  assert.match(auto, /if \(roomEntryReady\) autoRetryStartedAtRef\.current = undefined;/, 'the window resets only when the Chat is ready');
  assert.match(auto, /if \(document\.visibilityState !== 'visible'\) return;/, 'a hidden page does not retry');
  assert.match(auto, /recoverStuckRoomEntry\('room_entry_auto_retry'\)/, 'the same checked single-flight rebuild; a syncing client is left alone');
  assert.doesNotMatch(auto, /setRoomEntryFailure\(undefined\)/, 'the error stays on screen while it tries again');
  assert.doesNotMatch(auto, /clearLoginData|logoutClient|localStorage|oysterun_token/);
});

test('P437: when the stored sign-in check succeeds after a connection failure, the Host is no longer "reconnecting"', () => {
  const boundary = read('../src/oysterun/OysterunHostAuthBoundary.tsx');
  const check = boundary.slice(boundary.indexOf('const runBrowserCheck = () => {'), boundary.indexOf('runBrowserCheck();', boundary.indexOf('const runBrowserCheck = () => {')));
  assert.match(check, /if \(result\.status === 'authenticated'\) \{[\s\S]*?if \(transportFailed\) setHostAuthReconnectState\('restored'\);\n\s+endExpiredHostAuthReconnectState\(\);\n\s+setState\('authenticated'\);/);
  assert.match(check, /transportFailed = true;\n\s+setHostAuthReconnectState\('reconnecting'\);/, 'a transport failure still means reconnecting');
});

test('VM-P447: a sign-in check that never failed does not report the Host restored, so entering a Chat does not rebuild its first client', () => {
  const boundary = read('../src/oysterun/OysterunHostAuthBoundary.tsx');
  const start = boundary.indexOf('let transportFailed = false;');
  assert.ok(start > 0 && start < boundary.indexOf('const runBrowserCheck = () => {'), 'one flag per check chain, false at its start');
  const check = boundary.slice(boundary.indexOf('const runBrowserCheck = () => {'), boundary.indexOf('runBrowserCheck();', boundary.indexOf('const runBrowserCheck = () => {')));
  assert.equal((check.match(/setHostAuthReconnectState\('restored'\)/g) || []).length, 1);
  assert.doesNotMatch(check, /\n\s+setHostAuthReconnectState\('restored'\);/, 'never unconditionally');
  // The Chat rebuilds only on the change from "reconnecting" to "restored"; "restored" is also the
  // starting value (VM-P447 r1111: a first entry still rebuilt), so a first entry makes one bootstrap.
  const boundaryState = boundary.match(/let hostAuthReconnectState: OysterunHostAuthReconnectState = '(\w+)';/);
  assert.equal(boundaryState && boundaryState[1], 'restored', 'the starting value the Chat must not react to');
  assert.match(clientRoot, /const previous = previousHostReconnectStateRef\.current;\n\s+previousHostReconnectStateRef\.current = hostReconnectState;\n\s+if \(hostReconnectState === 'restored' && previous === 'reconnecting'\) \{\n\s+recoverStuckRoomEntry\('room_entry_host_restored'\);/);
  assert.doesNotMatch(clientRoot, /if \(hostReconnectState === 'restored'\) recoverStuckRoomEntry/);
});

test('VM-P447: the automatic retry and the Managed connection coming back leave a client in its first sync or reconnecting by itself alone', () => {
  const needs = recovery.routeCRoomEntryNeedsRecovery;
  const periodic = (extra) => needs(stuck({ periodic: true, ...extra }));
  assert.equal(periodic({ syncState: null }), false, 'first sync still running');
  assert.equal(periodic({ syncState: 'RECONNECTING', reconnectingSinceMs: 100_000 - 120_000 }), false, 'the SDK retries a slow sync itself');
  assert.equal(periodic({ syncState: 'ERROR' }), true);
  assert.equal(periodic({ syncState: 'STOPPED' }), true);
  assert.equal(periodic({ hasClient: false }), true, 'no client, or the retired client of a rebuild that was given up');
  assert.equal(periodic({ boundRoomMissing: true }), true);
  assert.equal(needs(stuck({ syncState: 'RECONNECTING', reconnectingSinceMs: 100_000 - 20_000 })), true,
    'the foreground, visible page and Host-restored signals keep the 20 s rule');
  assert.match(clientRoot, /periodic: trigger === 'room_entry_auto_retry' \|\| trigger === 'room_entry_transport_restored',/);
});

test('VM-P447: the retired client\'s STOPPED does not make the next client look stuck, so a first sync longer than 15 s is not aborted', () => {
  const run = clientRoot.slice(clientRoot.indexOf('recoverRunRef.current = async'), clientRoot.indexOf('const recoveryFlightRef'));
  assert.match(run, /retireClient\(mx\);\n\s+retiredClientsRef\.current\.add\(mx\);\n\s+\}\n[\s\S]*?resetSyncState\(\);\n\s+setLoading\(true\);/,
    'retire, mark retired, then forget its sync state before the next client');
  assert.match(clientRoot, /useEffect\(\(\) => \{\n\s+resetSyncState\(\);\n\s+if \(!mx \|\| retiredClientsRef\.current\.has\(mx\)\) return;/, 'a new client starts without the old client\'s sync state');
  assert.match(clientRoot, /hasClient: Boolean\(mx\) && !retiredClientsRef\.current\.has\(mx as MatrixClient\),/);
  // The same sequence as the page: rebuild 1 retires the old client (SDK emits STOPPED to it), then the
  // new client syncs for longer than the 15 s ticks. Before: every tick saw STOPPED and rebuilt.
  const retired = new WeakSet(); let mx = { id: 'old' }; let sync = { state: null, reconnectingSinceMs: null };
  const onSync = (state) => { sync.state = state; };
  const tick = () => recovery.routeCRoomEntryNeedsRecovery(stuck({ periodic: true, hasClient: Boolean(mx) && !retired.has(mx),
    syncState: sync.state, reconnectingSinceMs: sync.reconnectingSinceMs }));
  onSync('STOPPED'); retired.add(mx); sync = { state: null, reconnectingSinceMs: null };
  assert.equal(tick(), true, 'during the rebuild the page still holds the retired client: no live client');
  mx = { id: 'new' };
  for (let second = 15; second <= 90; second += 15) assert.equal(tick(), false, `tick at ${second} s leaves the first sync alone`);
  onSync('PREPARED');
  assert.equal(tick(), false);
});

test('a rebuild that never finishes is given up after 30 s, its late client is discarded, and the next attempt runs', async () => {
  const clock = fakeClock(); const calls = []; const late = [];
  const flight = recovery.createRouteCSingleFlightRecovery((trigger, isCurrent) => {
    calls.push(trigger);
    if (calls.length === 1) return new Promise((resolve) => { late.push(() => resolve(isCurrent())); });
    return Promise.resolve(isCurrent());
  }, { timeoutMs: 30_000, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  assert.equal(recovery.ROUTEC_RECOVERY_TIMEOUT_MS, 30_000);
  const first = flight.run('room_entry_transport_restored');
  assert.equal(flight.run('room_entry_auto_retry'), first, 'joins while it runs');
  clock.advance(30_000);
  await assert.rejects(first, /did not open in time/);
  assert.equal(flight.running, false);
  assert.equal(await flight.run('room_entry_auto_retry'), true, 'the next attempt runs and is current');
  assert.equal(calls.length, 2);
  late[0]();
  assert.equal(await new Promise((resolve) => setTimeout(() => resolve('done'), 0)), 'done');
  assert.match(clientRoot, /\{ timeoutMs: ROUTEC_RECOVERY_TIMEOUT_MS \}/);
});

test('VM-P454 r1111: a rebuild given up at 30 s keeps its late client retired, never restarts it, and the next tick rebuilds', () => {
  const run = clientRoot.slice(clientRoot.indexOf('recoverRunRef.current = async'), clientRoot.indexOf('const recoveryFlightRef'));
  assert.equal((run.match(/discardClient\(nextMx\);\n\s+return;/g) || []).length, 2, 'both late paths mark the client retired');
  assert.doesNotMatch(run, /retireClient\(nextMx\)/);
  assert.match(clientRoot, /const discardClient = \(client: MatrixClient\) => \{\n\s+retireClient\(client\);\n\s+retiredClientsRef\.current\.add\(client\);/);
  assert.match(clientRoot, /if \(mx && !mx\.clientRunning && !retiredClientsRef\.current\.has\(mx\)\) \{\n\s+startMatrix\(mx\);/, 'a retired client is never restarted');
  // The page sequence: the late client becomes the load result (the page's client), retired.
  const retired = new WeakSet(); const late = { id: 'late' }; retired.add(late);
  const tick = (mx, state) => recovery.routeCRoomEntryNeedsRecovery(stuck({ periodic: true, hasClient: Boolean(mx) && !retired.has(mx), syncState: state }));
  assert.equal(tick(late, null), true, 'the automatic retry rebuilds instead of keeping the retired late client');
});

test('VM-P454 r1111: a client that finished its first sync before the page listened is taken as ready', () => {
  const effect = clientRoot.slice(clientRoot.indexOf('resetSyncState();\n    if (!mx ||'), clientRoot.indexOf('useSyncState(', clientRoot.indexOf('resetSyncState();\n    if (!mx ||')));
  assert.match(effect, /const state = mx\.getSyncState\(\);/);
  assert.match(effect, /if \(state === 'PREPARED' \|\| state === 'SYNCING'\) setLoading\(false\);/);
  assert.match(effect, /if \(state === 'RECONNECTING'\) syncStateRef\.current\.reconnectingSinceMs = Date\.now\(\);/);
});

test('VM-P454 r1113: a room-entry error that arrives after the Chat is ready is cleared, so the open Chat is shown', () => {
  assert.match(clientRoot, /useEffect\(\(\) => \{\n\s+if \(roomEntryReady && roomEntryFailure\) setRoomEntryFailure\(undefined\);\n\s+\}, \[roomEntryReady, roomEntryFailure\]\);/,
    'the clear runs again when a late failure is set while ready');
  assert.doesNotMatch(clientRoot, /\}, \[roomEntryReady\]\);/);
  // The error page is chosen by the stored error alone, so a stale error would hide a ready Chat.
  assert.match(clientRoot, /\) : bootstrapErrorState && bootstrapError \? \(/);
});

