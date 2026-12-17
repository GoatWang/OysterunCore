// ROUND_20261109 Owner recheck finding: a numbered list whose items each open a
// fenced code block on the item line rendered with fences paired across items.
// A fence that opens on a list item line, or on a line inside an item, now
// renders as a code block inside that item, verbatim; text without such a list
// parses exactly as before.
import assert from 'node:assert/strict';
import path from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const webChat = path.resolve(import.meta.dirname, '..');
const compiled = path.join(process.env.TMPDIR || '/tmp', `r1109-list-code-${process.pid}.mjs`);
await build({
  entryPoints: [path.join(webChat, 'src/app/plugins/markdown/index.ts')],
  outfile: compiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});
const { parseBlockMD, parseInlineMD } = await import(pathToFileURL(compiled).href);
const md = (text) => parseBlockMD(text, parseInlineMD);
const codes = (html) => [...html.matchAll(/<pre data-md="```"><code([^>]*)>([\s\S]*?)<\/code><\/pre>/g)].map((m) => ({ att: m[1], body: m[2] }));

const OWNER_SOURCE = [
  '依序送出下面四則訊息，每則各送一次，並等 Codex 回覆完再送下一則：',
  '1. ```',
  '   \\_escaped\\_',
  '   ```',
  '2. ```',
  '   \\*star\\*',
  '   ```',
  '3. ```',
  '   \\_escaped\\_ and **b**',
  '   ```',
  '4. ```',
  '   _斜體_ **粗體** SIGNED_IN_AGAIN',
  '   ```',
].join('\n');

