// Owner walk 2026-11-04 (F1, iPhone Safari): "Add Linux swap" in the pink
// memory-refusal notice navigated the same page to the help page and left Host
// Preferences. The action now renders as a real link that opens a new page.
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
const compiled = ts.transpileModule(read('../src/oysterun/OysterunNotice.tsx'), { compilerOptions: {
  target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
const module = { exports: {} };
vm.runInNewContext(compiled, { module, exports: module.exports, require: (id) => {
  if (id === 'react') return React;
  if (/session-notice\.css$/.test(id)) return {};
  if (/refresh-icon\.mjs$/.test(id)) return { REFRESH_ICON_PATH: 'M0 0' };
  throw new Error(`Unexpected dependency ${id}`);
} });
const { OysterunNotice } = module.exports;
const HELP = 'https://oysterun.com/getting-started/en/index.html#add-linux-swap';

test('a notice action with a link renders a real link that opens a new page', () => {
  const html = renderToStaticMarkup(React.createElement(OysterunNotice, { message: 'not enough memory', error: true,
    onDismiss: () => {}, action: { label: 'Add Linux swap', href: HELP } }));
  assert.match(html, /<a class="oysterun-notice-action" href="https:\/\/oysterun\.com\/getting-started\/en\/index\.html#add-linux-swap" target="_blank" rel="noopener noreferrer">Add Linux swap<\/a>/);
  assert.doesNotMatch(html, /<button class="oysterun-notice-action"/);
});

test('an action without a link stays the existing button', () => {
  const html = renderToStaticMarkup(React.createElement(OysterunNotice, { message: 'done', onDismiss: () => {},
    action: { label: 'Open Update in Host Preferences', onClick: () => {} } }));
  assert.match(html, /<button class="oysterun-notice-action" type="button">Open Update in Host Preferences<\/button>/);
});

test('the memory refusal passes its help page as the link, not window.open', () => {
  const handoff = read('../src/oysterun/OysterunHostRestartHandoff.ts');
  assert.match(handoff, /action: \{ label: OYSTERUN_UPDATE_HELP_LINK_LABEL, href: helpUrl \}/);
  assert.doesNotMatch(handoff, /window\.open\(helpUrl/);
  const css = read('../../session-data/session-notice.css');
  assert.match(css, /\.oysterun-notice-controls a\.oysterun-notice-action \{[^}]*text-decoration: none;/, 'the link looks like the button');
});
