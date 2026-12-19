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

// P842: Markdown tables embedded inside lists (both with and without fenced code blocks).
const P842_IMG_0397_SOURCE = [
  '1. **背景**',
  '   - **階段內容：** App 內手動 Bug 回報表單與單一自動草稿（P835）。',
  '',
  '2. **環境**',
  '   - **讀取測試主機密碼（若需重新登入，請於 Mac 終端機執行）：**',
  '     ```bash',
  '     cat "/tmp/example-walk-env/walk-host-password.txt"',
  '     ```',
  '',
  '3. **預備狀態**',
  '   - 承接乾淨空白草稿。',
  '',
  '4. **步驟**',
  '   1. 點側邊欄 **Bug 圖示**，確認空白表單符合設計。',
  '   2. 依下表填入欄位（直接整段貼上或依序輸入即可）：',
  '',
  '      | 欄位 | 填入值 |',
  '      |---|---|',
  '      | `Title` | `Walk test manual bug report draft` |',
  '      | `Affected surface` | `Explorer / Preview` |',
  '      | `What happened` | `Opening a nested markdown file preview worked, testing manual draft auto-save and click-to-preview.` |',
  '      | `Steps to reproduce` | `1. Open Bug Report` / `2. Fill fields and attach sample image` / `3. Close with X and reload` |',
  '      | `Expected behavior` | `Draft and attachment persist across reload without extra notices.` |',
  '      | `Contact email` | *保持空白* |',
  '      | `Include sanitized diagnostic report` | *保持勾選* |',
  '',
  '      可複製輸入文字：',
  '      ```text',
  '      Walk test manual bug report draft',
  '      ```',
  '   3. 任選一張手機／電腦裡的小圖（PNG 或 JPG）上傳。',
].join('\n');

test('P842 IMG_0397 structure: list with bash/text code blocks and 6-space nested table renders real table inside <li>', () => {
  const html = md(P842_IMG_0397_SOURCE);
  assert.match(html, /^<ol data-md="1" start="1">/, html);
  assert.equal((html.match(/<table data-md="\|"/g) ?? []).length, 1, html);
  assert.match(
    html,
    /<table data-md="\|" data-oysterun-md="\| 欄位 \| 填入值 \|\n\|---\|---\|\n[\s\S]*?\| `Include sanitized diagnostic report` \| \*保持勾選\* \|"><thead><tr><th>欄位<\/th><th>填入值<\/th><\/tr><\/thead><tbody>[\s\S]*?<td><code data-md="`">Title<\/code><\/td><td><code data-md="`">Walk test manual bug report draft<\/code><\/td>[\s\S]*?<td><code data-md="`">Contact email<\/code><\/td><td><i data-md="\*">保持空白<\/i><\/td>[\s\S]*?<\/tbody><\/table>/
  );
  // No raw pipe table delimiter outside the data-oysterun-md attribute.
  const withoutTableAttr = html.replace(/data-oysterun-md="[^"]*"/g, '');
  assert.doesNotMatch(withoutTableAttr, /\|---\|---\|/, html);
  // Both bash and text code blocks stay intact inside their list items.
  assert.deepEqual(
    codes(html),
    [
      {
        att: ' class="language-bash"',
        body: 'cat "/tmp/example-walk-env/walk-host-password.txt"\n',
      },
      {
        att: ' class="language-text"',
        body: 'Walk test manual bug report draft\n',
      },
    ]
  );
  // Outer list has 4 items and inner list under step 4 has 3 items without resetting numbering.
  assert.match(
    html,
    /<ol data-md="1" start="1"><li><p>點側邊欄[\s\S]*?<\/li><li><p>依下表填入欄位[\s\S]*?<table[\s\S]*?<\/table><p>可複製輸入文字：<\/p><pre data-md="```"><code class="language-text">Walk test manual bug report draft\n<\/code><\/pre><\/li><li><p>任選一張[\s\S]*?<\/li><\/ol><\/li><\/ol>$/
  );
});

