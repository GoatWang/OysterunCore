import { writePinFixture } from './p287/pin-fixture.mjs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const fixture = mkdtempSync(join(root, 'node_modules/.p287-component-'));
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'https://task.invalid/app/sessions/source-session/chat',
  pretendToBeVisual: true,
});
for (const name of [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'Element',
  'Node',
  'Text',
  'Document',
  'MutationObserver',
  'getComputedStyle',
  'DOMParser',
  'Range',
  'ShadowRoot',
  'Selection',
  'KeyboardEvent',
  'Event',
])
  Object.defineProperty(globalThis, name, {
    configurable: true,
    value: name === 'window' ? dom.window : dom.window[name],
  });
const frames = new Map();
let frame = 0;
globalThis.requestAnimationFrame = (fn) => {
  frames.set(++frame, fn);
  return frame;
};
globalThis.cancelAnimationFrame = (id) => frames.delete(id);
globalThis.flushP223Frames = () => {
  for (const [id, fn] of [...frames]) {
    frames.delete(id);
    fn(0);
  }
};
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
try {
  const outfile = join(fixture, 'test.cjs');
  const pin=writePinFixture(root, fixture, process.env.P287_BASELINE_ROOT || root);
  await build({
    nodePaths: [join(root, "node_modules")],
    alias: { 'p287-pin': pin, ...(process.env.P287_BASELINE_ROOT ? {'p287-menu': join(process.env.P287_BASELINE_ROOT, 'src/app/features/room/message/MessageReferenceMenu.tsx')} : {'p287-menu':join(root,'src/app/features/room/message/MessageReferenceMenu.tsx')}) },
    entryPoints: [join(root, 'scripts/p287/component.tsx')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/*', 'slate', 'slate-react', 'slate-history'],
    loader: { '.css': 'empty', '.svg': 'dataurl' },
  });
  await createRequire(import.meta.url)(outfile).run();
} finally {
  dom.window.close();
  rmSync(fixture, { recursive: true, force: true });
}
