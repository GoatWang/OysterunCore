import assert from 'node:assert/strict';
import test from 'node:test';
import parse from 'html-react-parser';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import { LINKIFY_OPTS, getReactCustomHtmlParser } from '../../app/plugins/react-custom-html-parser';
import { sanitizeCustomHtml } from '../../app/utils/sanitize';

const matrixClient = {
  getRoom: () => undefined,
  getUserId: () => '@preview:test',
} as never;

const render = (html: string, regex?: RegExp, current?: number) =>
  TestRenderer.create(
    <>
      {parse(
        sanitizeCustomHtml(html),
        getReactCustomHtmlParser(matrixClient, undefined, {
          linkifyOpts: LINKIFY_OPTS,
          highlightRegex: regex,
          highlightCurrentMatch: current,
        })
      )}
    </>
  );

const previewMatches = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root.findAll((node) => node.props?.['data-oysterun-preview-search-match'] === 'true');

test('indexes Preview matches across Markdown nodes, links, and emoji', () => {
  const tree = render(
    '<p>Alpha 😀</p><p><a href="https://example.com">safe link</a> alpha</p><p>ALPHA</p>',
    /alpha/gi,
    1
  );
  const matches = previewMatches(tree);
  assert.equal(matches.length, 3);
  assert.deepEqual(
    matches.map((node) => node.props['data-oysterun-preview-search-current']),
    ['false', 'true', 'false']
  );
  assert.equal(tree.root.findAllByType('a')[0].props.href, 'https://example.com');
  assert.match(JSON.stringify(tree.toJSON()), /😀/u);
  tree.unmount();
});

test('normalizes Preview Markdown separators without changing content nodes', () => {
  const tree = render(
    '<h1 data-md="#">Heading</h1><br>Alpha<br>alpha<br><br><a href="https://example.com">Sibling</a><br>',
    /alpha/gi,
    0
  );
  // P651 F1: the blank line (second <br>) between paragraphs stays; after the heading and at the end it is dropped.
  assert.equal(tree.root.findAllByType('br').length, 3);
  assert.equal(tree.root.findByType('a').props.href, 'https://example.com');
  assert.match(JSON.stringify(tree.toJSON()), /Heading/);
  assert.equal(previewMatches(tree).length, 2);
  tree.unmount();
});

test('recreated Preview parser tracks next, previous, query, case, no-match, and clear states', () => {
  const html = '<p>Alpha alpha</p><p>ALPHA</p>';
  for (const current of [2, 0]) {
    const tree = render(html, /alpha/gi, current);
    const matches = previewMatches(tree);
    assert.equal(matches.length, 3);
    assert.equal(
      matches.findIndex((node) => node.props['data-oysterun-preview-search-current'] === 'true'),
      current
    );
    tree.unmount();
  }

  const caseSensitive = render(html, /Alpha/g, 0);
  assert.equal(previewMatches(caseSensitive).length, 1);
  caseSensitive.unmount();

  const noMatch = render(html, /missing/gi, 0);
  assert.equal(previewMatches(noMatch).length, 0);
  noMatch.unmount();

  const cleared = render(html);
  assert.equal(previewMatches(cleared).length, 0);
  cleared.unmount();
});

test('ordinary Chat highlighting keeps the existing branch and sanitizer', () => {
  const tree = render('<p>alpha <a href="javascript:alert(1)">unsafe</a> 😀</p>', /alpha/gi);
  assert.equal(previewMatches(tree).length, 0);
  const highlights = tree.root.findAll((node) => node.props.className === 'highlightText');
  assert.equal(highlights.length, 1);
  assert.equal(tree.root.findByType('a').props.href, undefined);
  assert.match(JSON.stringify(tree.toJSON()), /😀/u);
  tree.unmount();
});

import { standalonePreviewParser } from '../surfaces/preview/standalonePreviewParser';
import { renderStandaloneMarkdown } from '../surfaces/preview/standalonePreviewMarkdown.mjs';

test('standalone Markdown uses original paragraph/mark markup through the shared sanitizer and parser', () => {
  const html = renderStandaloneMarkdown('# Heading\n\nAlpha\nalpha\n\n[alpha](page.html)\n\n<script>alert(1)</script>');
  const tree = TestRenderer.create(<>{parse(sanitizeCustomHtml(html), standalonePreviewParser(/alpha/gi, 1))}</>);
  const marks = tree.root.findAllByType('mark');
  assert.equal(marks.length, 3);
  assert.deepEqual(marks.map(node => node.props.className), ['pf-match', 'pf-match pf-current', 'pf-match']);
  assert.equal(tree.root.findAllByType('script').length, 0);
  assert.equal(tree.root.findAllByType('br').length, 1);
  assert.equal(tree.root.findByType('a').props.href, 'page.html');
  tree.unmount();
});
