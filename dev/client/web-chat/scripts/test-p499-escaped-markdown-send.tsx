import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// P499 exercises the composer's actual Matrix-content decision. `body` remains
// plain preview text, while an escape that was consumed during plain-text
// conversion forces `formatted_body` even when the two strings look equal, and
// the composer records where the escapes were (correction 3) so Host link
// annotations, which parse `body` as Markdown, keep the markers literal.
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://p499.test/app' });
(dom.window as unknown as { fetch: typeof fetch }).fetch = globalThis.fetch;
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  HTMLAnchorElement: dom.window.HTMLAnchorElement,
  Node: dom.window.Node,
  location: dom.window.location,
  localStorage: dom.window.localStorage,
  sessionStorage: dom.window.sessionStorage,
  XMLHttpRequest: dom.window.XMLHttpRequest,
  MouseEvent: dom.window.MouseEvent,
});

const {
  hasMarkdownEscapeSequences,
  shouldSendFormattedBody,
  toMatrixCustomHTML,
  toPlainText,
  trimCustomHtml,
} = await import('../src/app/components/editor/output');
const { BlockType } = await import('../src/app/components/editor/types');
const { parseBlockMD, parseInlineMD } = await import('../src/app/plugins/markdown');
const { sanitizeCustomHtml, sanitizeText } = await import('../src/app/utils/sanitize');
const { RenderBody } = await import('../src/app/components/message/RenderBody');
const {
  OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY,
  findMarkdownEscapeOffsets,
  readMarkdownEscapeOffsets,
  readOysterunMarkdownEscapeRecord,
  restoreMarkdownEscapes,
  shiftRangeForMarkdownEscapes,
} = await import('../src/app/utils/markdownEscapeOffsets');

const nodes = (input: string) =>
  input.split('\n').map((line) => ({ type: BlockType.Paragraph, children: [{ text: line }] })) as never;

const send = (input: string) => {
  const editor = nodes(input);
  const body = toPlainText(editor, true).trim();
  const formattedBody = trimCustomHtml(
    toMatrixCustomHTML(editor, {
      allowTextFormatting: true,
      allowBlockMarkdown: true,
      allowInlineMarkdown: true,
    })
  );
  const markdownEscapeRemoved = hasMarkdownEscapeSequences(editor, true);
  // As RoomInput: the typed text (escapes kept) against the sent body.
  const source = markdownEscapeRemoved ? toPlainText(editor, false).trim() : undefined;
  return {
    body,
    [OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY]:
      source !== undefined ? findMarkdownEscapeOffsets(source, body) : undefined,
    formatted_body: shouldSendFormattedBody(formattedBody, body, { markdownEscapeRemoved })
      ? formattedBody
      : undefined,
    markdownEscapeRemoved,
  };
};

const timelineHtml = (content: ReturnType<typeof send>) =>
  content.formatted_body ?? sanitizeCustomHtml(parseBlockMD(sanitizeText(content.body), parseInlineMD));

const view = (html: string) => {
  const holder = document.createElement('div');
  holder.innerHTML = html;
  return holder;
};

const literal = (input: string, expected: string) => {
  const content = send(input);
  assert.equal(content.body, expected);
  assert.equal(content.markdownEscapeRemoved, true);
  assert.notEqual(content.formatted_body, undefined, 'a consumed escape must force formatted_body');
  const shown = view(timelineHtml(content));
  assert.equal(shown.textContent, expected);
  assert.equal(shown.querySelectorAll('i,em,strong,code').length, 0, shown.innerHTML);
  // Notification and Telegram preview projections consume the Matrix plain body.
  assert.equal(content.body, expected, 'notification preview text');
  assert.equal(content.body, expected, 'Telegram preview text');
};

literal('\\_escaped\\_', '_escaped_');
literal('\\*star\\*', '*star*');
literal('\\`code\\`', '`code`');

{
  const content = send('\\_escaped\\_ and **b**');
  assert.equal(content.body, '_escaped_ and **b**');
  assert.equal(content.markdownEscapeRemoved, true);
  const shown = view(timelineHtml(content));
  assert.equal(shown.textContent, '_escaped_ and b');
  assert.equal(shown.querySelector('strong')?.textContent, 'b');
  assert.equal(shown.querySelectorAll('i,em').length, 0);
}

for (const [input, selector, expected] of [
  ['_italic_', 'i', 'italic'],
  ['**bold**', 'strong', 'bold'],
] as const) {
  const content = send(input);
  assert.equal(content.markdownEscapeRemoved, false);
  assert.equal(view(timelineHtml(content)).querySelector(selector)?.textContent, expected);
}

for (const input of ['SIGNED_IN_AGAIN', 'snake_case_name', 'file_name.mjs']) {
  const content = send(input);
  assert.equal(content.markdownEscapeRemoved, false);
  const shown = view(timelineHtml(content));
  assert.equal(shown.textContent, input);
  assert.equal(shown.querySelectorAll('i,em,u').length, 0);
}

