import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import { createEditor, Editor, Node, Transforms } from 'slate';
const root = new URL('../', import.meta.url);
const require = createRequire(import.meta.url);
const load = (name) => {
  const source = readFileSync(new URL(name, root), 'utf8');
  const module = { exports: {} };
  vm.runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    { module, exports: module.exports, require }
  );
  return module.exports;
};
const { captureVoiceInputSelection } = load('src/oysterun/OysterunVoiceInputSelection.ts');
const p = (offset, block = 0) => ({ path: [block, 0], offset });
const range = (a, b = a) => ({ anchor: p(a), focus: p(b) });
const make = (...texts) => {
  const editor = createEditor();
  editor.children = texts.map((text) => ({ type: 'paragraph', children: [{ text }] }));
  return editor;
};
let count = 0;
const check = (name, fn) => {
  fn();
  count++;
  console.log(`PASS ${name}`);
};
for (const [name, text, selection, transcript, expected, caret] of [
  ['start', 'world', range(0), 'hello', 'hello world', 5],
  ['middle', 'hello world', range(5), 'dear', 'hello dear world', 10],
  ['end', 'hello', range(5), 'world', 'hello world', 11],
  ['empty', '', range(0), ' hello ', 'hello', 5],
  ['range', 'hello old world', range(6, 9), 'new', 'hello new world', 9],
  ['reverse range', 'hello old world', range(9, 6), 'new', 'hello new world', 9],
  ['Chinese', '你好世界', range(2), '朋友', '你好朋友世界', 4],
  ['Japanese', 'こんにちは世界', range(5), '友達', 'こんにちは友達世界', 7],
  ['Korean', '안녕세계', range(2), '친구', '안녕친구세계', 4],
  ['emoji', '👨‍👩‍👧‍👦!', range(11), '🙂', '👨‍👩‍👧‍👦🙂!', 13],
  ['punctuation', 'hello, world', range(5), '!', 'hello!, world', 6],
  ['multiline markdown', '**hello** world', range(9), 'one\ntwo', '**hello** one\ntwo world', 17],
])
  check(name, () => {
    const e = make(text);
    const originalApply = e.apply;
    const owner = captureVoiceInputSelection(e, selection);
    const result = owner.insert(transcript);
    assert.equal(Node.string(e), expected);
    assert.equal(result.selection.anchor.offset, caret);
    assert.equal(result.recovered, false);
    assert.equal(Editor.rangeRefs(e).size, 0);
    assert.equal(e.apply, originalApply);
  });
check('operation tracking survives edit and different Stop selection', () => {
  const e = make('hello world');
  const owner = captureVoiceInputSelection(e, range(5));
  Transforms.insertText(e, 'Hey ', { at: p(0) });
  Transforms.select(e, p(15));
  owner.insert('dear');
  assert.equal(Node.string(e), 'Hey hello dear world');
});
check('node move tracks logical block', () => {
  const e = make('first', 'hello world');
  const owner = captureVoiceInputSelection(e, { anchor: p(5, 1), focus: p(5, 1) });
  Transforms.moveNodes(e, { at: [1], to: [0] });
  owner.insert('dear');
  assert.equal(Node.string(e.children[0]), 'hello dear world');
});
check('removed target uses nearest text with explicit recovery', () => {
  const e = make('first', 'removed', 'last');
  const owner = captureVoiceInputSelection(e, { anchor: p(3, 1), focus: p(3, 1) });
  Transforms.removeNodes(e, { at: [1] });
  const result = owner.insert('new');
  assert.equal(result.recovered, true);
  assert.equal(Node.string(e.children[0]), 'first');
  assert.equal(Node.string(e.children[1]), 'las new t');
});
check('invalidated target address continues tracking later structural edits', () => {
  const e = make('first', 'removed', 'last');
  const owner = captureVoiceInputSelection(e, { anchor: p(3, 1), focus: p(3, 1) });
  Transforms.removeNodes(e, { at: [1] });
  Transforms.insertNodes(e, { type: 'paragraph', children: [{ text: 'prefix' }] }, { at: [0] });
  const result = owner.insert('new');
  assert.equal(result.recovered, true);
  assert.equal(Node.string(e.children[0]), 'prefix');
  assert.equal(Node.string(e.children[1]), 'first');
  assert.equal(Node.string(e.children[2]), 'las new t');
});
check('paragraph replacement and existing boundaries', () => {
  const e = make('one', 'two', 'three');
  const owner = captureVoiceInputSelection(e, { anchor: p(1, 0), focus: p(2, 1) });
  owner.insert('new\ntext');
  assert.equal(Node.string(e.children[0]), 'o new\ntext o');
  assert.equal(Node.string(e.children[1]), 'three');
});
check('cancel no mutations, idempotent disposal, no tracking leak', () => {
  const e = make('draft');
  const owner = captureVoiceInputSelection(e, range(2));
  owner.dispose();
  owner.dispose();
  assert.throws(() => owner.insert('late'));
  assert.equal(Node.string(e), 'draft');
  assert.equal(Editor.rangeRefs(e).size, 0);
});
check('two segments independently capture current position', () => {
  const e = make('hello world');
  captureVoiceInputSelection(e, range(5)).insert('dear');
  captureVoiceInputSelection(e, range(0)).insert('Well');
  assert.equal(Node.string(e), 'Well hello dear world');
});
check('empty result preserves reference until caller disposes', () => {
  const e = make('draft');
  const owner = captureVoiceInputSelection(e, range(2));
  assert.throws(() => owner.insert('  '));
  assert.equal(Node.string(e), 'draft');
  owner.dispose();
  assert.equal(Editor.rangeRefs(e).size, 0);
});
console.log(`P224 Slate selection ${count}/${count} PASS`);
