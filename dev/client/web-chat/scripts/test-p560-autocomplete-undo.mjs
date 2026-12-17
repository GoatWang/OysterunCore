// P560 (release HP B35): after an @ path autocomplete, one Cmd+Z also removed the text typed before it. As P523 found
// for Refer, an insert that starts no Slate history batch merges into the previous step (the typing). Each
// autocomplete's own selection handler is taken from its source and run on a real Slate editor with real
// slate-history (the composer's withInline/withVoid/withHistory setup); only the menu, the Host and Matrix are stubs.
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as Slate from 'slate';
import { HistoryEditor, withHistory } from 'slate-history';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const src = new URL('../src/', import.meta.url).pathname;
const built = await esbuild.build({
  stdin: {
    contents: `export * from '${src}app/components/editor/utils.ts';
export { BlockType } from '${src}app/components/editor/types.ts';
export * from '${src}oysterun/OysterunComposerInsertion.ts';`,
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'js',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  packages: 'external',
});
const bundlePath = new URL('./.p560-autocomplete-undo.bundle.mjs', import.meta.url);
writeFileSync(bundlePath, built.outputFiles[0].text);
let lib;
try {
  lib = await import(bundlePath.href);
} finally {
  rmSync(bundlePath, { force: true });
}

// The handler (and the top-level helpers it uses) as written in the component source.
function handlerFrom(file, name, helpers = []) {
  const text = readFileSync(new URL(file, new URL('../src/', import.meta.url)), 'utf8');
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = new Map();
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      let init = node.initializer;
      if (ts.isCallExpression(init) && init.expression.getText(ast) === 'useCallback') init = init.arguments[0];
      if (ts.isArrowFunction(init)) found.set(node.name.getText(ast), init.getText(ast));
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  const js = (code) => ts.transpileModule(`(${code})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText.replace(/;\s*$/, '');
  for (const helper of [name, ...helpers]) assert.ok(found.has(helper), `${file} has ${helper}`);
  return (context) =>
    vm.runInNewContext(
      `${helpers.map((helper) => `const ${helper} = ${js(found.get(helper))};`).join('\n')}\n${js(found.get(name))}`,
      context
    );
}

// The composer's editor: Slate + slate-history, with the app's inline/void element types.
function composer() {
  const editor = withHistory(Slate.createEditor());
  const inline = [lib.BlockType.Mention, lib.BlockType.Emoticon, lib.BlockType.Link, lib.BlockType.Command];
  const voids = [lib.BlockType.Mention, lib.BlockType.Emoticon, lib.BlockType.Command];
  const { isInline, isVoid } = editor;
  editor.isInline = (element) => inline.includes(element.type) || isInline(element);
  editor.isVoid = (element) => voids.includes(element.type) || isVoid(element);
  editor.children = [{ type: lib.BlockType.Paragraph, children: [{ text: '' }] }];
  Slate.Transforms.select(editor, Slate.Editor.start(editor, []));
  return editor;
}
// Each key press is its own Slate change (the change flush is a microtask), as when typing.
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
async function type(editor, text) {
  for (const char of text) {
    editor.insertText(char);
    await flush();
  }
}
const text = (editor) => Slate.Editor.string(editor, []);
// The autocomplete query: the trigger and what follows it, up to the caret.
const queryRange = (editor, trigger) => {
  const end = editor.selection.anchor;
  const all = text(editor);
  return { anchor: { path: end.path, offset: all.lastIndexOf(trigger) }, focus: end };
};
const baseContext = (editor, extra) => ({
  ...Slate,
  editor,
  HistoryEditor,
  ReactEditor: { focus() {} },
  requestClose() {},
  requestRefresh() {},
  asOwnUndoStep: lib.asOwnUndoStep,
  isAutocompleteRangeCurrent: lib.isAutocompleteRangeCurrent,
  replaceWithElement: lib.replaceWithElement,
  moveCursor: lib.moveCursor,
  createMentionElement: lib.createMentionElement,
  createEmoticonElement: lib.createEmoticonElement,
  createCommandElement: lib.createCommandElement,
  insertOysterunComposerText: lib.insertOysterunComposerText,
  formatOysterunComposerInsertion: lib.formatOysterunComposerInsertion,
  ...extra,
});

async function pickThenUndo({ trigger, typed, pick }) {
  const editor = composer();
  await type(editor, `hello ${typed}`);
  const before = text(editor);
  await pick(editor, { range: queryRange(editor, trigger), text: typed.slice(1) });
  await flush();
  const picked = text(editor);
  HistoryEditor.undo(editor);
  await flush();
  return { before, picked, undone: text(editor) };
}

const cases = [
  {
    name: '@ path (RouteCPathAutocomplete, a file)',
    trigger: '@',
    typed: '@src',
    pick: (editor, query) =>
      handlerFrom('app/features/room/RouteCPathAutocomplete.tsx', 'handlePathSelection', [
        'escapeQuotedPath',
        'formatInsertedPath',
        'ensureDirectorySuffix',
        'formatOpenDirectoryToken',
      ])(baseContext(editor, { query }))({ path: '/repo/src/index.ts', action: 'insert-file' }),
  },
  {
    name: '@ path (RouteCPathAutocomplete, open a folder)',
    trigger: '@',
    typed: '@src',
    pick: (editor, query) =>
      handlerFrom('app/features/room/RouteCPathAutocomplete.tsx', 'handlePathSelection', [
        'escapeQuotedPath',
        'formatInsertedPath',
        'ensureDirectorySuffix',
        'formatOpenDirectoryToken',
      ])(baseContext(editor, { query }))({ path: '/repo/src', action: 'open-directory' }),
  },
  {
    name: '@ user mention (UserMentionAutocomplete)',
    trigger: '@',
    typed: '@al',
    pick: (editor, query) =>
      handlerFrom('app/components/editor/autocomplete/UserMentionAutocomplete.tsx', 'handleAutocomplete')(
        baseContext(editor, { query, mx: { getUserId: () => '@owner:h' }, roomAliasOrId: '!r:h' })
      )('@alice:h', 'alice'),
  },
  {
    name: '# room mention (RoomMentionAutocomplete)',
    trigger: '#',
    typed: '#ge',
    pick: (editor, query) =>
      handlerFrom('app/components/editor/autocomplete/RoomMentionAutocomplete.tsx', 'handleAutocomplete')(
        baseContext(editor, { query, mx: { getRoom: () => null }, roomId: '!r:h', getViaServers: () => [] })
      )('#general:h', 'general'),
  },
  {
    name: ': emoji (EmoticonAutocomplete)',
    trigger: ':',
    typed: ':smi',
    pick: (editor, query) =>
      handlerFrom('app/components/editor/autocomplete/EmoticonAutocomplete.tsx', 'handleAutocomplete')(
        baseContext(editor, { query })
      )('😄', 'smile'),
  },
  {
    name: '/ command (CommandAutocomplete)',
    trigger: '/',
    typed: '/he',
    pick: (editor, query) =>
      handlerFrom('app/features/room/CommandAutocomplete.tsx', 'handleAutocomplete')(
        baseContext(editor, { query, routeCActiveTokenMode: false, routeCLocalActionInFlightRef: { current: false } })
      )('help'),
  },
  {
    name: '/ Oysterun command text (CommandAutocomplete, Route C insert)',
    trigger: '/',
    typed: '/sk',
    pick: (editor, query) =>
      handlerFrom('app/features/room/CommandAutocomplete.tsx', 'handleAutocomplete')(
        baseContext(editor, { query, routeCActiveTokenMode: true, routeCLocalActionInFlightRef: { current: false } })
      )({ name: 'skill', insertText: '@/skills/modules/x/SKILL.md', source: 'oysterun_skill' }),
  },
];

for (const entry of cases) {
  test(`${entry.name}: one Undo removes only the pick; "hello " typed before stays`, async () => {
    const { before, picked, undone } = await pickThenUndo(entry);
    assert.notEqual(picked, before, 'the pick changed the text');
    assert.equal(undone, before, `after one Undo: ${JSON.stringify(undone)}`);
  });
}
