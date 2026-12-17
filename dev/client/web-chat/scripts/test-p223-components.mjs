import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const fixture = mkdtempSync(join(root, 'node_modules/.p223-component-'));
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
dom.window.matchMedia = () => ({ matches: false });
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
  await build({
    entryPoints: [join(root, 'scripts/p223/component.tsx')],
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
