import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';

// P355: Chat Markdown display. Agent replies go through the real Chat path (sanitizeText -> parseBlockMD with
// parseInlineMD -> sanitizeCustomHtml -> the Chat's HTML-to-React components) rendered into a DOM; Owner messages
// through the composer's toMatrixCustomHTML. Covers the three original messages, bold around inline code, bullet
// and numbered lists with sub-lists, and Chat tables with their copy and full-screen buttons.

const webRoot = resolve(import.meta.dirname, '..');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://p355.test/app' });
const clipboard: string[] = [];
// In a browser window.setTimeout and the global clearTimeout are the same timer system (folds' tooltip uses both).
Object.assign(dom.window, { setTimeout, clearTimeout });
const globals = globalThis as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { userAgent: dom.window.navigator.userAgent, clipboard: { writeText: async (text: string) => clipboard.push(text) } },
});
globals.HTMLElement = dom.window.HTMLElement;
globals.Node = dom.window.Node;
globals.MutationObserver = dom.window.MutationObserver;
globals.getComputedStyle = dom.window.getComputedStyle;
globals.requestAnimationFrame = (callback: () => void) => setTimeout(callback, 0);
globals.cancelAnimationFrame = (handle: number) => clearTimeout(handle);
globals.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import('react')).default;
const { act } = await import('react-dom/test-utils');
const { createRoot } = await import('react-dom/client');
const parse = (await import('html-react-parser')).default;
const { parseBlockMD, parseInlineMD } = await import('../src/app/plugins/markdown');
const { sanitizeCustomHtml, sanitizeText } = await import('../src/app/utils/sanitize');
const { getReactCustomHtmlParser, LINKIFY_OPTS } = await import('../src/app/plugins/react-custom-html-parser');
const { toMatrixCustomHTML } = await import('../src/app/components/editor/output');
const { BlockType } = await import('../src/app/components/editor/types');

const fixtures = JSON.parse(readFileSync(resolve(webRoot, 'scripts/p355-original-messages.json'), 'utf8'));
const matrixClient = { getRoom: () => undefined, getUserId: () => '@owner:p355.test' } as never;
const parserOptions = getReactCustomHtmlParser(matrixClient, undefined, { linkifyOpts: LINKIFY_OPTS });

// The Agent-reply path in RenderBody (markdownToCustomHtml + sanitizeCustomHtml).
const agentHtml = (body: string) =>
  sanitizeCustomHtml(parseBlockMD(sanitizeText(body).replace(/^(\\*)&gt;/gm, '$1>'), parseInlineMD));
// The composer path in RoomInput (one paragraph per line, Markdown on).
const ownerHtml = (text: string) =>
  toMatrixCustomHTML(
    text.split('\n').map((line) => ({ type: BlockType.Paragraph, children: [{ text: line }] })) as never,
    { allowTextFormatting: true, allowBlockMarkdown: true, allowInlineMarkdown: true }
  );

