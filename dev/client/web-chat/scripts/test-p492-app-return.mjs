// P492: on the iOS App the on-screen keyboard's Return must never send. The
// hardware-keyboard answer is one shared value: a status read or a native change
// reaches every open composer (the RCA's stale-composer defect). Each send carries
// its source to the Host log without message text.
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';

const root = new URL('..', import.meta.url).pathname;
const listeners = new Set();
globalThis.__p492Native = {
  value: false,
  statusCalls: 0,
  emit(value) { this.value = value; listeners.forEach((listener) => listener({ hardwareKeyboard: value })); },
};
globalThis.__p492Listeners = listeners;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = globalThis.window ?? { matchMedia: () => ({ matches: false }) };

const capacitor = `
export const Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios' };
export function registerPlugin(name) {
  if (name !== 'OysterunKeyboard') return {};
  const native = globalThis.__p492Native;
  return {
    status: async () => { native.statusCalls += 1; return { hardwareKeyboard: native.value }; },
    addListener: async (event, listener) => { globalThis.__p492Listeners.add(listener); return { remove: async () => globalThis.__p492Listeners.delete(listener) }; },
  };
}`;
const hostClient = `export function getOysterunHostSessionId(){return 'sess'} export function getOysterunMatrixRoomId(){return null} export function recordOysterunProof(){}`;
const plugin = { name: 'p492-mocks', setup(b) {
  b.onResolve({ filter: /^@capacitor\/core$/ }, () => ({ path: 'capacitor', namespace: 'p492' }));
  b.onResolve({ filter: /OysterunHostClient$/ }, () => ({ path: 'host-client', namespace: 'p492' }));
  b.onLoad({ filter: /.*/, namespace: 'p492' }, (args) => ({ contents: args.path === 'capacitor' ? capacitor : hostClient, loader: 'js' }));
} };

const fixture = mkdtempSync(join(root, 'node_modules/.p492-'));
try {
  const outfile = join(fixture, 'test.cjs');
  await build({ entryPoints: [join(root, 'scripts/p492/keyboard-store.tsx')], outfile, bundle: true, platform: 'node', format: 'cjs', target: 'node22', jsx: 'automatic', external: ['react', 'react-test-renderer'], plugins: [plugin] });
  await createRequire(import.meta.url)(outfile).run();
} finally { rmSync(fixture, { recursive: true, force: true }); }

console.log('PASS P492 shared hardware-keyboard state and send source in the correlation');
