import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

const srcDir = resolve(import.meta.dirname, '../src');

function loadTsModule(relPath) {
  const fullPath = resolve(srcDir, relPath);
  const source = readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;
  const module = { exports: {} };
  const context = vm.createContext({
    module,
    exports: module.exports,
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    crypto: globalThis.crypto,
    Date,
    Math,
    Number,
    Object,
    Array,
    Set,
    Map,
    Promise,
  });
  vm.runInContext(transpiled, context, { filename: fullPath });
  return module.exports;
}

const layer1 = loadTsModule('oysterun/draftPersistenceController.ts');
const layer2 = loadTsModule('oysterun/oysterunHostDraftSync.ts');
const { createDraftPersistenceController } = layer1;
const {
  getOysterunTabClientId,
  nextOysterunDraftClientSeq,
  shouldIgnoreExternalDraftEvent,
  mergeExternalDraftFields,
  mergeExternalDraftAttachments,
} = layer2;

let passed = 0;
const check = async (name, fn) => {
  await fn();
  passed += 1;
  console.log(`PASS ${name}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await check('1. Layer 1 single-flight coalescing: at most 1 in-flight save and intermediate edits coalesce', async () => {
  let currentValue = '';
  let inFlightCount = 0;
  let maxInFlight = 0;
  const saves = [];
  const resolvers = [];
  const savedEvents = [];

  const controller = createDraftPersistenceController(
    {
      getSnapshot: () => currentValue,
      save: async (snapshot, { seq }) => {
        inFlightCount += 1;
        maxInFlight = Math.max(maxInFlight, inFlightCount);
        saves.push({ snapshot, seq });
        try {
          await new Promise((r) => resolvers.push(r));
          return { saved: snapshot };
        } finally {
          inFlightCount -= 1;
        }
      },
      onSaved: (res, ctx) => savedEvents.push({ res, ctx }),
    },
    { debounceMs: 30, retryDelaysMs: [] }
  );

  currentValue = 'v1';
  controller.markDirty();
  await sleep(55);
  assert.equal(saves.length, 1);
  assert.equal(saves[0].snapshot, 'v1');
  assert.equal(inFlightCount, 1);

  // Multiple edits while save #1 is in flight must NOT start save #2 concurrently
  currentValue = 'v2';
  controller.markDirty();
  await sleep(45);
  currentValue = 'v3';
  controller.markDirty();
  await sleep(45);
  assert.equal(saves.length, 1, 'No concurrent second save while save #1 is in flight');
  assert.equal(maxInFlight, 1);

  // Resolve save #1 -> coalesced follow-up save #2 captures latest 'v3'
  resolvers.shift()();
  await sleep(50);
  assert.equal(saves.length, 2, 'Coalesced follow-up save fired once save #1 completed');
  assert.equal(saves[1].snapshot, 'v3');
  assert.equal(maxInFlight, 1);

  resolvers.shift()();
  await controller.waitForIdle();
  assert.equal(controller.isDirty(), false);
  assert.equal(savedEvents.length, 2);
  assert.equal(savedEvents[0].ctx.isSynced, false);
  assert.equal(savedEvents[1].ctx.isSynced, true);
  controller.dispose();
});

await check('2. Layer 1 IME setComposing pauses debounce until compositionend', async () => {
  let text = '';
  const saves = [];
  const controller = createDraftPersistenceController(
    {
      getSnapshot: () => text,
      save: (snapshot) => {
        saves.push(snapshot);
      },
    },
    { debounceMs: 30, retryDelaysMs: [] }
  );

  controller.setComposing(true);
  text = 'ㄓㄨˋ';
  controller.markDirty();
  await sleep(70);
  assert.equal(saves.length, 0, 'Must not save while IME composition is active');

  text = '注音';
  controller.markDirty();
  controller.setComposing(false);
  await sleep(60);
  assert.deepEqual(saves, ['注音'], 'Saves committed text cleanly after compositionend');
  controller.dispose();
});

await check('3. Layer 1 flush({ force: true }) + waitForIdle() chains follow-up edit before resolving', async () => {
  let text = 'first';
  const saves = [];
  const resolvers = [];
  const controller = createDraftPersistenceController(
    {
      getSnapshot: () => text,
      save: async (snapshot) => {
        saves.push(snapshot);
        await new Promise((r) => resolvers.push(r));
      },
    },
    { debounceMs: 500, retryDelaysMs: [] }
  );

  controller.markDirty();
  const flush1 = controller.flush({ force: true });
  assert.equal(saves.length, 1);
  assert.equal(saves[0], 'first');

  text = 'second';
  controller.markDirty();
  const flush2 = controller.flush({ force: true });

  let idleResolved = false;
  const idleWait = controller.waitForIdle().then(() => {
    idleResolved = true;
  });

  resolvers.shift()();
  await sleep(15);
  assert.equal(saves.length, 2, 'Immediate chained follow-up save started');
  assert.equal(saves[1], 'second');
  assert.equal(idleResolved, false, 'waitForIdle must wait until chained flush finishes');

  resolvers.shift()();
  await Promise.all([flush1, flush2, idleWait]);
  assert.equal(idleResolved, true);
  assert.equal(controller.isDirty(), false);
  controller.dispose();
});

await check('4. Layer 1 invalidate() aborts in-flight save, suppresses stale onSaved, and prevents Clear/Send resurrection', async () => {
  let text = 'to be cleared';
  let aborted = false;
  let onSavedCalls = 0;
  let resolveInFlight;

  const controller = createDraftPersistenceController(
    {
      getSnapshot: () => text,
      save: async (_snapshot, { signal }) => {
        signal.addEventListener('abort', () => {
          aborted = true;
        });
        await new Promise((r) => {
          resolveInFlight = r;
        });
        return 'stale';
      },
      onSaved: () => {
        onSavedCalls += 1;
      },
    },
    { debounceMs: 20, retryDelaysMs: [] }
  );

  controller.markDirty();
  await sleep(45);
  assert.ok(resolveInFlight, 'Save #1 is in flight');

  controller.invalidate();
  assert.equal(aborted, true, 'AbortSignal aborted on invalidate()');
  assert.equal(controller.isDirty(), false);

  resolveInFlight();
  await sleep(30);
  assert.equal(onSavedCalls, 0, 'Stale in-flight save must never invoke onSaved after invalidate()');
  controller.dispose();
});

await check('5. Layer 1 bounded retry backoff retries transient failures and stops after max attempts', async () => {
  let attempts = 0;
  const errors = [];
  const saved = [];
  const controller = createDraftPersistenceController(
    {
      getSnapshot: () => 'retry-me',
      save: async (snapshot) => {
        attempts += 1;
        if (attempts <= 2) throw new Error(`transient-${attempts}`);
        return snapshot;
      },
      onSaved: (res) => saved.push(res),
      onError: (_err, ctx) => errors.push(ctx),
    },
    { debounceMs: 15, retryDelaysMs: [25, 25, 25] }
  );

  controller.markDirty();
  await sleep(140);
  assert.equal(attempts, 3);
  assert.equal(errors.length, 2);
  assert.equal(errors[0].willRetry, true);
  assert.equal(errors[1].willRetry, true);
  assert.deepEqual(saved, ['retry-me']);
  assert.equal(controller.isDirty(), false);
  controller.dispose();
});

await check('6. Layer 2 client_id stability, monotonic client_seq, and WS self-echo / stale-revision filter', () => {
  const id1 = getOysterunTabClientId();
  const id2 = getOysterunTabClientId();
  assert.ok(id1 && id1.length >= 6);
  assert.equal(id1, id2);

  const s1 = nextOysterunDraftClientSeq();
  const s2 = nextOysterunDraftClientSeq();
  assert.equal(s2, s1 + 1);

  assert.equal(
    shouldIgnoreExternalDraftEvent(
      { origin_client_id: id1, revision: 99 },
      { clientId: id1, lastKnownRevision: 1 }
    ),
    true,
    'Self-originated WS echo must always be ignored'
  );
  assert.equal(
    shouldIgnoreExternalDraftEvent(
      { origin_client_id: 'other-tab', revision: 5 },
      { clientId: id1, lastKnownRevision: 5 }
    ),
    true,
    'Equal or older server revision must be ignored'
  );
  assert.equal(
    shouldIgnoreExternalDraftEvent(
      { origin_client_id: null, revision: 6 },
      { clientId: id1, lastKnownRevision: 5 }
    ),
    false,
    'Newer Agent/external revision must be accepted'
  );
});

await check('7. Layer 2 non-destructive field merge & deletion-safe attachment union (Option A)', () => {
  const local = {
    title: 'User active title',
    what_happened: 'User unsaved edit',
    steps_to_reproduce: '',
    affected_surface: 'Chat',
  };
  const server = {
    title: 'Agent title',
    what_happened: 'Agent description',
    steps_to_reproduce: '1. Tap Bug icon',
    affected_surface: 'Scheduler',
  };
  const { merged, changedKeys } = mergeExternalDraftFields(local, server, {
    dirtyFields: new Set(['what_happened']),
    focusedField: 'title',
  });
  assert.equal(merged.title, 'User active title', 'Focused field preserved');
  assert.equal(merged.what_happened, 'User unsaved edit', 'Dirty field preserved');
  assert.equal(merged.steps_to_reproduce, '1. Tap Bug icon', 'Untouched field merged');
  assert.equal(merged.affected_surface, 'Scheduler', 'Untouched select merged');
  assert.deepEqual(Array.from(changedKeys).sort(), ['affected_surface', 'steps_to_reproduce']);

  const union = mergeExternalDraftAttachments(
    [{ upload_id: 'u-local' }, { upload_id: 'u-deleted' }],
    [{ upload_id: 'u-agent' }, { upload_id: 'u-deleted' }],
    new Set(['u-deleted'])
  );
  assert.deepEqual(
    Array.from(union, (a) => a.upload_id),
    ['u-agent', 'u-local'],
    'Deleted upload excluded while Agent + local uploads union cleanly'
  );
});

await check('8. Chat Composer (RoomInput.tsx) Layer 1 wiring: debounced localStorage save, visibilitychange(hidden) flush, IME pause, Send invalidation', async () => {
  const roomInputSrc = readFileSync(resolve(srcDir, 'app/features/room/RoomInput.tsx'), 'utf8');
  assert.match(roomInputSrc, /createDraftPersistenceController/);
  assert.match(roomInputSrc, /document\.addEventListener\('visibilitychange',\s*handleVisibilityChange\)/);
  assert.match(roomInputSrc, /document\.visibilityState === 'hidden'[\s\S]*draftController\.flush\(\{\s*force:\s*true\s*\}\)/);
  assert.match(roomInputSrc, /composerDraftPersistenceRef\.current\?\.setComposing\(true\)/);
  assert.match(roomInputSrc, /composerDraftPersistenceRef\.current\?\.setComposing\(false\)/);
  assert.match(roomInputSrc, /composerDraftPersistenceRef\.current\?\.invalidate\(\)/);
  assert.match(roomInputSrc, /composerDraftPersistenceRef\.current\?\.markDirty\(\)/);

  // Behavioral simulation with real Layer 1 controller mirroring RoomInput's persistCurrentDraft adapter
  const store = new Map();
  let editorText = '';
  const persistCurrentDraft = () => {
    if (editorText.trim()) store.set('room-1', editorText);
    else store.delete('room-1');
  };
  const controller = createDraftPersistenceController(
    {
      getSnapshot: () => null,
      save: () => {
        persistCurrentDraft();
      },
    },
    { debounceMs: 50, retryDelaysMs: [] }
  );

  // 1) Typing triggers debounced localStorage persist
  editorText = 'Long prompt typed on iPhone';
  controller.markDirty();
  await sleep(80);
  assert.equal(store.get('room-1'), 'Long prompt typed on iPhone');

  // 2) Typing + immediate visibilitychange(hidden) flushes synchronously BEFORE debounce (survives iOS jetsam without pagehide)
  editorText = 'Edited right before app switch';
  controller.markDirty();
  void controller.flush({ force: true });
  assert.equal(
    store.get('room-1'),
    'Edited right before app switch',
    'Synchronous flush on visibilitychange(hidden) persists immediately before WebView suspension'
  );

  // 3) IME composition pauses debounced save
  controller.setComposing(true);
  editorText = 'partial-ime';
  controller.markDirty();
  await sleep(80);
  assert.equal(store.get('room-1'), 'Edited right before app switch', 'IME composition pauses write');
  controller.setComposing(false);
  await sleep(80);
  assert.equal(store.get('room-1'), 'partial-ime');

  // 4) Send / Clear calls invalidate() and deletes storage -> no stale timer resurrects draft
  editorText = 'about to send';
  controller.markDirty();
  controller.invalidate();
  store.delete('room-1');
  await sleep(80);
  assert.equal(store.has('room-1'), false, 'Invalidated timer never resurrects sent/cleared composer draft');
  controller.dispose();
});

console.log(`Shared draft engine checks: ${passed} passed`);