const mount = async (html: string) => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(React.Fragment, null, parse(sanitizeCustomHtml(html), parserOptions)));
  });
  return {
    host,
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
};
const fragment = (html: string) => {
  const holder = document.createElement('div');
  holder.innerHTML = html;
  return holder;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The Chat's icon-button tooltip opens 200 ms after mouseenter; a click (also the end of a tap) cancels it.
const hoverTooltip = async (button: Element) => {
  await act(async () => {
    button.dispatchEvent(new dom.window.MouseEvent('mouseenter'));
    await sleep(320);
  });
  const text = document.querySelector('[role="tooltip"]')?.textContent ?? null;
  await act(async () => {
    button.dispatchEvent(new dom.window.MouseEvent('mouseleave'));
    await sleep(150);
  });
  return text;
};
const tapTooltip = async (button: Element) => {
  await act(async () => {
    button.dispatchEvent(new dom.window.MouseEvent('mouseenter'));
    (button as HTMLElement).click();
    await sleep(320);
  });
  return document.querySelector('[role="tooltip"]')?.textContent ?? null;
};
let cases = 0;
const failures: string[] = [];
const check = async (name: string, fn: () => void | Promise<void>) => {
  cases += 1;
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL ${name}: ${(error as Error).message.split('\n')[0]}`);
  }
};

// --- A. the three original messages ---------------------------------------------------------------------------
// The reference is CommonMark (markdown-it, already the file preview's library): every bold run it finds must be a
// bold run in the Chat, and no `**` may stay visible.
const MarkdownIt = (await import('markdown-it')).default;
const commonMark = new MarkdownIt('commonmark').enable('table');
for (const key of ['qh_bold_heading', 'table_bold_size', 'nested_list_bold'] as const) {
  const reference = fragment(commonMark.render(fixtures[key].body)).querySelectorAll('strong').length;
  await check(`original message ${key}: no raw ** left, ${reference} bold runs as in CommonMark`, async () => {
    assert(reference > 10);
    const view = await mount(agentHtml(fixtures[key].body));
    assert.equal(view.host.textContent?.includes('**'), false, view.host.textContent ?? '');
    assert.equal(view.host.querySelectorAll('strong').length, reference);
    await view.unmount();
  });
}
await check('original Q-H heading: one bold run holding the inline code', () => {
  const html = fragment(agentHtml(fixtures.qh_bold_heading.body));
  const heading = [...html.querySelectorAll('strong')].find((el) => el.textContent?.startsWith('Q-H：'))!;
  assert.equal(heading.textContent, 'Q-H：清理腳本會把已經取消的 connection_mode: "direct" 寫回 Host 設定，要不要另外開一個修正？');
  assert.equal(heading.querySelector('code')?.textContent, 'connection_mode: "direct"');
});
await check('original table: bold with code inside a cell, no raw ** in any cell', () => {
  const html = fragment(agentHtml(fixtures.table_bold_size.body));
  const cells = [...html.querySelectorAll('td, th')];
  assert.equal(cells.length, 14);
  assert.equal(cells.some((cell) => cell.textContent?.includes('**')), false);
  const first = html.querySelector('tbody tr td strong')!;
  assert.equal(first.textContent, '搬到 ExampleRepo');
  assert.equal(first.querySelector('code')?.textContent, 'ExampleRepo');
});
await check('original Q-E list: indented "- 另外" is a sub-list and the outer list keeps going', () => {
  const html = fragment(agentHtml(fixtures.nested_list_bold.body));
  const sub = [...html.querySelectorAll('li > ul > li')].find((li) => li.textContent?.startsWith('另外，'));
  assert(sub, 'sub-item rendered as a nested list item');
  const outer = sub.parentElement!.closest('ul')!.parentElement!.closest('ul')!;
  assert.equal(outer.getAttribute('data-md'), '-');
  const outerItems = [...outer.children].map((li) => li.firstElementChild?.textContent ?? '');
  assert.deepEqual(outerItems.map((text) => text.slice(0, 6)), ['第 1 部分', '第 2 部分', '搬之前照盤點'].map((t) => t.slice(0, 6)));
  assert.equal(html.textContent?.includes('- 另外'), false);
  assert.equal(html.querySelectorAll('ol').length, 0, 'the message has no numbered list');
});

// --- B. bold and inline code ---------------------------------------------------------------------------------
const inline = (markdown: string) => sanitizeCustomHtml(parseInlineMD(sanitizeText(markdown)));
await check('bold wraps inline code', () => {
  assert.equal(inline('**move to `X`**'), '<strong data-md="**">move to <code data-md="`">X</code></strong>');
  assert.equal(
    inline('a **`one` and `two`** b'),
    'a <strong data-md="**"><code data-md="`">one</code> and <code data-md="`">two</code></strong> b'
  );
  assert.equal(inline('*see `x`*'), '<i data-md="*">see <code data-md="`">x</code></i>');
});
await check('bold next to full-width punctuation and followed by Chinese stays bold', () => {
  assert.equal(inline('**問題：**中文'), '<strong data-md="**">問題：</strong>中文');
  assert.equal(inline('前面**「教訓」**後面'), '前面<strong data-md="**">「教訓」</strong>後面');
  assert.equal(inline('**選 A？**'), '<strong data-md="**">選 A？</strong>');
  assert.equal(inline('（**重點**）'), '（<strong data-md="**">重點</strong>）');
  assert.equal(inline('**`x`：**說明'), '<strong data-md="**"><code data-md="`">x</code>：</strong>說明');
});
await check('** inside a code span is not bold', () => {
  assert.equal(inline('`a **b** c`'), '<code data-md="`">a **b** c</code>');
  assert.equal(inline('**x** `**y**`'), '<strong data-md="**">x</strong> <code data-md="`">**y**</code>');
});
await check('code inside a link label and a link target keeps working', () => {
  assert.equal(
    inline('[see `a`](https://example.com/x)'),
    '<a data-md href="https://example.com/x" rel="noreferrer noopener" target="_blank">see <code data-md="`">a</code></a>'
  );
  assert.equal(inline('plain text'), 'plain text');
});

