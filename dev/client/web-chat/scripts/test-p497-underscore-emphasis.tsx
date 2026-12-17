import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// P497: an underscore inside a word stays literal (CommonMark left-/right-flanking rules for `_`); `_word_` and
// `__word__` at word boundaries still emphasize; `*` rules are unchanged. Checked on the Owner's composer path
// (toMatrixCustomHTML, what the Chat shows for the Owner's own message) and the Agent-reply path (RenderBody).

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://p497.test/app' });
const globals = globalThis as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
globals.HTMLElement = dom.window.HTMLElement;
globals.Node = dom.window.Node;

const { parseBlockMD, parseInlineMD } = await import('../src/app/plugins/markdown');
const { sanitizeCustomHtml, sanitizeText } = await import('../src/app/utils/sanitize');
const { toMatrixCustomHTML } = await import('../src/app/components/editor/output');
const { BlockType } = await import('../src/app/components/editor/types');

const ownerHtml = (text: string) =>
  toMatrixCustomHTML(
    text.split('\n').map((line) => ({ type: BlockType.Paragraph, children: [{ text: line }] })) as never,
    { allowTextFormatting: true, allowBlockMarkdown: true, allowInlineMarkdown: true }
  );
const agentHtml = (body: string) => sanitizeCustomHtml(parseBlockMD(sanitizeText(body), parseInlineMD));
const view = (html: string) => {
  const holder = document.createElement('div');
  holder.innerHTML = html;
  return {
    text: holder.textContent ?? '',
    tags: (tag: string) => [...holder.querySelectorAll(tag)].map((node) => node.textContent),
  };
};

let cases = 0;
const failures: string[] = [];
const check = (name: string, fn: () => void) => {
  cases += 1;
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL ${name}: ${(error as Error).message.split('\n')[0]}`);
  }
};

for (const [path, html] of [['owner message', ownerHtml], ['agent reply', agentHtml]] as const) {
  const literal = (input: string, expected = input) => {
    const shown = view(html(input));
    assert.equal(shown.text, expected, html(input));
    assert.deepEqual([shown.tags('i'), shown.tags('u'), shown.tags('em')], [[], [], []], html(input));
  };

  // 1. Intraword underscores stay literal.
  check(`${path}: SIGNED_IN_AGAIN and snake_case_name stay literal`, () => {
    literal('SIGNED_IN_AGAIN 與 snake_case_name');
    literal('SIGNED_IN_AGAIN');
    literal('a_b c_d');
    literal('file_name.mjs and my_var_2');
    literal('foo__bar__baz');
    literal('WALK_KAPPA_DONE and WALK_LAMBDA_DONE');
  });

  // 2. Boundary emphasis still works.
  check(`${path}: _word_ is italic, __word__ is underline at word boundaries`, () => {
    assert.deepEqual(view(html('這是 _斜體_ 文字')).tags('i'), ['斜體']);
    assert.deepEqual(view(html('_italic_ start')).tags('i'), ['italic']);
    assert.deepEqual(view(html('end _italic_')).tags('i'), ['italic']);
    assert.deepEqual(view(html('two _words here_ ok')).tags('i'), ['words here']);
    assert.deepEqual(view(html('__底線__ and __under__')).tags('u'), ['底線', 'under']);
    assert.equal(view(html('__底線__')).text, '底線');
  });

  // 3. `*` rules unchanged, including inside a word.
  check(`${path}: *x*, **x** and a*b*c unchanged`, () => {
    assert.deepEqual(view(html('*星號斜體*')).tags('i'), ['星號斜體']);
    assert.deepEqual(view(html('a*b*c')).tags('i'), ['b']);
    assert.deepEqual(view(html('**粗體** and **bold**')).tags('strong'), ['粗體', 'bold']);
  });

  // 4. Code spans, links and punctuation.
  check(`${path}: code spans, links and punctuation`, () => {
    const code = view(html('run `snake_case` then _done_'));
    assert.deepEqual(code.tags('code'), ['snake_case']);
    assert.deepEqual(code.tags('i'), ['done']);
    assert.deepEqual(view(html('`code`_x_')).tags('i'), ['x'], 'after a code span the `_` is preceded by punctuation');
    assert.deepEqual(view(html('(_x_)')).tags('i'), ['x']);
    assert.deepEqual(view(html('"_quoted_".')).tags('i'), ['quoted']);
    assert.deepEqual(view(html('_x_, _y_!')).tags('i'), ['x', 'y']);
    literal('see https://example.com/a_b_c/file_name for it');
    literal('see https://example.com/_x_ for it');
    const link = view(html('[my_link_text](https://example.com/a_b) and _x_'));
    assert.equal(link.text, 'my_link_text and x');
    assert.deepEqual(link.tags('i'), ['x']);
    literal('\\_not italic\\_', '_not italic_');
    literal('_ spaced _');
  });

  // 5. Chinese text next to underscores.
  check(`${path}: Chinese text next to underscores`, () => {
    literal('中文_底線_中文', '中文_底線_中文');
    literal('變數名稱是user_id與file_name');
    assert.deepEqual(view(html('請看 _重點_。')).tags('i'), ['重點']);
    assert.deepEqual(view(html('（_括號_）')).tags('i'), ['括號']);
  });
}

console.log(`${cases - failures.length}/${cases} P497 underscore emphasis checks passed`);
if (failures.length) {
  console.log(`FAILED: ${failures.join('; ')}`);
  process.exitCode = 1;
}
