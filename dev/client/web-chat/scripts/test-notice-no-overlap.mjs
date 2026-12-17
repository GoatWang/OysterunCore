// Owner walk 2026-11-04 (S7, iPhone App): "The destination Session did not become
// ready in time." showed its refresh icon under the ×. The Owner asked for no
// refresh icon on the message, and the two controls must never overlap.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (relative) => fs.readFileSync(path.resolve(here, relative), 'utf8');
const load = (relative, deps) => {
  const out = ts.transpileModule(read(relative), { compilerOptions: { target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(out, { module, exports: module.exports, require: (id) => {
    if (id === 'react') return React;
    if (/\.css$/.test(id)) return {};
    if (id in deps) return deps[id];
    throw new Error(`Unexpected dependency ${id}`);
  } });
  return module.exports;
};
const notice = load('../src/oysterun/OysterunNotice.tsx', { '../../../icons/refresh-icon.mjs': { REFRESH_ICON_PATH: 'M0 0' } });
const { OysterunTransitionNotice } = load('../src/oysterun/OysterunTransitionNotice.tsx', { './OysterunNotice': notice });

test('the Session transition failure notice has the message and × only, no refresh icon', () => {
  const html = renderToStaticMarkup(React.createElement(OysterunTransitionNotice, { operationId: 1, pending: false,
    error: 'The destination Session did not become ready in time.', onRetry: () => {} }));
  assert.match(html, /The destination Session did not become ready in time\./);
  assert.doesNotMatch(html, /aria-label="Retry"|oysterun-notice-retry|oysterun-notice-has-retry/);
  assert.match(html, /aria-label="Dismiss Session transition notice"/);
  assert.doesNotMatch(read('../src/oysterun/OysterunSessionSwitcher.tsx'), /<OysterunTransitionNotice[\s\S]{0,300}onRetry=/);
});

test('× is moved to the corner only for an action notice, never over a Retry', () => {
  const css = read('../../session-data/session-notice.css');
  const corner = /([^{}]+)\{\s*position: absolute;\s*top: 6px;\s*right: 6px;\s*\}/g;
  const selectors = [...css.matchAll(corner)].map((m) => m[1].trim());
  assert.ok(selectors.some((s) => /\.oysterun-notice-has-action \.oysterun-notice-controls > button:last-child/.test(s)));
  assert.ok(selectors.every((s) => !/oysterun-notice-has-retry/.test(s)), 'with Retry, × stays in the controls row beside it');
});