// --- C. lists ------------------------------------------------------------------------------------------------
const block = (markdown: string) => fragment(agentHtml(markdown));
const shape = (list: Element): unknown =>
  [...list.children].map((li) => {
    const sub = li.querySelector(':scope > ul, :scope > ol');
    const text = li.querySelector(':scope > p')?.textContent;
    return sub ? [text, `${sub.tagName.toLowerCase()}${sub.getAttribute('start') ?? ''}`, shape(sub)] : text;
  });
await check('- and * are bullet lists, 1. is a numbered list', () => {
  assert.equal(block('- a\n- b').querySelector('ul')?.getAttribute('data-md'), '-');
  assert.equal(block('* a\n* b').querySelector('ul')?.getAttribute('data-md'), '*');
  const ol = block('1. a\n2. b').querySelector('ol')!;
  assert.equal(ol.getAttribute('start'), '1');
  assert.deepEqual(shape(ol), ['a', 'b']);
  assert.equal(block('- a\n- b').querySelectorAll('ol').length, 0);
});
await check('2- and 4-space sub-lists under -, under 1., and 1. under -', () => {
  assert.deepEqual(shape(block('- a\n  - a1\n  - a2\n- b').querySelector('ul')!), [['a', 'ul', ['a1', 'a2']], 'b']);
  assert.deepEqual(shape(block('- a\n    - a1\n- b').querySelector('ul')!), [['a', 'ul', ['a1']], 'b']);
  assert.deepEqual(shape(block('1. a\n   - a1\n2. b').querySelector('ol')!), [['a', 'ul', ['a1']], 'b']);
  assert.deepEqual(shape(block('1. a\n    - a1\n2. b').querySelector('ol')!), [['a', 'ul', ['a1']], 'b']);
  assert.deepEqual(shape(block('- a\n  1. x\n  2. y\n- b').querySelector('ul')!), [['a', 'ol1', ['x', 'y']], 'b']);
});
await check('numbering continues after a sub-list (one list, item 3 stays 3)', () => {
  const html = block('1. one\n2. two\n   - sub\n3. three');
  assert.equal(html.querySelectorAll(':scope > ol').length, 1);
  assert.deepEqual(shape(html.querySelector('ol')!), ['one', ['two', 'ul', ['sub']], 'three']);
  const bullets = block('- a\n  - sub\n- b\n- c');
  assert.equal(bullets.querySelectorAll(':scope > ul').length, 1);
});
await check('text around a list and a non-indented line after it are unchanged paragraphs', () => {
  const html = block('intro\n- a\n- b\nafter');
  assert.equal(html.firstChild?.textContent, 'intro');
  assert.equal(html.querySelector('ul')?.children.length, 2);
  assert.equal(html.lastChild?.textContent, 'after');
});

// --- D. tables -----------------------------------------------------------------------------------------------
const tableSource = fixtures.table_bold_size.body
  .split('\n')
  .filter((line: string) => line.startsWith('|'))
  .join('\n');