{
  const content = send('plain text');
  assert.equal(content.formatted_body, undefined, 'ordinary plain messages keep their current payload');
}


// The record rebuilds exactly what was typed; nothing is recorded without escapes.
for (const typed of ['\\_escaped\\_', '\\*s\\* see /a/__init__.py end', '\\\\_x', 'a\\_b\\_c **d**', '\\# not heading']) {
  const content = send(typed);
  const offsets = content[OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY];
  assert.ok(Array.isArray(offsets), typed);
  assert.equal(restoreMarkdownEscapes(content.body, offsets), toPlainText(nodes(typed), false).trim(), typed);
}
for (const typed of ['plain', '_italic_ **bold**', 'see /a/__init__.py end', 'C:\\temp\\new folder\\a.txt']) {
  assert.equal(send(typed)[OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY], undefined, typed);
}
assert.equal(findMarkdownEscapeOffsets('\\_x', '/shrug _x'), undefined, 'a command-rewritten body records nothing');
assert.deepEqual(shiftRangeForMarkdownEscapes([0, 3, 9], 3, 9), { start: 5, end: 11 });
for (const bad of [[3, 1], [-1], [1.5], ['1'], [99], [], 'x', null]) {
  assert.equal(readMarkdownEscapeOffsets('abc', bad), undefined, JSON.stringify(bad));
}

type Annotation = { rawText: string; target: string; kind: 'browser_link' | 'external_url'; displayText?: string };
const render = (content: ReturnType<typeof send>, annotations: Annotation[], withRecord = true) =>
  renderToStaticMarkup(
    React.createElement(RenderBody, {
      body: content.body,
      customBody: content.formatted_body,
      oysterunMarkdownEscapeOffsets: withRecord ? content[OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY] : undefined,
      oysterunLinkAnnotations: annotations.map((annotation) => {
        const start = content.body.indexOf(annotation.rawText);
        assert.notEqual(start, -1, annotation.rawText);
        return {
          kind: annotation.kind,
          source: 'p499-test',
          raw_text: annotation.rawText,
          display_text: annotation.displayText ?? annotation.rawText,
          target: annotation.target,
          start_utf16: start,
          end_utf16: start + annotation.rawText.length,
        };
      }),
      htmlReactParserOptions: {},
      linkifyOpts: {},
    })
  );

const pathLink: Annotation = { rawText: '/Users/test/config.json', target: 'https://example.test/config.json', kind: 'external_url' };
const initLink: Annotation = { rawText: '/Users/test/input/__init__.py', target: 'https://example.test/__init__.py', kind: 'external_url', displayText: '__init__.py' };
const siteLink: Annotation = { rawText: '/sites/example', target: '/sites/example', kind: 'browser_link' };
const mdSiteLink: Annotation = { rawText: '[Site](/sites/p499-hp/)', target: '/sites/p499-hp/', kind: 'browser_link', displayText: 'Site' };

// Escaped markers stay literal in every combination the Verifiers used; links keep target and label.
for (const [typed, literalText, links, extra] of [
  ['\\_escaped\\_ see /Users/test/config.json', '_escaped_ see', [pathLink], null],
  ['\\*star\\* see /sites/example end', '*star* see', [siteLink], null],
  ['\\*star\\* [Site](/sites/p499-hp/) end', '*star* Site end', [mdSiteLink], null],
  ['\\*s\\* see /Users/test/input/__init__.py end', '*s* see __init__.py end', [initLink], null],
  ['\\_escaped\\_ and **b** see /Users/test/config.json', '_escaped_ and b see', [pathLink], 'strong'],
  ['\\*a\\* [Site](/sites/p499-hp/) and /Users/test/config.json', '*a* Site and', [mdSiteLink, pathLink], null],
] as const) {
  const content = send(typed);
  const html = render(content, links as Annotation[]);
  const shown = view(html);
  assert.ok(shown.textContent?.includes(literalText), `${typed}\n${html}`);
  assert.equal(shown.querySelectorAll('i,em,u').length, 0, `${typed}\n${html}`);
  if (extra) assert.equal(shown.querySelector(extra)?.textContent, 'b', html);
  const anchors = [...shown.querySelectorAll('a')];
  assert.equal(anchors.length, (links as Annotation[]).length, `${typed}: no link may be dropped\n${html}`);
  (links as Annotation[]).forEach((link, index) => {
    assert.equal(anchors[index].textContent, link.displayText ?? link.rawText, html);
  });
  // Same anchor as the unescaped message: target and styling come from the same annotation code.
  const plainTyped = typed.replace(/\\/g, '');
  const plainAnchors = [...view(render(send(plainTyped), links as Annotation[])).querySelectorAll('a')];
  anchors.forEach((anchor, index) => assert.equal(anchor.outerHTML, plainAnchors[index].outerHTML, `${typed}: anchor`));
}

