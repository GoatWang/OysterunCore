// Owner recheck 2026-11-04 (VM-F, iPhone Safari): a tab open across a Host restart had its
// sign-in rejected (restart recovery expired), the Owner signed in again on the same page,
// and Install Beta & Restart showed only "Confirm Beta Install & Restart to continue." with
// no confirmation overlay until a reload: the reconnect state stayed 'expired', and the
// overlay hides while expired.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../src');
const requireFromDependencies = createRequire(path.resolve(here, '../package.json'));
const esbuild = requireFromDependencies('esbuild');
const boundary = fs.readFileSync(path.join(src, 'oysterun/OysterunHostAuthBoundary.tsx'), 'utf8');

// The shipped reconnect-state store (module state plus setter/reset), transpiled as is.
const storeSource = boundary.slice(
  boundary.indexOf('let hostAuthReconnectState'),
  boundary.indexOf('export function getOysterunHostAuthReconnectState')
);
const { code: storeCode } = esbuild.transformSync(
  `type OysterunHostAuthReconnectState = 'reconnecting' | 'restored' | 'expired';\n${storeSource}
   export const store = { set: setHostAuthReconnectState, endExpired: endExpiredHostAuthReconnectState,
     get: () => hostAuthReconnectState, listen: (l: () => void) => hostAuthReconnectListeners.add(l) };`,
  { loader: 'ts', format: 'esm' }
);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-sign-in-'));
fs.writeFileSync(path.join(tmp, 'store.mjs'), storeCode);
const { store } = await import(pathToFileURL(path.join(tmp, 'store.mjs')).href);

// The shipped overlay description, bundled from source.
// The overlay needs only two values from OysterunHostRestartHandoff, whose other imports open the
// Managed connection at load; they are taken from that file's own source, unchanged.
const handoff = fs.readFileSync(path.join(src, 'oysterun/OysterunHostRestartHandoff.ts'), 'utf8');
const slice = (from, to) => { const a = handoff.indexOf(from); const b = handoff.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return handoff.slice(a, b + to.length); };
const handoffShim = [
  slice('export const LIFECYCLE_PROGRESS_LABELS = {', '\n};'),
  slice('export const HOST_LIFECYCLE_RECOVERY_MODES = [', ';'),
  slice('export type HostLifecycleRecoveryMode =', ';'),
  slice('export const isHostLifecycleRecoveryMode =', ';'),
  'export type HostRestartHandoffState = any; export type OysterunUpdateOperation = any; export type OysterunUpdateStatusPayload = any;',
].join('\n');
const shimPlugin = { name: 'handoff-shim', setup(b) {
  b.onResolve({ filter: /\/OysterunHostRestartHandoff$/ }, () => ({ path: 'handoff-shim', namespace: 'shim' }));
  b.onLoad({ filter: /.*/, namespace: 'shim' }, () => ({ contents: handoffShim, loader: 'ts' }));
} };
await esbuild.build({
  entryPoints: [path.join(src, 'oysterun/OysterunLifecycleOverlay.tsx')],
  bundle: true, format: 'esm', platform: 'node', outfile: path.join(tmp, 'overlay.mjs'),
  loader: { '.css': 'empty' }, jsx: 'automatic', logLevel: 'silent',
  nodePaths: [path.resolve(here, '../node_modules')], plugins: [shimPlugin],
});
const { describeOysterunLifecycleOverlay } = await import(pathToFileURL(path.join(tmp, 'overlay.mjs')).href);
const betaConfirmation = {
  confirmationVisible: true, confirmationMode: 'beta',
  confirmationCurrentVersion: '1.6.0-beta.35.r1117', confirmationTargetVersion: '1.6.0-beta.35.r1117.mem1',
};
const overlay = (reconnectState) => describeOysterunLifecycleOverlay({ state: betaConfirmation, update: null, nowMs: 0, reconnectState });

test('signing in again after an expiry lets Install Beta & Restart open its overlay', () => {
  const transitions = [];
  let previous = store.get();
  store.listen(() => { transitions.push(`${previous}->${store.get()}`); previous = store.get(); });
  store.set('expired');
  assert.equal(overlay(store.get()), null, 'while expired there is no overlay (unchanged)');
  store.endExpired(); // what every successful sign-in now does
  assert.equal(store.get(), 'restored');
  const view = overlay(store.get());
  assert.equal(view?.phase, 'confirm');
  assert.equal(view?.title, 'Install Oysterun beta?');
  assert.deepEqual(view.actions.map((a) => a.label), ['Confirm Beta Install & Restart', 'Cancel']);
  // expired -> restored is not a reconnect: nothing passes through 'reconnecting'.
  assert.deepEqual(transitions, ['restored->expired', 'expired->restored']);
  store.set('reconnecting');
  store.endExpired();
  assert.equal(store.get(), 'reconnecting', 'only an expiry is ended; a running reconnect is left alone');
});

test('every successful sign-in path ends an expiry', () => {
  const lines = boundary.split('\n');
  const authenticated = lines.map((line, i) => [line, i]).filter(([line]) => line.includes("setState('authenticated')"));
  assert.ok(authenticated.length >= 4);
  for (const [, i] of authenticated) {
    const before = lines.slice(Math.max(0, i - 3), i).join('\n');
    assert.match(before, /endExpiredHostAuthReconnectState\(\)|setHostAuthReconnectState\('restored'\)/, `line ${i + 1}`);
  }
});

test('the Chat rebuild and the update-status refresh still need reconnecting -> restored', () => {
  const client = fs.readFileSync(path.join(src, 'app/pages/client/ClientRoot.tsx'), 'utf8');
  assert.match(client, /if \(hostReconnectState === 'restored' && previous === 'reconnecting'\)/);
  const prefs = fs.readFileSync(path.join(src, 'oysterun/surfaces/settings/HostPreferencesSurface.tsx'), 'utf8');
  assert.match(prefs, /if \(previous !== 'reconnecting' \|\| hostAuthReconnectState !== 'restored'\) return undefined;/);
});