await check('a Chat table carries its Markdown lines through sanitizing', () => {
  const html = fragment(agentHtml(fixtures.table_bold_size.body));
  assert.equal(html.querySelector('table')?.getAttribute('data-oysterun-md'), tableSource);
  const special = '| a & b | "q" |\n|---|---|\n| <x> | \'s\' |';
  assert.equal(fragment(agentHtml(special)).querySelector('table')?.getAttribute('data-oysterun-md'), special);
});
await check('table copy puts the exact Markdown on the clipboard and shows a check', async () => {
  const view = await mount(agentHtml(fixtures.table_bold_size.body));
  const copy = view.host.querySelector<HTMLButtonElement>('[data-oysterun-markdown-table-copy]')!;
  assert.equal(copy.getAttribute('aria-label'), 'Copy as Markdown');
  assert.equal(copy.textContent, '', 'icon only, no visible text');
  assert.equal(await hoverTooltip(copy), 'Copy as Markdown', 'hover shows the name');
  assert.equal(copy.getAttribute('data-oysterun-markdown-table-copy'), 'ready');
  await act(async () => copy.click());
  assert.deepEqual(clipboard, [tableSource]);
  assert.equal(copy.getAttribute('data-oysterun-markdown-table-copy'), 'copied');
  assert.equal(view.host.querySelector('table')?.hasAttribute('data-oysterun-md'), false, 'source not left on the DOM');
  await view.unmount();
});
await check('table full screen opens the same table with a close icon and closes again', async () => {
  const view = await mount(agentHtml(fixtures.table_bold_size.body));
  const open = view.host.querySelector<HTMLButtonElement>('[data-oysterun-markdown-table-full-screen]')!;
  assert.equal(open.getAttribute('aria-label'), 'Full screen');
  assert.equal(open.textContent, '');
  assert.equal(await hoverTooltip(open), 'Full screen', 'hover shows the name');
  assert.equal(await tapTooltip(open), null, 'a tap opens the view without a tooltip');
  const dialog = document.querySelector('[data-oysterun-markdown-table-full-screen-view]')!;
  assert(dialog, 'full-screen view is open');
  assert.equal(dialog.getAttribute('role'), 'dialog');
  assert.equal(dialog.parentElement, document.body, 'covers the page, outside the message');
  assert.equal(dialog.querySelector('table')?.textContent, view.host.querySelector('table')?.textContent);
  const close = dialog.querySelector<HTMLButtonElement>('[data-oysterun-markdown-table-close]')!;
  assert.equal(close.getAttribute('aria-label'), 'Close');
  assert.equal(close.textContent, '');
  assert.equal(await hoverTooltip(close), 'Close', 'hover shows the name');
  const header = dialog.firstElementChild!;
  assert.equal(header.firstElementChild, close, 'close is the first (top-left) control');
  await act(async () => close.click());
  assert.equal(document.querySelector('[data-oysterun-markdown-table-full-screen-view]'), null);
  await view.unmount();
});
await check('tables without Chat Markdown lines (file preview, older Owner messages) keep the old layout', async () => {
  const view = await mount('<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>b</td></tr></tbody></table>');
  assert.equal(view.host.querySelector('[data-oysterun-markdown-table]'), null);
  assert.equal(view.host.querySelector('button'), null);
  assert.equal(view.host.querySelector('table')?.textContent, 'ab');
  await view.unmount();
});

// --- D2. P842 list-embedded tables ---------------------------------------------------------------------------
const p842TableMarkdown = [
  '| 欄位 | 填入值 |',
  '|---|---|',
  '| `Title` | `Walk test manual bug report draft` |',
  '| `Contact email` | *保持空白* |',
  '| `Include sanitized diagnostic report` | *保持勾選* |',
].join('\n');

const p842ListWithCodeAndTable = [
  '1. **環境**',
  '   - 密碼讀取：',
  '     ```bash',
  '     cat "/tmp/example-password.txt"',
  '     ```',
  '',
  '2. **步驟**',
  '   1. 開啟表單。',
  '   2. 依下表填入欄位：',
  '',
  ...p842TableMarkdown.split('\n').map((line) => `      ${line}`),
  '',
  '      可複製輸入文字：',
  '      ```text',
  '      Walk test manual bug report draft',
  '      ```',
  '   3. 上傳附件並確認。',
].join('\n');

await check('P842: nested table inside list with fenced code blocks renders interactive Chat table inside <li>', async () => {
  clipboard.length = 0;
  const rawHtml = agentHtml(p842ListWithCodeAndTable);
  const parsed = fragment(rawHtml);
  const tableEl = parsed.querySelector('ol > li > ol > li > table');
  assert(tableEl, 'table is rendered directly inside nested <li>');
  assert.equal(tableEl.getAttribute('data-oysterun-md'), p842TableMarkdown);
  assert.equal(parsed.querySelectorAll(':scope > ol').length, 1, 'outer list stays one <ol>');
  assert.equal(parsed.querySelector('ol > li > ol')?.children.length, 3, 'inner list keeps 3 numbered items');
  assert.equal(parsed.textContent?.includes('|---|---|'), false, 'no raw table delimiter text');

  const view = await mount(rawHtml);
  const tableBlock = view.host.querySelector('ol > li > ol > li [data-oysterun-markdown-table]');
  assert(tableBlock, 'MarkdownTable wrapper renders inside nested <li>');
  assert.equal(tableBlock.querySelectorAll('tbody tr').length, 3);
  assert.equal(tableBlock.querySelector('tbody td code')?.textContent, 'Title');
  assert.equal(tableBlock.querySelector('tbody td i')?.textContent, '保持空白');
  const copy = tableBlock.querySelector<HTMLButtonElement>('[data-oysterun-markdown-table-copy]')!;
  await act(async () => copy.click());
  assert.deepEqual(clipboard, [p842TableMarkdown], 'copy-as-Markdown strips list indent cleanly');
  const codeBlocks = view.host.querySelectorAll('pre code');
  assert.equal(codeBlocks.length, 2, 'both bash and text code blocks render as code');
  await view.unmount();
});