// No escapes: no record, so RenderBody takes the unchanged path; with or without the prop the output is equal.
for (const [typed, links] of [
  ['see /Users/test/input/__init__.py end', [initLink]],
  ['**b** see /Users/test/input/__init__.py end', [initLink]],
  ['plain /Users/test/config.json', [pathLink]],
  ['plain [Site](/sites/p499-hp/) and **b**', [mdSiteLink]],
] as const) {
  const content = send(typed);
  assert.equal(content[OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY], undefined, typed);
  const html = render(content, links as Annotation[]);
  assert.equal(html, render(content, links as Annotation[], false), typed);
  assert.equal(view(html).querySelectorAll('a').length, (links as Annotation[]).length, `${typed}\n${html}`);
}
{
  // The __init__.py path stays one clickable link (the verify3 F2 case).
  const html = render(send('see /Users/test/input/__init__.py end'), [initLink]);
  assert.equal(view(html).querySelector('a')?.textContent, '__init__.py', html);
  assert.equal(view(html).querySelectorAll('u').length, 0, html);
}
// A stored record that does not fit the body is ignored (old or foreign events).
{
  const content = send('see /Users/test/config.json');
  const html = renderToStaticMarkup(React.createElement(RenderBody, {
    body: content.body, customBody: content.formatted_body, oysterunMarkdownEscapeOffsets: [999],
    oysterunLinkAnnotations: [{ kind: 'external_url', source: 'p499-test', raw_text: pathLink.rawText, display_text: pathLink.rawText,
      target: pathLink.target, start_utf16: 4, end_utf16: 4 + pathLink.rawText.length }],
    htmlReactParserOptions: {}, linkifyOpts: {},
  }));
  assert.equal(html, render(content, [pathLink], false));
}

console.log('PASS P499 escaped Markdown send payload, recorded escapes, timeline display, links and preview text');

// Correction 4 (Verifier 1 F3): a record is used only when it belongs to its body.
{
  // Every genuine composer record is accepted.
  for (const typed of ['\\_escaped\\_', '\\*s\\* see /a/__init__.py end', 'a\\_b\\_c **d**', '\\# not heading', 'x\n\\> quoted \\*y\\*']) {
    const content = send(typed);
    const offsets = content[OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY];
    assert.deepEqual(readMarkdownEscapeOffsets(content.body, offsets), offsets, JSON.stringify(typed));
  }
  const noEscape = send('Y11N: see /Users/test/input/__init__.py end');
  const escaped = send('\\_escaped\\_ see /Users/test/config.json');
  const other = send('Y7: \\*s\\* x');
  // Crafted: [0] before a non-escaped character; [6,8] inside a word; a record from another message.
  for (const [label, content, record, links] of [
    ['[0] on a message without escapes', noEscape, [0], [initLink]],
    ['[6,8] inside a word', noEscape, [6, 8], [initLink]],
    ['a record copied from another message', escaped, other[OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY], [pathLink]],
    ['an offset at the end of the body', noEscape, [noEscape.body.length], [initLink]],
  ] as const) {
    assert.equal(readMarkdownEscapeOffsets(content.body, record), undefined, label);
    const forged = renderToStaticMarkup(React.createElement(RenderBody, {
      body: content.body, customBody: content.formatted_body, oysterunMarkdownEscapeOffsets: record,
      oysterunLinkAnnotations: (links as Annotation[]).map((annotation) => {
        const start = content.body.indexOf(annotation.rawText);
        return { kind: annotation.kind, source: 'p499-test', raw_text: annotation.rawText,
          display_text: annotation.displayText ?? annotation.rawText, target: annotation.target,
          start_utf16: start, end_utf16: start + annotation.rawText.length };
      }),
      htmlReactParserOptions: {}, linkifyOpts: {},
    }));
    assert.equal(forged, render(content, links as Annotation[], false), `${label}: renders exactly as without a record`);
    assert.ok(!forged.includes('\\'), `${label}: no visible backslash\n${forged}`);
  }
  // Edits: only the record inside m.new_content counts; a stale top-level one is ignored.
  const stale = { body: '* edited', 'm.relates_to': { rel_type: 'm.replace', event_id: '$x' },
    'm.new_content': { body: 'edited' }, [OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY]: [6, 14] };
  assert.equal(readOysterunMarkdownEscapeRecord(stale), undefined, 'stale record on an edit');
  const fresh = { ...stale, 'm.new_content': { body: '_e_', [OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY]: [0, 2] } };
  assert.deepEqual(readOysterunMarkdownEscapeRecord(fresh), [0, 2], 'the new content\'s own record');
  assert.deepEqual(readOysterunMarkdownEscapeRecord({ body: '_e_', [OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY]: [0, 2] }), [0, 2]);
}
console.log('PASS P499 correction 4: records are used only when they belong to their body');
