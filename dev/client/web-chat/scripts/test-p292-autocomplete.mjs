import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';
import * as Slate from 'slate';
import { withHistory, HistoryEditor } from 'slate-history';
import * as parser from '../../session-data/composer-autocomplete-controller.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const handlers = new Map();
let composing = false,
  focused = 0;
const attrs = new Map();
const editable = {
  setAttribute: (k, v) => attrs.set(k, v),
  removeAttribute: (k) => attrs.delete(k),
  contains: (x) => x === editable,
};
class DOMNode {}
class DOMElement extends DOMNode {}
const document = {
  addEventListener: (k, f) => handlers.set(k, f),
  removeEventListener: (k, f) => {
    if (handlers.get(k) === f) handlers.delete(k);
  },
  getElementById: () => null,
};
const window = {
  addEventListener: (k, f) => handlers.set(k, f),
  removeEventListener: (k, f) => {
    if (handlers.get(k) === f) handlers.delete(k);
  },
};
const ReactEditor = {
  toDOMNode: () => editable,
  isComposing: () => composing,
  focus: () => focused++,
};
function compile(relative, deps) {
  const source = fs.readFileSync(
    relative.endsWith('/SessionReferenceAutocomplete.tsx') && process.env.P292_ORIGINAL_POPUP
      ? process.env.P292_ORIGINAL_POPUP
      : path.join(root, 'src', relative),
    'utf8'
  );
  const output = ts.transpileModule(source, {
    fileName: relative,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(output, {
    module,
    exports: module.exports,
    document,
    window,
    Node: DOMNode,
    Element: DOMElement,
    console,
    require(id) {
      if (id === 'react') return React;
      if (id === 'slate') return Slate;
      if (id === 'slate-history') return { HistoryEditor };
      if (id === 'slate-react') return { ReactEditor };
      if (deps[id]) return deps[id];
      throw Error('unexpected ' + id + ' in ' + relative);
    },
  });
  return module.exports;
}
const queryModule = compile('app/components/editor/autocomplete/autocompleteQuery.ts', {
  '../../../../../../session-data/composer-autocomplete-controller.mjs': parser,
});
const ownerModule = compile('app/features/room/sessionReferenceController.ts', {
  '../../components/editor/autocomplete/autocompleteQuery': queryModule,
  '../../components/editor/types': { BlockType: { Paragraph: 'paragraph' } },
  '../../../oysterun/OysterunMessageReference': compile('oysterun/OysterunMessageReference.ts', {
    './OysterunComposerInsertion': compile('oysterun/OysterunComposerInsertion.ts', {}),
  }),
});
const { Editor, Transforms, Range } = Slate;
function fixture(text = '', offset = text.length) {
  const editor = withHistory(Slate.createEditor());
  editor.children = [{ type: 'paragraph', children: [{ text }] }];
  Transforms.select(editor, { path: [0, 0], offset });
  editor.history = { undos: [], redos: [] };
  const owner = ownerModule.getSessionReferenceController(editor);
  return { editor, owner };
}
const text = (editor) => Editor.string(editor, []);
const edit = (editor, fn) => HistoryEditor.withNewBatch(editor, fn);
let cases = 0;
function pass(label) {
  cases++;
  console.log('PASS ' + label);
}
const rows = ['Alpha', 'Alpha Team', 'Alpha Team Notes', '🚀👨‍👩‍👧‍👦 Café: One', 'ＡＬＰＨＡ'].map(
  (session_name, i) => ({ kind: 'running', running: true, session_name, session_id: 's' + i })
);
let view = { core_status: 'ready', session_rows: rows },
  listeners = new Set();
const box = (p) => React.createElement('div', p, p.children);
const skillRoot = '.claude/skills/Oysterun';
const host = {
  getOysterunBootstrappedProductSkillRoot: () => skillRoot,
  getOysterunSessionDataSnapshot: () => view,
  subscribeOysterunSessionData: (f) => {
    listeners.add(f);
    return () => listeners.delete(f);
  },
  refreshOysterunSessionMetadata: async () => view,
};
const component = compile('app/features/room/SessionReferenceAutocomplete.tsx', {
  '../../../../../session-data/composer-autocomplete-controller.mjs': parser,
  '../../../oysterun/OysterunHostClient': host,
  '../../components/editor': {
    AutocompleteMenu: box,
    isAutocompleteRangeCurrent: (editor, range, prefix) =>
      Editor.string(editor, range).startsWith(prefix),
  },
  '../../components/editor/autocomplete/autocompleteQuery': queryModule,
  './sessionReferenceController': ownerModule,
  folds: {
    Box: box,
    MenuItem: (p) => React.createElement('button', p, p.children),
    Text: box,
    color: { SurfaceVariant: { ContainerActive: 'x' }, Primary: { Main: 'x' } },
    config: { borderWidth: { B400: '1px' }, space: { S200: '4px' } },
  },
}).SessionReferenceAutocomplete;
async function mount(f) {
  let tree,
    closed = 0;
  const query = f.owner.query();
  assert.ok(query);
  const close = () => {
    f.owner.dismiss(query);
    closed++;
  };
  await act(async () => {
    tree = TestRenderer.create(
      React.createElement(component, { editor: f.editor, query, requestClose: close })
    );
  });
  return {
    tree,
    query,
    get closed() {
      return closed;
    },
    close() {
      act(() => tree.unmount());
    },
    async metadata(next) {
      view = next;
      await act(async () => {
        for (const l of listeners) l(view);
      });
    },
  };
}
// D preserves literal query spaces and successful-snapshot provenance.
for (const status of ['idle', 'loading', 'error', 'failed', 'unknown'])
  assert.equal(
    parser.shouldStopSessionReferenceQuery({
      status,
      query: 'Unknown ',
      candidateCount: 0,
      composing: false,
    }),
    false
  );
assert.equal(
  parser.shouldStopSessionReferenceQuery({
    status: 'ready',
    query: 'Unknown ',
    candidateCount: 0,
    composing: true,
  }),
  false
);
assert.equal(parser.filterLiveSessionCandidates(rows, 'Alpha ').length, 2);
assert.equal(parser.filterLiveSessionCandidates(rows, 'Alpha Team ').length, 1);
assert.equal(parser.filterLiveSessionCandidates(rows, 'ＡＬＰＨＡ').length, 4);
pass('literal multiword/NFKC substring and unavailable/composition not zero');
for (const end of [' ', '\t', '\u00a0']) {
  view = { core_status: 'ready', session_rows: rows };
  const f = fixture('@@Unknown' + end);
  const m = await mount(f);
  assert.equal(m.closed, 1);
  assert.equal(f.owner.query(), undefined);
  edit(f.editor, () => Transforms.insertText(f.editor, 'please review'));
  assert.equal(f.owner.query(), undefined);
  Transforms.select(f.editor, { path: [0, 0], offset: 5 });
  assert.equal(f.owner.query(), undefined);
  Transforms.select(f.editor, { path: [0, 0], offset: 10 });
  edit(f.editor, () => Transforms.delete(f.editor, { reverse: true }));
  assert.ok(f.owner.query());
  m.close();
}
pass('real popup no-match space/tab/NBSP stop, prose/caret suppress, deliberate deletion reopens');
view = { core_status: 'loading', session_rows: [] };
{
  const f = fixture('@@Unknown ');
  const m = await mount(f);
  assert.equal(m.closed, 0);
  await m.metadata({ core_status: 'error', session_rows: [] });
  assert.equal(m.closed, 0);
  await m.metadata({ core_status: 'ready', session_rows: rows });
  assert.equal(m.closed, 1);
  await m.metadata({
    core_status: 'ready',
    session_rows: [
      ...rows,
      { kind: 'running', running: true, session_id: 'later', session_name: 'Unknown Match' },
    ],
  });
  assert.equal(f.owner.query(), undefined);
  m.close();
}
pass('async actual subscription readiness/error vs zero and later metadata cannot reopen');
for (const value of ['@@Unknown', '@@Alpha ', '@@Alpha Team ']) {
  view = { core_status: 'ready', session_rows: rows };
  const f = fixture(value);
  const m = await mount(f);
  assert.equal(m.closed, 0);
  m.close();
}
pass('zero without whitespace and longer matching name remain open');
for (const key of ['Enter', 'Tab']) {
  view = { core_status: 'ready', session_rows: rows };
  const f = fixture('@@Alpha');
  const m = await mount(f);
  let prevented = 0;
  await act(async () =>
    handlers.get('keydown')({
      key,
      isComposing: false,
      preventDefault: () => prevented++,
      stopPropagation() {},
    })
  );
  assert.equal(prevented, 1);
  assert.equal(Slate.Node.string(f.editor.children[2]), '@@Alpha');
  assert.equal(f.editor.selection.anchor.offset, '@@Alpha'.length);
  assert.equal(f.editor.selection.focus.offset, '@@Alpha'.length);
  assert.equal(f.owner.query(), undefined);
  edit(f.editor, () => Transforms.insertText(f.editor, '中文prose'));
  assert.equal(f.owner.query(), undefined);
  assert.equal(Slate.Node.string(f.editor.children[2]), '@@Alpha中文prose');
  m.close();
}
pass('production Enter/Tab select full name without sending; Chinese/English end continuation');
{
  view = { core_status: 'ready', session_rows: rows };
  const f = fixture('prefix 🚀👨‍👩‍👧‍👦 é @@Team suffix', 29);
  Transforms.select(f.editor, { path: [0, 0], offset: text(f.editor).indexOf(' suffix') });
  const m = await mount(f);
  const option = m.tree.root
    .findAllByProps({ 'data-testid': 'oysterun-session-reference-option' })
    .find((n) => n.props['data-oysterun-session-reference-session-id'] === 's1');
  await act(async () => option.props.onMouseDown({ preventDefault() {} }));
  assert.equal(Slate.Node.string(f.editor.children[2]), 'prefix 🚀👨‍👩‍👧‍👦 é @@Alpha Team suffix');
  assert.equal(f.owner.query(), undefined);
  m.close();
}
pass('actual pointer handler UTF16 Slate replacement after ZWJ/combining preserves suffix');
{
  const f = fixture('before ');
  f.owner.insert(parser.getSessionReferenceInsertion('🚀👨‍👩‍👧‍👦 Café: One'), undefined);
  assert.equal(text(f.editor), 'before @@🚀👨‍👩‍👧‍👦 Café: One');
  edit(f.editor, () => Transforms.insertText(f.editor, '中文'));
  assert.equal(f.owner.query(), undefined);
  f.owner.insert('@@Alpha Team');
  assert.equal(f.owner.query(), undefined);
  Transforms.select(f.editor, { path: [0, 0], offset: 0 });
  edit(f.editor, () => Transforms.insertText(f.editor, 'new '));
  Transforms.select(f.editor, { path: [0, 0], offset: text(f.editor).length });
  assert.equal(f.owner.query(), undefined);
  edit(f.editor, () => Transforms.insertText(f.editor, ' @@Al'));
  assert.equal(f.owner.query().text, 'Al');
}
pass(
  'shared Sidebar full punctuation/Unicode name commitment, two independent references and prefix transform'
);
{
  const f = fixture('@@Al');
  f.owner.query();
  edit(f.editor, () =>
    f.owner.insert('@@Alpha Team', queryModule.getRouteCComposerAutocompleteQuery(f.editor).range)
  );
  assert.equal(f.owner.query(), undefined);
  f.editor.undo();
  assert.equal(text(f.editor), '@@Al');
  assert.equal(f.owner.query().text, 'Al');
  f.editor.redo();
  assert.equal(text(f.editor), '@@Alpha Team');
  assert.equal(f.owner.query(), undefined);
  Transforms.select(f.editor, { path: [0, 0], offset: 5 });
  edit(f.editor, () => Transforms.insertText(f.editor, 'x'));
  assert.ok(f.owner.query());
  f.editor.undo();
  assert.equal(f.owner.query(), undefined);
}
pass('real Slate History selected/query Undo/Redo and inside edit invalidation/restoration');
{
  const f = fixture('@@Unknown');
  const q = f.owner.query();
  f.owner.dismiss(q);
  Transforms.select(f.editor, { path: [0, 0], offset: 4 });
  assert.equal(f.owner.query(), undefined);
  Transforms.select(f.editor, { path: [0, 0], offset: 0 });
  edit(f.editor, () => Transforms.insertText(f.editor, '🚀 '));
  Transforms.select(f.editor, { path: [0, 0], offset: text(f.editor).length });
  assert.equal(f.owner.query(), undefined);
  edit(f.editor, () => Transforms.insertText(f.editor, ' @@New'));
  assert.equal(f.owner.query().text, 'New');
}
pass('dismiss independent transformed ranges and new trigger');
{
  const f = fixture('@@Alpha tail');
  Transforms.select(f.editor, { path: [0, 0], offset: 7 });
  assert.ok(f.owner.query());
  Transforms.select(f.editor, { path: [0, 0], offset: 0 });
  assert.equal(f.owner.query(), undefined);
  Transforms.select(f.editor, { path: [0, 0], offset: 6 });
  assert.equal(f.owner.query(), undefined);
  edit(f.editor, () => Transforms.insertText(f.editor, 'x'));
  assert.ok(f.owner.query());
}
pass('selection-only leave-query suppresses; deliberate inside edit restarts');
{
  view = { core_status: 'ready', session_rows: rows };
  const f = fixture('@@Alpha');
  const m = await mount(f);
  edit(f.editor, () => Transforms.insertText(f.editor, ' ordinary'));
  const before = text(f.editor);
  await act(async () =>
    handlers.get('keydown')({
      key: 'Enter',
      isComposing: false,
      preventDefault() {},
      stopPropagation() {},
    })
  );
  assert.equal(text(f.editor), before);
  m.close();
}
pass('stale query cannot replace ordinary prose');
{
  view = { core_status: 'ready', session_rows: rows };
  const f = fixture('@@Alpha');
  const m = await mount(f);
  view = { core_status: 'ready', session_rows: [] };
  const before = text(f.editor);
  await act(async () =>
    handlers.get('keydown')({
      key: 'Tab',
      isComposing: false,
      preventDefault() {},
      stopPropagation() {},
    })
  );
  assert.equal(text(f.editor), before);
  m.close();
}
pass('stale candidate revalidates current successful live list before insertion');
{
  view = { core_status: 'ready', session_rows: rows };
  const f = fixture('@@Unknown');
  const m = await mount(f);
  let consumed = 0;
  await act(async () =>
    handlers.get('keydown')({
      key: 'Enter',
      isComposing: false,
      preventDefault() {
        consumed++;
      },
      stopPropagation() {},
    })
  );
  assert.equal(consumed, 1);
  composing = true;
  await act(async () =>
    handlers.get('keydown')({
      key: 'Tab',
      isComposing: true,
      preventDefault() {
        consumed++;
      },
      stopPropagation() {},
    })
  );
  assert.equal(consumed, 1);
  composing = false;
  m.close();
  assert.equal(attrs.size, 0);
}
pass('no-candidate Enter consumed; IME key pass; ARIA cleanup on closure');
{
  view = { core_status: 'ready', session_rows: rows };
  const f = fixture('@@Alpha');
  const m = await mount(f);
  const before = focused;
  await act(async () => handlers.get('pointerdown')({ target: new DOMNode() }));
  assert.equal(m.closed, 1);
  assert.equal(f.owner.query(), undefined);
  assert.equal(focused, before);
  edit(f.editor, () => Transforms.insertText(f.editor, ' prose'));
  assert.equal(f.owner.query(), undefined);
  m.close();
}
pass('actual outside-pointer dismissal does not refocus destination; prose stays suppressed');
{
  const f = fixture('@@Alpha');
  const m = await mount(f);
  await act(async () =>
    handlers.get('keydown')({
      key: 'Escape',
      isComposing: false,
      preventDefault() {},
      stopPropagation() {},
    })
  );
  assert.equal(m.closed, 1);
  edit(f.editor, () => Transforms.insertText(f.editor, '中文'));
  assert.equal(f.owner.query(), undefined);
  m.close();
}
pass('production Escape exact-trigger boundary persists through prose');
{
  const f = fixture('@@Al');
  f.owner.insert('@@Alpha Team', f.owner.query().range);
  Transforms.select(f.editor, { path: [0, 0], offset: 0 });
  edit(f.editor, () => Transforms.insertText(f.editor, 'before '));
  f.owner.insert('@@Unknown ', undefined);
  const q = f.owner.query();
  if (q) f.owner.dismiss(q);
  Transforms.select(f.editor, { path: [0, 0], offset: 4 });
  edit(f.editor, () => Transforms.delete(f.editor, { distance: 2, unit: 'offset' }));
  Transforms.select(f.editor, { path: [0, 0], offset: text(f.editor).indexOf('Team') + 4 });
  assert.equal(f.owner.query(), undefined);
}
pass('independent transformed commitment survives insert/remove before another trigger');
{
  const f = fixture('🚀 é @@Al');
  Transforms.splitNodes(f.editor, {
    at: { path: [0, 0], offset: 3 },
    match: (n) => Slate.Text.isText(n),
  });
  Transforms.select(f.editor, Editor.end(f.editor, []));
  const q = f.owner.query();
  assert.equal(q.text, 'Al');
  assert.equal(Editor.string(f.editor, q.range), '@@Al');
  f.owner.insert('@@🚀👩‍💻', q.range);
  assert.equal(text(f.editor), '🚀 é @@🚀👩‍💻');
  assert.equal(f.owner.query(), undefined);
}
pass('real Slate split leaves Unicode offset/range and full inserted name');
for (const value of ['@@Alpha Team prose', 'literal `@@Unknown`', '@@Unknown\nnormal prose']) {
  const f = fixture(value);
  const q = f.owner.query();
  assert.equal(text(f.editor), value);
  if (value.endsWith('prose') && !value.includes('\n')) assert.ok(q);
  if (value.includes('\n')) assert.equal(q, undefined);
}
pass('manual/paste/restored plain text rule, literal policy and newline unchanged');
{
  const f = fixture('');
  f.owner.insert('@@Alpha @@Nested Name');
  assert.equal(f.owner.query(), undefined);
  edit(f.editor, () => Transforms.insertText(f.editor, ' ordinary prose'));
  assert.equal(f.owner.query(), undefined);
  Transforms.select(f.editor, { path: [0, 0], offset: 0 });
  assert.equal(f.owner.query(), undefined);
  Transforms.select(f.editor, { path: [0, 0], offset: text(f.editor).length - 2 });
  edit(f.editor, () => Transforms.insertText(f.editor, 'x'));
  assert.equal(f.owner.query(), undefined);
  Transforms.select(f.editor, Editor.end(f.editor, []));
  edit(f.editor, () => Transforms.insertText(f.editor, '@@New'));
  assert.equal(f.owner.query().text, 'New');
}
pass(
  'complete inserted-name span includes nested punctuation; edits after it do not invalidate; end new trigger independent'
);
{
  const f = fixture('draft suffix', 6);
  f.owner.insert('@@Alpha Team', undefined, skillRoot);
  f.owner.insert('@@Beta', undefined, skillRoot);
  assert.equal(f.editor.children.length, 3);
  assert.equal(Slate.Node.string(f.editor.children[0]), '@' + skillRoot + '/modules/oysterun-session-chat/SKILL.md');
  assert.match(Slate.Node.string(f.editor.children[1]), /--session-ref <name>/);
  assert.equal(Slate.Node.string(f.editor.children[2]), 'draft @@Alpha Team@@Betasuffix');
  assert.deepEqual(f.editor.selection.anchor, { path: [2, 0], offset: 'draft @@Alpha Team@@Beta'.length });
  f.editor.undo();
  f.editor.undo();
  assert.equal(text(f.editor), 'draft suffix');
  assert.equal(f.editor.children.length, 1);
}
{
  const f = fixture('');
  const skill = '@.codex/skills/Oysterun/modules/oysterun-session-chat/SKILL.md';
  f.editor.children = [skill, 'original draft'].map(text => ({ type: 'paragraph', children: [{ text }] }));
  Transforms.select(f.editor, { path: [1, 0], offset: 0 });
  f.owner.insert('@@Beta', undefined, '.codex/skills/Oysterun');
  assert.equal(f.editor.children.length, 3);
  assert.equal(Slate.Node.string(f.editor.children[0]), skill);
  assert.match(Slate.Node.string(f.editor.children[1]), /--session-ref/);
  assert.equal(Slate.Node.string(f.editor.children[2]), '@@Betaoriginal draft');
}
pass('Repeated references share a provider header, preserve the suffix and undo atomically');
{
  // P523: the Sidebar Reference is its own undo step; one Undo keeps the typed draft.
  const f = fixture('');
  edit(f.editor, () => Transforms.insertText(f.editor, 'typed draft '));
  f.owner.insert('@@Alpha Team', undefined, skillRoot);
  f.editor.undo();
  assert.equal(text(f.editor), 'typed draft ');
  f.editor.undo();
  assert.equal(text(f.editor), '');
}
pass('P523 one Undo after a Sidebar Reference keeps the typed draft');
console.log(`P292 ${cases} real controller/Slate/history/production popup checks PASS`);
