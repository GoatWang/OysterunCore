import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const src = path.resolve(import.meta.dirname, '../src');
const read = (relative) => readFileSync(path.join(src, relative), 'utf8');

test('P457 text inside a formatted message takes the same site-link path', () => {
  const parser = read('app/plugins/react-custom-html-parser.tsx');
  assert.match(parser, /options=\{withOysterunSiteBrowserLinkifyOptions\(params\.linkifyOpts\)\}/);
  assert.doesNotMatch(parser, /<Linkify options=\{params\.linkifyOpts\}>/);
});

test('P457 plain text and anchors share that one helper', () => {
  const body = read('app/components/message/RenderBody.tsx');
  assert.match(body, /from '\.\.\/\.\.\/\.\.\/oysterun\/OysterunSiteLinkify'/);
  assert.doesNotMatch(body, /const withOysterunSiteBrowserLinkifyOptions/);
  const helper = read('oysterun/OysterunSiteLinkify.tsx');
  assert.match(helper, /'data-oysterun-inline-link-kind': 'browser_link'/);
});
