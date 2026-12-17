import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { JSDOM } from 'jsdom';
import hljs from 'highlight.js/lib/common';
import { OysterunPreviewSurface } from './PreviewSurface';
import { standalonePreviewPresentation } from '../surfaces/preview/standalonePreviewPresentation';
import {
  renderStandaloneCode,
  standaloneCodeHighlighter,
} from '../surfaces/preview/standalonePreviewCode';
const dom = new JSDOM('<div id="mount"></div>', { url: 'http://localhost/' });
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
dom.window.HTMLElement.prototype.scrollIntoView = function () {};
const { createRoot } = await import('react-dom/client');
const { act, Simulate } = await import('react-dom/test-utils');
hljs.configure({ languages: hljs.listLanguages().sort() });
const content = 'payload = "<img src=x onerror=alert(1)>"\nprint("& < > C016 literal code")\n';
const expected = document.createElement('code');
expected.className = 'language-python';
expected.textContent = content;
hljs.highlightElement(expected);
const tokens = (root: Element) =>
  Array.from(root.querySelectorAll('span[class^="hljs"]')).map((e) => [e.className, e.textContent]);
async function mount(standalone = true, language = 'python') {
  const root = createRoot(document.getElementById('mount')!);
  const request = {
    read: async () => ({
      path: '/sample.py',
      name: 'sample.py',
      content,
      size_bytes: 74,
      preview_kind: 'code' as const,
      language,
      text_available: true,
    }),
    readFullText: async () => content,
    save: async () => {},
    download: async () => ({ blob: new Blob(), contentType: 'text/plain' }),
    resolveAssetUrl: () => '',
  };
  await act(async () =>
    root.render(
      <OysterunPreviewSurface
        route={{ path: '/sample.py', mode: 'rendered' }}
        request={request}
        navigation={{ replaceMode: () => {}, returnToSource: () => {}, insertPath: () => {} }}
        clipboard={{ writeText: async () => {} }}
        renderer={{
          renderMarkdown: () => null,
          ...(standalone ? { renderCode: renderStandaloneCode } : {}),
        }}
        presentation={standalone ? standalonePreviewPresentation : undefined}
      />
    )
  );
  const click = (label: string) => {
    const b = Array.from(document.querySelectorAll('button')).find(
      (e) => e.textContent?.trim() === label || e.getAttribute('aria-label') === label
    );
    assert.ok(b, label);
    act(() => Simulate.click(b));
  };
  return { root, click };
}
test('actual standalone consumer retains original 11.11.1 tokens, escaped payload, and tokens through search updates', async () => {
  const mounted = await mount();
  try {
    assert.equal(hljs.versionString, '11.11.1');
    assert.deepEqual(standaloneCodeHighlighter.listLanguages(), hljs.listLanguages().sort());
    assert.deepEqual(tokens(document), tokens(expected));
    assert.ok(tokens(document).length > 0);
    assert.equal(document.querySelector('pre code')?.textContent, content);
    assert.equal(document.querySelector('pre code img'), null);
    mounted.click('Find');
    const input = document.querySelector('input')!;
    act(() => {
      input.value = 'literal';
      Simulate.change(input);
    });
    assert.equal(document.querySelector('mark.pf-current')?.textContent, 'literal');
    assert.deepEqual(tokens(document), tokens(expected));
    act(() => {
      input.value = '';
      Simulate.change(input);
    });
    assert.equal(document.querySelectorAll('mark').length, 0);
    assert.deepEqual(tokens(document), tokens(expected));
    mounted.click('Raw');
    assert.equal(document.querySelectorAll('span[class^="hljs"]').length, 0);
    mounted.click('Rendered');
    assert.deepEqual(tokens(document), tokens(expected));
    mounted.click('Edit');
    mounted.click('Cancel');
    assert.deepEqual(tokens(document), tokens(expected));
  } finally {
    act(() => mounted.root.unmount());
  }
});
for (const language of ['', 'unknown-language'])
  test(`actual standalone original detection: ${language || 'auto'}`, async () => {
    const original = document.createElement('code');
    if (language) original.className = `language-${language}`;
    original.textContent = content;
    hljs.highlightElement(original);
    const mounted = await mount(true, language);
    try {
      assert.deepEqual(tokens(document), tokens(original));
      assert.equal(document.querySelector('pre code')?.textContent, content);
    } finally {
      act(() => mounted.root.unmount());
    }
  });
test('default Session consumer retains its unhighlighted escaped code behavior', async () => {
  const mounted = await mount(false);
  try {
    assert.equal(document.querySelectorAll('span[class^="hljs"]').length, 0);
    assert.equal(document.querySelector('pre code')?.textContent, content);
  } finally {
    act(() => mounted.root.unmount());
  }
});