test("the Owner's exact source: four items, each one code block, verbatim, no fence lines shown", () => {
  const html = md(OWNER_SOURCE);
  assert.match(html, /^依序送出下面四則訊息，每則各送一次，並等 Codex 回覆完再送下一則：<br\/><ol data-md="1" start="1">/);
  const items = html.match(/<li>[\s\S]*?<\/li>/g);
  assert.equal(items.length, 4, html);
  assert.deepEqual(codes(html).map((c) => c.body), [
    '\\_escaped\\_\n',
    '\\*star\\*\n',
    '\\_escaped\\_ and **b**\n',
    '_斜體_ **粗體** SIGNED_IN_AGAIN\n',
  ]);
  items.forEach((item) => assert.equal(codes(item).length, 1, item));
  assert.doesNotMatch(html.replace(/<pre[\s\S]*?<\/pre>/g, ''), /```/, 'no fence line outside a code block');
  assert.doesNotMatch(html, /<(em|i|strong)\b/, 'code content is not formatted');
});

test('bullet list variant', () => {
  const html = md('- ```\n  a_b_c\n  ```\n- ```\n  *x*\n  ```');
  assert.match(html, /^<ul data-md="-"><li><pre/);
  assert.deepEqual(codes(html).map((c) => c.body), ['a_b_c\n', '*x*\n']);
});

test('nested indentation: a fence in a nested item stays in that item', () => {
  const html = md('1. outer\n   - ```js\n     const a = 1;\n     ```\n   - plain\n2. next');
  assert.match(html, /<ol data-md="1" start="1"><li><p>outer<\/p><ul data-md="-"><li><pre data-md="```"><code class="language-js">const a = 1;\n<\/code><\/pre><\/li><li><p>plain<\/p><\/li><\/ul><\/li><li><p>next<\/p><\/li><\/ol>/);
});

test('a list with mixed text and code items', () => {
  const html = md('1. text **b**\n2. ```\n   code _x_\n   ```\n3. after _i_');
  assert.equal(
    html,
    '<ol data-md="1" start="1"><li><p>text <strong data-md="**">b</strong></p></li><li><pre data-md="```"><code>code _x_\n</code></pre></li><li><p>after <i data-md="_">i</i></p></li></ol>'
  );
});

test('a fence with a language tag, and one opened on a line inside the item', () => {
  assert.deepEqual(codes(md('1. ```python\n   print(1)\n   ```')), [{ att: ' class="language-python"', body: 'print(1)\n' }]);
  const html = md('1. Run:\n   ```sh\n   npm ci\n   ```\n2. Done');
  assert.equal(
    html,
    '<ol data-md="1" start="1"><li><p>Run:</p><pre data-md="```"><code class="language-sh">npm ci\n</code></pre></li><li><p>Done</p></li></ol>'
  );
  // A blank line inside an item's code block stays in the block.
  assert.deepEqual(codes(md('1. ```\n   a\n\n   b\n   ```')).map((c) => c.body), ['a\n\nb\n']);
});

test('an unclosed fence ends at the next item of its list, not later', () => {
  // Verifier 1 F1 (LV8): the next item stays its own item.
  assert.equal(
    md('LV8 unclosed:\n1. ```\n   never closed\n2. next item\nafter list'),
    'LV8 unclosed:<br/><ol data-md="1" start="1"><li><pre data-md="```"><code>never closed\n</code></pre></li><li><p>next item</p></li></ol>after list'
  );
  // Unclosed in the last item: the code runs to the end of the list.
  assert.equal(
    md('1. a\n2. ```\n   x\n   y'),
    '<ol data-md="1" start="1"><li><p>a</p></li><li><pre data-md="```"><code>x\ny\n</code></pre></li></ol>'
  );
  // Followed by a paragraph that is not a list line: the paragraph stays outside.
  assert.equal(
    md('1. ```\n   x\nparagraph _i_'),
    '<ol data-md="1" start="1"><li><pre data-md="```"><code>x\n</code></pre></li></ol>paragraph <i data-md="_">i</i>'
  );
  // A nested item line inside an unclosed fence is indented to the code: it stays code; `2.` ends it.
  assert.equal(
    md('1. ```\n   - inner\n     more\n2. next'),
    '<ol data-md="1" start="1"><li><pre data-md="```"><code>- inner\n  more\n</code></pre></li><li><p>next</p></li></ol>'
  );
  // An unclosed fence in a nested item ends at the next nested item, and at the outer next item.
  assert.equal(
    md('1. outer\n   - ```\n     a\n   - b\n2. c'),
    '<ol data-md="1" start="1"><li><p>outer</p><ul data-md="-"><li><pre data-md="```"><code>a\n</code></pre></li><li><p>b</p></li></ul></li><li><p>c</p></li></ol>'
  );
  // A fence opened on a continuation line ends at the next item too.
  assert.equal(
    md('1. Run:\n   ```sh\n   npm ci\n2. Done'),
    '<ol data-md="1" start="1"><li><p>Run:</p><pre data-md="```"><code class="language-sh">npm ci\n</code></pre></li><li><p>Done</p></li></ol>'
  );
});

test('everything without a fence in a list parses as before (the rule does not match)', () => {
  for (const [text, expected] of [
    ['1. a\n2. b', '<ol data-md="1" start="1"><li><p>a</p></li><li><p>b</p></li></ol>'],
    ['- a\n  - b', '<ul data-md="-"><li><p>a</p><ul data-md="-"><li><p>b</p></li></ul></li></ul>'],
    ['```\ncode\n```', '<pre data-md="```"><code>code\n</code></pre>'],
    ['```js\n1. ```\n```', '<pre data-md="```"><code class="language-js">1. ```\n</code></pre>'],
    ['SIGNED_IN_AGAIN snake_case', 'SIGNED_IN_AGAIN snake_case'],
    ['1. ````\n   four ticks\n   ````', '<ol data-md="1" start="1"><li><p>````<br/>four ticks<br/>````</p></li></ol>'],
  ]) {
    assert.equal(md(text), expected, text);
  }
  // A top-level fence before the list is still a top-level block.
  const html = md('```\ntop\n```\n1. ```\n   inner\n   ```');
  assert.deepEqual(codes(html).map((c) => c.body), ['top\n', 'inner\n']);
  assert.match(html, /<ol data-md="1" start="1"><li><pre/);
});
