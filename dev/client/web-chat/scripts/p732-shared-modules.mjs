// P732 added shared modules that many surfaces import: OysterunControls (arrow, Save, switch, refresh icon,
// empty state, more button) and useOysterunConfirmation (the Oysterun dialog instead of window.confirm).
// Harnesses that load a surface with a require map use the real modules from here, so their assertions
// see the P732 markup and behaviour instead of a stand-in. P735 added sessionIdentity the same way.
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { REFRESH_ICON_PATH } from '../../icons/refresh-icon.mjs';

const source = (name) => fs.readFileSync(new URL(`../src/oysterun/${name}`, import.meta.url), 'utf8');

function load(name, requireMap) {
  const code = ts.transpileModule(source(name), { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
  const module = { exports: {} };
  const context = { module, exports: module.exports, console, Promise,
    require: (id) => { if (id in requireMap) return requireMap[id]; throw new Error(`Unexpected P732 shared dependency ${id}`); } };
  // The confirmation hook reads document.activeElement when it opens; use the harness DOM when there is one.
  Object.defineProperty(context, 'document', { get: () => globalThis.document ?? { activeElement: null } });
  Object.defineProperty(context, 'HTMLElement', { get: () => globalThis.HTMLElement ?? class {} });
  vm.runInNewContext(code, context);
  return module.exports;
}

export function oysterunSharedModules(React) {
  const controls = load('OysterunControls.tsx', {
    react: React, '../../../icons/refresh-icon.mjs': { REFRESH_ICON_PATH }, './OysterunControls.css': {} });
  const overlay = load('OysterunOverlay.tsx', {
    react: React,
    'react-dom': { createPortal: (node) => node },
    '../../../session-data/oysterun-overlay.css': {},
  });
  const confirmation = load('useOysterunConfirmation.tsx', { react: React, './OysterunOverlay': overlay });
  // P735: Session Setup imports the folder-derived Agent ID and generated Session name helpers.
  const sessionIdentity = load('sessionIdentity.js', {});
  return { controls, confirmation, overlay, sessionIdentity };
}
