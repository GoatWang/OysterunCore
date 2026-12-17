import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// P493 correction 1 (Verifier 1 F1): a read-only Chat asks the Host for the Session status once per return to the
// foreground. The real subscribeOysterunAppForeground runs with the real @capacitor/app web plugin, which turns the
// page's visibilitychange into appStateChange; each foreground must reach the re-check (one GET /session/status)
// exactly once.
const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const src = new URL('../src/', import.meta.url).pathname;

const built = await esbuild.build({
  stdin: {
    contents: `export { subscribeOysterunAppForeground } from '${src}oysterun/device/OysterunAppForeground.ts';`,
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'js',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  splitting: false,
  define: { 'process.env.NODE_ENV': '"production"' },
});

// A browser page: document.hidden / visibilityState and real listener lists.
const listeners = new Map();
const document = {
  hidden: false,
  visibilityState: 'visible',
  addEventListener: (name, fn) => listeners.set(name, [...(listeners.get(name) ?? []), fn]),
  removeEventListener: (name, fn) => listeners.set(name, (listeners.get(name) ?? []).filter((f) => f !== fn)),
};
globalThis.window = globalThis;
globalThis.document = document;
const setVisible = (visible) => {
  document.hidden = !visible;
  document.visibilityState = visible ? 'visible' : 'hidden';
  for (const fn of listeners.get('visibilitychange') ?? []) fn({ type: 'visibilitychange' });
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const { subscribeOysterunAppForeground } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`
);

// The ClientRoot re-check: one status read per call while the Chat is read-only.
let statusReads = 0;
const recheck = () => {
  statusReads += 1;
};
const unsubscribe = subscribeOysterunAppForeground(recheck);
await settle(); // the plugin's web implementation loads asynchronously

for (let foreground = 1; foreground <= 3; foreground += 1) {
  setVisible(false);
  await settle();
  assert.equal(statusReads, foreground - 1, `going to the background reads nothing (round ${foreground})`);
  setVisible(true);
  await settle();
  assert.equal(statusReads, foreground, `one status read for foreground ${foreground}, not two`);
}
assert.equal((listeners.get('visibilitychange') ?? []).length, 1, 'only the Capacitor plugin listens to the page');

unsubscribe();
await settle();
setVisible(false);
setVisible(true);
await settle();
assert.equal(statusReads, 3, 'no read after the Chat unsubscribes');

console.log('PASS P493 correction 1: one status read per return to the foreground (3 foregrounds -> 3 reads); none in the background or after unsubscribe');
process.exit(0);
