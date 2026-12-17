import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { createEditor, Editor, Node, Transforms } from 'slate';

// Execute the production effect/callback bodies with real Slate. Only the
// native bridge, platform/lifecycle and unrelated composer services are mocks.
const source = readFileSync(
  process.env.P095_ROOM_INPUT_SOURCE ||
    new URL('../src/app/features/room/RoomInput.tsx', import.meta.url),
  'utf8'
);
const ast = ts.createSourceFile(
  'RoomInput.tsx',
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
const callbacks = new Map();
// P344 module-level helpers (functions and their constants), executed as written.
const moduleDeclarations = [];
const P344_MODULE_NAMES = new Set([
  'OYSTERUN_NATIVE_TEXT_SHADOW_VERSION',
  'OYSTERUN_NATIVE_TEXT_CLEANUP_STORAGE_KEY',
  'oysterunNativeTextCommit',
  'isOysterunCurrentNativeText',
  'isOysterunNativeTextCoveredBy',
  'readOysterunNativeTextCleanups',
  'markOysterunNativeTextCleanup',
  'finishOysterunNativeTextCleanup',
]);
for (const statement of ast.statements) {
  const name = ts.isFunctionDeclaration(statement)
    ? statement.name?.getText(ast)
    : ts.isVariableStatement(statement)
      ? statement.declarationList.declarations[0]?.name.getText(ast)
      : undefined;
  if (name && P344_MODULE_NAMES.has(name)) moduleDeclarations.push(statement.getText(ast));
}
let restoreEffect;
function visit(node) {
  if (
    ts.isVariableDeclaration(node) &&
    node.initializer &&
    ts.isCallExpression(node.initializer) &&
    node.initializer.expression.getText(ast) === 'useCallback'
  )
    callbacks.set(node.name.getText(ast), node.initializer.arguments[0].getText(ast));
  if (
    ts.isCallExpression(node) &&
    node.expression.getText(ast) === 'useEffect' &&
    node.arguments[0]?.getText(ast).includes('const restore = async () =>') &&
    node.arguments[0].getText(ast).includes('voiceDraftStore.list')
  )
    restoreEffect = node.arguments[0].getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert.ok(restoreEffect, 'actual native restoration effect must be found');
const installModule = (context) => {
  // Only the helpers present in the source under test (a baseline source has none).
  const names = moduleDeclarations.map((text) =>
    text.replace(/^(export\s+)?(function\s+|const\s+)/, '').split(/[\s(=<:]/)[0]
  );
  if (!names.length) return;
  const exported = vm.runInNewContext(
    ts.transpileModule(moduleDeclarations.join('\n') + '\n;({' + names.join(',') + '});', {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    }).outputText,
    context
  );
  Object.assign(context, exported);
};
const compile = (expression, context) =>
  vm.runInNewContext(
    ts.transpileModule('var callback = ' + expression + ';', {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText + '\ncallback;',
    context
  );
const clone = (value) => JSON.parse(JSON.stringify(value));
const draft = (text) => [{ type: 'paragraph', children: [{ text }] }];
const voice = { recording_id: 'recording', capture_ids: ['capture'], next_segment_index: 2 };
// `current`: a backup written by the P344 version (marker + save time); otherwise a pre-P344 backup.
const saved = ({ captureId = 'capture', text = 'original transcript', current = false, savedAt = '2026-10-20T00:00:00.000Z' } = {}) => ({
  state: 'text_ready',
  hostIdentity: 'host',
  sessionId: 'session',
  roomId: 'room',
  composerScope: 'scope',
  captureId,
  recordingId: 'recording',
  segmentIndex: 1,
  generation: 1,
  textCommit: {
    draft: draft(text),
    voice: { ...clone(voice), capture_ids: [captureId] },
    ...(current ? { shadow_version: 'p344', saved_at: savedAt } : {}),
  },
});
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const tick = () => new Promise((resolve) => setImmediate(resolve));
function memoryStorage() {
  const items = new Map();
  return {
    items,
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
  };
}
function store(initial = [saved()]) {
  const rows = new Map(initial.map((row) => [row.captureId, row]));
  const events = [];
  const api = {
    rows,
    events,
    readGate: undefined,
    writeGate: undefined,
    listFailures: 0,
    async list(scope) {
      if (api.listFailures > 0) {
        api.listFailures -= 1;
        throw new Error('Invalid recording manifest path.');
      }
      const snapshot = [...rows.values()]
        .filter((row) =>
          ['hostIdentity', 'sessionId', 'roomId', 'composerScope'].every(
            (key) => row[key] === scope[key]
          )
        )
        .map(clone);
      const gate = api.readGate;
      if (gate) await gate.promise;
      return snapshot;
    },
    saveFailures: 0,
    async save(row) {
      assert.ok(['text_ready', 'released'].includes(row.state), row.state);
      if (api.saveFailures > 0) {
        api.saveFailures -= 1;
        throw new Error('App suspended');
      }
      assert.equal(row.audio, undefined);
      assert.equal(row.nativeFileUrl, undefined);
      events.push('write-start');
      if (api.writeGate) await api.writeGate.promise;
      rows.set(row.captureId, clone(row));
      events.push('write-commit');
    },
    removeFailures: 0,
    async remove(id) {
      if (api.removeFailures > 0) {
        api.removeFailures -= 1;
        throw new Error('App suspended');
      }
      rows.delete(id);
      events.push('remove');
    },
  };
  return api;
}
function fixture(nativeStore, options = {}) {
  const text = options.text ?? 'same-origin browser draft';
  const localVoice = Object.hasOwn(options, 'localVoice') ? options.localVoice : clone(voice);
  const localStorage = options.localStorage ?? memoryStorage();
  const warnings = [];
  const editor = createEditor();
  editor.children = draft(text);
  const listeners = { window: new Map(), document: new Map() };
  const calls = { focus: 0, send: 0, provider: 0, notice: [], releases: 0, composerDraftDeleted: [] };
  const c = {
    roomId: 'room',
    editor,
    Editor,
    Transforms,
    cloneOysterunMsgDraft: clone,
    routeCComposerDraftScope: {
      hostSessionId: 'session',
      matrixRoomId: 'room',
      storageKey: 'scope',
    },
    getOysterunVoiceInputHostIdentity: () => 'host',
    isOysterunNativeVoiceRuntime: () => true,
    voiceDraftStore: nativeStore,
    nativeTextDraftRef: { current: undefined },
    nativeTextSaveRef: { current: Promise.resolve() },
    nativeTextClearRevisionRef: { current: 0 },
    terminalErrorRestoreTextRef: { current: undefined },
    composerTextScopeRef: { current: undefined },
    console: { warn: (...args) => warnings.push(args.map(String).join(' ')) },
    voiceInputDraftRef: { current: localVoice },
    voiceDraftRevisionRef: { current: 0 },
    voiceDraftTextRef: { current: JSON.stringify(editor.children) },
    retainedVoiceDraftRef: { current: undefined },
    removedVoiceCapturesRef: { current: new Set() },
    nativeAudioSaveRef: { current: Promise.resolve() },
    setMsgDraft: () => {},
    setVoiceInputNotice: (x) => calls.notice.push(x),
    setVoiceInputNoticeInformational: () => {},
    clearOysterunTerminalErrors: () => {},
    releaseOysterunVoiceReceipt: async () => {
      calls.releases++;
    },
    recoverVoiceRef: {
      current: () => {
        calls.provider++;
      },
    },
    referenceComposer: undefined,
    setRouteCComposerPlainText: () => {},
    getOysterunComposerPlainText: (nodes) => nodes.map(Node.string).join('\n'),
    // P475: the composer's change handler releases a terminal error notice (not exercised here).
    terminalErrorRestoreTextRef: { current: undefined },
    resolveOysterunShellNotice: () => {},
    roomId: '!p095-room:oysterun.local',
    isMarkdown: false,
    committedSessionReferenceRef: { current: null },
    isOysterunSlateRangeValid: () => false,
    routeCChatShell: false,
    deleteRouteCComposerDraft: (scope) => {
      calls.composerDraftDeleted.push(scope.storageKey);
    },
    document: {
      visibilityState: 'visible',
      addEventListener: (name, fn) => listeners.document.set(name, fn),
      removeEventListener: () => {},
    },
    window: {
      localStorage,
      addEventListener: (name, fn) => listeners.window.set(name, fn),
      removeEventListener: () => {},
    },
    subscribeManagedHostConnectionStatus: (fn) => {
      listeners.connection = fn;
      return () => {};
    },
    App: {
      addListener: async (_name, fn) => {
        listeners.app = fn;
        return { remove() {} };
      },
    },
    ReactEditor: {
      focus: () => {
        calls.focus++;
      },
    },
    voiceInputSubmitRef: {
      current: () => {
        calls.send++;
      },
    },
  };
  installModule(c);
  c.queueNativeTextDraft = compile(callbacks.get('queueNativeTextDraft'), c);
  if (callbacks.has('releaseNativeComposerText'))
    c.releaseNativeComposerText = compile(callbacks.get('releaseNativeComposerText'), c);
  const change = compile(callbacks.get('handleEditorChange'), c);
  const clear = compile(callbacks.get('clearMsgDraft'), c);
  const restore = compile(restoreEffect, c);
  // As in <Slate onChange>, Slate operations (the mount's Transforms.insertFragment, restore inserts) reach the
  // production change handler.
  editor.onChange = () => change(editor.children);
  if (text) change(editor.children);
  let cleanup;
  return {
    c,
    calls,
    warnings,
    localStorage,
    listeners,
    editor,
    clear,
    enter() {
      cleanup = restore();
    },
    cleanup() {
      cleanup?.();
    },
    edit(value) {
      editor.children = draft(value);
      change(editor.children);
    },
    async flush() {
      await tick();
      await c.nativeTextSaveRef.current;
      await tick();
    },
  };
}
function assertPassive(f) {
  assert.equal(f.calls.focus, 0);
  assert.equal(f.calls.send, 0);
  assert.equal(f.calls.provider, 0);
  assert.deepEqual(f.calls.notice, []);
  assert.equal(f.c.retainedVoiceDraftRef.current, undefined);
}
let cases = 0;
const failures = [];
// P095_REPORT_ALL_CASES=1 (baseline comparison): report every failing case instead of stopping at the first.
async function check(name, test) {
  try {
    await test();
  } catch (error) {
    if (process.env.P095_REPORT_ALL_CASES !== '1') throw error;
    failures.push(name);
    console.log('FAIL ' + name + ' :: ' + String(error?.message || error).split('\n')[0]);
    return;
  }
  cases++;
  console.log('PASS ' + name);
}

await check(
  'same-origin nonempty restore attaches shadow, preserves authored text, edits persist and new origin restores latest text',
  async () => {
    const s = store();
    const f = fixture(s);
    f.enter();
    await f.flush();
    assert.equal(
      f.c.nativeTextDraftRef.current?.captureId,
      'capture',
      'native shadow must attach to an already populated editor'
    );
    assert.equal(Node.string(f.editor), 'same-origin browser draft');
    f.edit('latest user edit');
    await f.flush();
    assert.equal(
      Node.string({ children: s.rows.get('capture').textCommit.draft }),
      'latest user edit'
    );
    assert.deepEqual(s.rows.get('capture').textCommit.voice, voice);
    f.cleanup();
    const origin = fixture(s, { text: '', localVoice: undefined });
    origin.enter();
    await origin.flush();
    assert.equal(Node.string(origin.editor), 'latest user edit');
    assertPassive(f);
    assertPassive(origin);
  }
);
await check('untouched blank editor still restores native text and capture identity', async () => {
  // P344: an unsent text backup written by the fixed version (a pre-P344 one outside this origin's record is D1-A).
  const s = store([saved({ current: true })]);
  const f = fixture(s, { text: '', localVoice: undefined });
  f.enter();
  await f.flush();
  assert.equal(Node.string(f.editor), 'original transcript');
  assert.deepEqual(f.c.voiceInputDraftRef.current, voice);
  assertPassive(f);
});
await check('edit while native list is pending wins over older manifest', async () => {
  const s = store();
  s.readGate = deferred();
  const f = fixture(s);
  f.enter();
  await tick();
  f.edit('edit during native read');
  s.readGate.resolve();
  await f.flush();
  assert.equal(Node.string(f.editor), 'edit during native read');
  assert.equal(
    Node.string({ children: s.rows.get('capture').textCommit.draft }),
    'edit during native read'
  );
  assertPassive(f);
});
await check('deleting text during native read does not resurrect older transcript', async () => {
  const s = store();
  s.readGate = deferred();
  const f = fixture(s);
  f.enter();
  await tick();
  f.edit('');
  s.readGate.resolve();
  await f.flush();
  await f.flush();
  assert.equal(Node.string(f.editor), '');
  // P344: a manual clear releases the composer's backups (previously the backup was kept with empty text).
  assert.equal(s.rows.has('capture'), false);
  assertPassive(f);
});
await check(
  'successful send drains in-flight write and clears matching records without queued resurrection',
  async () => {
    const s = store();
    const f = fixture(s);
    f.enter();
    await f.flush();
    s.writeGate = deferred();
    f.edit('first queued edit');
    await tick();
    f.edit('second queued edit');
    f.clear();
    s.writeGate.resolve();
    await f.flush();
    assert.equal(s.rows.size, 0);
    assert.equal(f.c.nativeTextDraftRef.current, undefined);
    assert.equal(f.c.voiceInputDraftRef.current, undefined);
    assert.equal(s.events.at(-1), 'remove');
  }
);
await check(
  'successful send while native list is pending prevents late ownership/restore attachment',
  async () => {
    const s = store();
    s.readGate = deferred();
    const f = fixture(s);
    f.enter();
    await tick();
    f.clear();
    s.readGate.resolve();
    await f.flush();
    assert.equal(s.rows.size, 0);
    assert.equal(f.c.nativeTextDraftRef.current, undefined);
    assert.equal(Node.string(f.editor), 'same-origin browser draft');
    assertPassive(f);
  }
);
await check(
  'concurrent foreground/connection reads cannot replace a newer edited shadow',
  async () => {
    const s = store();
    const f = fixture(s);
    f.enter();
    await f.flush();
    s.readGate = deferred();
    f.listeners.window.get('online')();
    f.listeners.connection({ connection_state: 'connected' });
    await tick();
    f.edit('latest during two stale reads');
    s.readGate.resolve();
    await f.flush();
    assert.equal(
      Node.string({ children: s.rows.get('capture').textCommit.draft }),
      'latest during two stale reads'
    );
    assertPassive(f);
  }
);
await check(
  'another composer does not write the old native shadow; already queued exact old-composer edit survives navigation',
  async () => {
    const s = store();
    const f = fixture(s);
    f.enter();
    await f.flush();
    s.writeGate = deferred();
    f.edit('last old-composer edit');
    await tick();
    f.c.routeCComposerDraftScope = {
      hostSessionId: 'other-session',
      matrixRoomId: 'other-room',
      storageKey: 'other-scope',
    };
    f.edit('other composer text');
    s.writeGate.resolve();
    await f.flush();
    assert.equal(
      Node.string({ children: s.rows.get('capture').textCommit.draft }),
      'last old-composer edit'
    );
    assert.equal(s.rows.get('capture').sessionId, 'session');
    assertPassive(f);
  }
);

// ── P344: sent or cleared composer text never comes back (iOS native text backups) ──
const legacySent = (captureId, text) => saved({ captureId, text }); // written before P344, never cleaned
const audioRow = () => ({ ...saved({ captureId: 'audio-capture', current: true }), state: 'saved_local', textCommit: undefined });
const textOf = (row) => Node.string({ children: row.textCommit.draft });
const foreground = async (f) => {
  f.listeners.document.get('visibilitychange')();
  await f.flush();
  await f.flush();
};
await check('P344 a message sent on the old App (cleanup failed) is not put back after the App update', async () => {
  const s = store([legacySent('old-sent', 'You already done root cause analysis')]);
  const f = fixture(s, { text: '', localVoice: undefined });
  f.enter();
  await f.flush();
  await f.flush();
  assert.equal(Node.string(f.editor), '');
  assert.equal(s.rows.has('old-sent'), false, 'D1-A: a pre-P344 backup outside this origin record is removed');
  assertPassive(f);
});
await check('P344 two leftover backups: delete by hand, send another message, return: no old text', async () => {
  const s = store([legacySent('older', 'older sent message'), legacySent('newer', 'newer sent message')]);
  const f = fixture(s, { text: '', localVoice: undefined });
  f.enter();
  await f.flush();
  await f.flush();
  assert.equal(Node.string(f.editor), '');
  f.edit('a typed message');
  f.edit('');
  f.edit('another typed message');
  f.clear();
  f.edit('');
  await f.flush();
  for (let i = 0; i < 3; i += 1) {
    await foreground(f);
    assert.equal(Node.string(f.editor), '');
  }
  assert.equal(s.rows.size, 0);
  assertPassive(f);
});
await check('P344 send cleanup fails once: reported, finished on the next foreground, text never put back', async () => {
  const s = store([saved({ current: true, text: 'dictated and sent' })]);
  const f = fixture(s, { text: '' });
  f.enter();
  await f.flush();
  assert.equal(Node.string(f.editor), 'dictated and sent');
  s.saveFailures = 1; // the released mark cannot be written (App suspended right after Send)
  s.listFailures = 2; // and both listings fail: the send's and the composer reset's (the reset also releases)
  f.clear();
  f.edit(''); // the composer reset after a send
  await f.flush();
  await f.flush();
  assert.ok(f.warnings.some((w) => w.includes('cleanup did not finish')), 'failure is reported, not swallowed');
  assert.ok(f.localStorage.getItem('oysterun_routec_native_text_cleanup_v1'), 'cleanup stays pending');
  assert.equal(s.rows.size, 1, 'the backup is still on disk');
  await foreground(f);
  assert.equal(Node.string(f.editor), '', 'not put back as unsent text');
  assert.equal(s.rows.size, 0, 'the next foreground finished the cleanup');
  assert.equal(f.localStorage.getItem('oysterun_routec_native_text_cleanup_v1'), null);
  assertPassive(f);
});
await check('P344 send cleanup listing fails: the attached backup is released without listing and never restored', async () => {
  const s = store([saved({ current: true, text: 'dictated and sent once more' })]);
  const f = fixture(s, { text: '' });
  f.enter();
  await f.flush();
  s.listFailures = 2; // the send's and the composer reset's listings both fail
  f.clear();
  f.edit('');
  await f.flush();
  await f.flush();
  assert.equal(s.rows.get('capture').state, 'released');
  // Another origin (no local record, no pending note there) still does not restore it.
  const other = fixture(s, { text: '', localVoice: undefined });
  other.enter();
  await other.flush();
  await other.flush();
  assert.equal(Node.string(other.editor), '');
  assertPassive(other);
});
await check('P344 manual clear removes every text backup of the composer and its saved draft at once; recordings stay', async () => {
  const s = store([
    saved({ current: true, captureId: 'capture', text: 'dictated text' }),
    saved({ current: true, captureId: 'second', text: 'second dictation' }),
  ]);
  const f = fixture(s, { text: '' });
  f.enter();
  await f.flush();
  assert.equal(Node.string(f.editor), 'dictated text');
  s.rows.set('audio-capture', audioRow()); // a recording saved for Retry/Remove in the same composer
  f.edit('');
  assert.deepEqual(f.calls.composerDraftDeleted, ['scope'], 'saved composer draft deleted at once (not at pagehide)');
  await f.flush();
  await f.flush();
  assert.deepEqual([...s.rows.keys()], ['audio-capture'], 'only the recording is left');
  assert.equal(Node.string(f.editor), '');
});
await check('P344 D1-A keeps a pre-P344 backup that this origin composer record owns', async () => {
  const s = store([saved({ captureId: 'capture', text: 'unsent before the update' })]);
  const f = fixture(s, { text: '' });
  f.enter();
  await f.flush();
  assert.equal(Node.string(f.editor), 'unsent before the update');
  assert.equal(s.rows.has('capture'), true);
  assertPassive(f);
});
await check('P344 unsent dictated text survives background/foreground and re-entry', async () => {
  const s = store([saved({ current: true, text: 'unsent dictation' })]);
  const f = fixture(s, { text: '', localVoice: undefined });
  f.enter();
  await f.flush();
  assert.equal(Node.string(f.editor), 'unsent dictation');
  await foreground(f);
  assert.equal(Node.string(f.editor), 'unsent dictation');
  f.cleanup();
  const again = fixture(s, { text: '', localVoice: undefined });
  again.enter();
  await again.flush();
  assert.equal(Node.string(again.editor), 'unsent dictation');
  assertPassive(f);
  assertPassive(again);
});
if (failures.length) {
  console.log(`P095 native text paths: ${cases} PASS, ${failures.length} FAIL`);
  process.exit(1);
}
console.log(
  'P095 actual native restoration/editor/clear paths ' +
    cases +
    '/' +
    cases +
    ' PASS; mocked platform/storage, not physical runtime'
);
