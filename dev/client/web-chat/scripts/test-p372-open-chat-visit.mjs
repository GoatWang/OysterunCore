import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

// Execute the actual RoomTimeline effect, including its subscription, RAF and
// asynchronous visit/ACK ordering. The Host's R4 SQL is tested by P214.
const source = readFileSync(
  new URL('../src/app/features/room/RoomTimeline.tsx', import.meta.url),
  'utf8'
);
const ast = ts.createSourceFile(
  'RoomTimeline.tsx',
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
let effect;
function walk(node) {
  if (
    ts.isCallExpression(node) &&
    node.expression.getText(ast) === 'useEffect' &&
    node.arguments[0]?.getText(ast).includes('const readVisit =')
  )
    effect = node.arguments[0].getText(ast);
  ts.forEachChild(node, walk);
}
walk(ast);
assert.ok(effect);
// Use the public Host-client projection, not the controller's private shape.
const hostSource = readFileSync(new URL('../src/oysterun/OysterunHostClient.ts', import.meta.url), 'utf8');
const hostAst = ts.createSourceFile('HostClient.ts', hostSource, ts.ScriptTarget.Latest, true);
const projection = hostAst.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === 'oysterunSessionDataView');
assert.ok(projection);
const code = ts.transpileModule(projection.getText(hostAst) + '\nvar mount = ' + effect, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
function harness({ ready = true, unread = false, visible = true, failOnce = false } = {}) {
  let callback,
    revision = 0,
    manual = null,
    visitCalls = 0;
  const frames = new Map(),
    visits = new Map(),
    acks = [];
  let nextFrame = 0;
  const event = {
    isConnected: true,
    getBoundingClientRect: () => ({ top: 0, bottom: 50, left: 0, right: 50 }),
  };
  const viewport = {
    querySelectorAll: () => [event],
    getBoundingClientRect: event.getBoundingClientRect,
    addEventListener() {},
    removeEventListener() {},
  };
  const summary = {
    rows: [{ session_id: 'A' }],
    collection_id: ready ? 'collection' : null,
    collection_revision: ready ? 1 : null,
    decoration_status: ready ? 'ready' : 'loading',
    previews: [
      { session_id: 'A', latest_completed_event_id: 'final', has_unread_completed_message: unread },
    ],
  };
  const context = {
    routeCChatShell: true,
    room: { roomId: 'roomA' },
    completedMessageVisitIdentityRef: { current: { id: 'visit-A' } },
    completedMessageAckInFlightRef: { current: undefined },
    completedMessageAckedRef: { current: undefined },
    scrollRef: { current: viewport },
    getOysterunBootstrappedHostSessionId: () => 'A',
    getOysterunBootstrappedRoomId: () => 'roomA',
    // P398: a live Chat (not a stopped Session's read-only Chat) records visits.
    isOysterunCurrentChatReadOnly: () => false,
    getOysterunSessionDataSnapshot: () => context.oysterunSessionDataView(summary),
    subscribeOysterunSessionData: (cb) => {
      callback = cb;
      return () => {
        callback = undefined;
      };
    },
    beginOysterunCompletedSessionChatVisit: async ({ documentVisitId }) => {
      visitCalls++;
      if (failOnce) {
        failOnce = false;
        throw Error('temporary transport failure');
      }
      if (!visits.has(documentVisitId))
        visits.set(documentVisitId, { opened_unread_state_revision: revision });
      return visits.get(documentVisitId);
    },
    acknowledgeOysterunVisibleCompletedMessage: async ({ visit }) => {
      const suppressed = manual !== null && manual > visit.opened_unread_state_revision;
      acks.push({ opened: visit.opened_unread_state_revision, manual, suppressed });
      if (!suppressed) {
        manual = null;
        summary.previews[0].has_unread_completed_message = false;
      }
      return { advanced: !suppressed };
    },
    window: {
      requestAnimationFrame: (cb) => {
        frames.set(++nextFrame, cb);
        return nextFrame;
      },
      cancelAnimationFrame: (id) => frames.delete(id),
      // P683: a transport failure schedules a resend; held here like frames, never fired by these cases.
      setTimeout: () => ++nextFrame,
      clearTimeout() {},
      getComputedStyle: () => ({}),
      addEventListener() {},
      removeEventListener() {},
    },
    document: {
      visibilityState: visible ? 'visible' : 'hidden',
      hasFocus: () => visible,
      addEventListener() {},
      removeEventListener() {},
    },
    getEventTimeline: () => 'timeline',
    getFirstLinkedTimeline: () => 'timeline',
    getLiveTimeline: () => 'timeline',
    Direction: { Forward: 1 },
    // P635: the App's native window focus (absent in a browser = focused); same rule as OysterunNativeWindowFocus.ts.
    OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT: 'oysterun-native-window-focus',
    isOysterunNativeWindowFocused: () => context.window.__oysterunNativeWindowFocused !== false,
    oysterunPageHasReaderFocus: () =>
      context.document.visibilityState === 'visible' &&
      context.document.hasFocus() &&
      context.window.__oysterunNativeWindowFocused !== false,
    evaluateCompletedMessageVisibilityAcknowledgement: (x) => ({
      qualified: x.documentVisibilityState === 'visible' && x.documentHasFocus,
    }),
  };
  vm.createContext(context);
  vm.runInContext(code, context);
  let cleanup = context.mount();
  return {
    summary,
    acks,
    visits,
    get calls() {
      return visitCalls;
    },
    async flush() {
      await settle();
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((cb) => cb());
      await settle();
    },
    trigger() {
      callback?.();
    },
    mark() {
      manual = ++revision;
      summary.previews[0].has_unread_completed_message = true;
      callback?.();
    },
    ready() {
      Object.assign(summary, {
        collection_id: 'collection',
        collection_revision: 1,
        decoration_status: 'ready',
      });
      callback?.();
    },
    reopen(id) {
      cleanup();
      context.completedMessageVisitIdentityRef.current.id = id;
      context.completedMessageAckedRef.current = undefined;
      cleanup = context.mount();
    },
    unmount() {
      cleanup();
    },
  };
}
test('A10 read Chat opens its visit before mark; same visit ACK keeps unread', async () => {
  const h = harness();
  await h.flush();
  assert.equal(h.calls, 1);
  h.mark();
  await h.flush();
  assert.equal(h.acks.length, 1);
  assert.deepEqual(h.acks[0], { opened: 0, manual: 1, suppressed: true });
  assert.equal(h.summary.previews[0].has_unread_completed_message, true);
});
test('R4 leaving/reopening or refresh rearms, repeat mark stays unread', async () => {
  const h = harness();
  await h.flush();
  h.mark();
  await h.flush();
  h.reopen('visit-return');
  await h.flush();
  assert.equal(h.acks.at(-1).suppressed, false);
  assert.equal(h.summary.previews[0].has_unread_completed_message, false);
  h.reopen('visit-refresh');
  await h.flush();
  h.mark();
  await h.flush();
  assert.equal(h.acks.at(-1).suppressed, true);
});
test('collection readiness starts read visit even without unread decoration', async () => {
  const h = harness({ ready: false });
  await h.flush();
  assert.equal(h.calls, 0);
  h.summary.decoration_status = 'loading';
  Object.assign(h.summary, { collection_id: 'collection', collection_revision: 1 });
  h.trigger();
  await h.flush();
  assert.equal(h.calls, 1);
});
test('hidden Chat starts visit but never ACKs until eligible', async () => {
  const h = harness({ visible: false, unread: true });
  await h.flush();
  assert.equal(h.calls, 1);
  assert.equal(h.acks.length, 0);
});
test('visit failure is handled and retried by next reconcile; no-op repeats reuse proof', async () => {
  const h = harness({ failOnce: true });
  await h.flush();
  h.trigger();
  await h.flush();
  assert.equal(h.calls, 2);
  h.trigger();
  await h.flush();
  assert.equal(h.calls, 2);
  h.mark();
  await h.flush();
  assert.equal(h.acks.at(-1).suppressed, true);
});
test('cleanup prevents pending ACK from old Chat', async () => {
  const h = harness({ unread: true });
  h.unmount();
  await h.flush();
  assert.equal(h.acks.length, 0);
});

test('same document remount / reconnect preserves the pre-mark visit revision', async () => {
  const h = harness();
  await h.flush();
  h.mark();
  await h.flush();
  h.reopen('visit-A');
  await h.flush();
  assert.equal(h.acks.at(-1).opened, 0);
  assert.equal(h.acks.at(-1).suppressed, true);
});
test('Chat with no successful reply still establishes its opening revision', async () => {
  const h = harness({ ready: false });
  h.summary.previews = [];
  h.ready();
  await h.flush();
  assert.equal(h.calls, 1);
  assert.equal(h.acks.length, 0);
});

test('history Chat outside the running collection does not create a read visit', async () => {
  const h = harness({ ready: false });
  h.summary.rows = [];
  h.ready();
  await h.flush();
  assert.equal(h.calls, 0);
  assert.equal(h.acks.length, 0);
});