await check('P842: non-code numbered list with indented table keeps table inside <li> and does not break numbering', () => {
  const markdown = [
    '1. First',
    '2. Second:',
    '',
    '   | Key | Val |',
    '   |---|---|',
    '   | `a` | **b** |',
    '',
    '3. Third',
  ].join('\n');
  for (const rendered of [agentHtml(markdown), ownerHtml(markdown)]) {
    const html = fragment(rendered);
    assert.equal(html.querySelectorAll(':scope > ol').length, 1);
    const ol = html.querySelector('ol')!;
    assert.equal(ol.children.length, 3);
    assert(ol.children[1].querySelector(':scope > table'), 'table is inside item 2 <li>');
    assert.equal(ol.children[1].querySelector('table')?.getAttribute('data-oysterun-md'), '| Key | Val |\n|---|---|\n| `a` | **b** |');
    assert.equal(ol.children[2].textContent, 'Third');
  }
});

await check('P842: pipe table inside a list fenced code block stays literal code and is not turned into <table>', () => {
  const markdown = '1. Syntax:\n   ```markdown\n   | a | b |\n   |---|---|\n   | 1 | 2 |\n   ```\n2. Next';
  const html = fragment(agentHtml(markdown));
  assert.equal(html.querySelectorAll('table').length, 0);
  assert.equal(html.querySelector('ol > li > pre > code')?.textContent, '| a | b |\n|---|---|\n| 1 | 2 |\n');
  assert.equal(html.querySelectorAll('ol > li').length, 2);
});

// --- E. Owner messages (composer) ----------------------------------------------------------------------------
await check('an Owner Markdown message is stored with the same bold, list and table result', () => {
  const html = fragment(
    ownerHtml('**搬到 `ExampleRepo`**\n- a\n  - a1\n- b\n\n| x | y |\n|---|---|\n| **`k`：**說明 | 2 |')
  );
  assert.equal(html.querySelector('strong')?.innerHTML, '搬到 <code data-md="`">ExampleRepo</code>');
  assert.deepEqual(shape(html.querySelector('ul')!), [['a', 'ul', ['a1']], 'b']);
  assert.equal(html.querySelector('table')?.getAttribute('data-oysterun-md'), '| x | y |\n|---|---|\n| **`k`：**說明 | 2 |');
  assert.equal(html.querySelector('td strong')?.textContent, 'k：');
});

// --- F. styles -----------------------------------------------------------------------------------------------
await check('iPhone text autosizing is off and Chat tables are capped at the desktop message width', () => {
  const indexCss = readFileSync(resolve(webRoot, 'src/index.css'), 'utf8');
  assert.match(indexCss, /html \{[^}]*-webkit-text-size-adjust: 100%;[^}]*text-size-adjust: 100%;/);
  const customCss = readFileSync(resolve(webRoot, 'src/app/styles/CustomHtml.css.ts'), 'utf8');
  assert.match(customCss, /export const MARKDOWN_TABLE_MAX_WIDTH_PX = 832;/);
  assert.match(customCss, /export const MarkdownTableFrame = style\(\{\s*width: 'max-content',\s*maxWidth: `\$\{MARKDOWN_TABLE_MAX_WIDTH_PX\}px`,/);
  assert.match(customCss, /export const MarkdownTableScroll = style\(\{\s*maxWidth: '100%',\s*overflowX: 'auto',/);
  // Same wrapping in the Chat and in the full-screen view (which is outside the message).
  assert.match(customCss, /export const MarkdownTable = style\(\[[\s\S]*?overflowWrap: 'anywhere',\s*wordBreak: 'break-word',/);
});

dom.window.close();
console.log(`# cases ${cases}`);
console.log(`# fail ${failures.length}`);
if (failures.length > 0) process.exit(1);
console.log('PASS P355 markdown rendering');