test('P842 non-code list with indented table keeps table inside <li> and preserves list numbering', () => {
  const loose = [
    '1. First step',
    '2. Fill fields:',
    '',
    '   | Field | Value |',
    '   |---|---|',
    '   | **Name** | `demo` |',
    '',
    '3. Third step',
  ].join('\n');
  const looseHtml = md(loose);
  assert.equal((looseHtml.match(/<ol\b/g) ?? []).length, 1, looseHtml);
  assert.equal(
    looseHtml,
    '<ol data-md="1" start="1"><li><p>First step</p></li><li><p>Fill fields:</p><table data-md="|" data-oysterun-md="| Field | Value |\n|---|---|\n| **Name** | `demo` |"><thead><tr><th>Field</th><th>Value</th></tr></thead><tbody><tr><td><strong data-md="**">Name</strong></td><td><code data-md="`">demo</code></td></tr></tbody></table></li><li><p>Third step</p></li></ol>'
  );

  const tight = [
    '1. First step',
    '2. Fill fields:',
    '   | Field | Value |',
    '   |---|---|',
    '   | [Docs](https://example.com) | *note* |',
    '   After table in item 2',
    '3. Third step',
  ].join('\n');
  const tightHtml = md(tight);
  assert.equal((tightHtml.match(/<ol\b/g) ?? []).length, 1, tightHtml);
  assert.match(
    tightHtml,
    /^<ol data-md="1" start="1"><li><p>First step<\/p><\/li><li><p>Fill fields:<\/p><table data-md="\|" data-oysterun-md="\| Field \| Value \|\n\|---\|---\|\n\| \[Docs\]\(https:\/\/example\.com\) \| \*note\* \|"><thead><tr><th>Field<\/th><th>Value<\/th><\/tr><\/thead><tbody><tr><td><a data-md href="https:\/\/example\.com">Docs<\/a><\/td><td><i data-md="\*">note<\/i><\/td><\/tr><\/tbody><\/table><p>After table in item 2<\/p><\/li><li><p>Third step<\/p><\/li><\/ol>$/
  );
});

test('P842 safety: pipe tables inside list code blocks or top-level code blocks stay verbatim, and non-table pipes stay <p>', () => {
  const codeTableInList = [
    '1. Example table syntax:',
    '   ```markdown',
    '   | a | b |',
    '   |---|---|',
    '   | 1 | 2 |',
    '   ```',
    '2. Done',
  ].join('\n');
  const codeHtml = md(codeTableInList);
  assert.doesNotMatch(codeHtml, /<table\b/, codeHtml);
  assert.deepEqual(codes(codeHtml), [
    { att: ' class="language-markdown"', body: '| a | b |\n|---|---|\n| 1 | 2 |\n' },
  ]);

  const listTableInTopFence = [
    '```markdown',
    '1. Item',
    '   | a | b |',
    '   |---|---|',
    '   | 1 | 2 |',
    '```',
  ].join('\n');
  const topFenceHtml = md(listTableInTopFence);
  assert.doesNotMatch(topFenceHtml, /<table\b|<ol\b/, topFenceHtml);
  assert.deepEqual(codes(topFenceHtml), [
    { att: ' class="language-markdown"', body: '1. Item\n   | a | b |\n   |---|---|\n   | 1 | 2 |\n' },
  ]);

  // Single pipe line or missing valid delimiter stays plain <p>.
  assert.equal(
    md('1. option A | option B\n2. | header | only |\n   | no | delimiter |'),
    '<ol data-md="1" start="1"><li><p>option A | option B</p></li><li><p>| header | only |<br/>| no | delimiter |</p></li></ol>'
  );

  // Top-level tables before and after lists (including pipeless tables whose row looks like a list item) keep working.
  const topAndList = [
    '| Top A | Top B |',
    '|---|---|',
    '| x | y |',
    '',
    '1. Item 1:',
    '   | Inner A | Inner B |',
    '   |---|---|',
    '   | 1 | 2 |',
    '2. Item 2',
  ].join('\n');
  const topAndListHtml = md(topAndList);
  assert.equal((topAndListHtml.match(/<table data-md="\|"/g) ?? []).length, 2, topAndListHtml);
  assert.match(topAndListHtml, /^<table[\s\S]*?<\/table><br\/><br\/><ol data-md="1" start="1"><li><p>Item 1:<\/p><table[\s\S]*?<\/table><\/li><li><p>Item 2<\/p><\/li><\/ol>$/);

  const pipelessTopTable = 'Col 1 | Col 2\n---|---\n1. item | val';
  assert.equal(
    md(pipelessTopTable),
    '<table data-md="|" data-oysterun-md="Col 1 | Col 2\n---|---\n1. item | val"><thead><tr><th>Col 1</th><th>Col 2</th></tr></thead><tbody><tr><td>1. item</td><td>val</td></tr></tbody></table>'
  );
});
