// P544 (P390 contract): via the Managed URL with the Host stopped, a Chat send must never vanish silently. Real
// pieces: the Managed browser connection with the Host marked unavailable, the real Matrix client sending through
// sendOysterunMatrixMessage, the Room's local copy, and the unsent-send rules RoomInput and Message use (restore the
// text into an empty message box, the row's wording, the delivery check by client request ID, a record that
// survives a Chat reconnect). Release HP B19: on Beta the send failed, the row kept spinning and the message was
// gone after the Host returned.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'https://h-abcdefghijklmnop.tunnel.oysterun.com/app/sessions/s1/chat',
});
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  sessionStorage: dom.window.sessionStorage,
  localStorage: dom.window.localStorage,
});
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { onLine: true, connection: { addEventListener() {}, removeEventListener() {} } },
});
dom.window.document.addEventListener = () => {};
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};

// Bundle the real modules; only OysterunHostClient (page-session globals and proof recording) is a stub.
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const src = new URL('../src/', import.meta.url).pathname;
const entry = `
  export * from '${src}oysterun/OysterunUnsentSend.ts';
  export { sendOysterunMatrixMessage, OYSTERUN_HOST_CORRELATION_NAMESPACE } from '${src}oysterun/OysterunSendAdapter.ts';`;
const built = await esbuild.build({
  stdin: { contents: entry, resolveDir: new URL('..', import.meta.url).pathname, loader: 'js' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  packages: 'external',
  plugins: [
    {
      name: 'p544-stubs',
      setup(build) {
        build.onResolve({ filter: /\/OysterunHostClient$/ }, () => ({ path: 'host', namespace: 'stub' }));
        build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: `export const getOysterunHostSessionId = () => 's1';
export const getOysterunMatrixRoomId = () => undefined;
export const recordOysterunProof = () => {};`,
          loader: 'js',
        }));
      },
    },
  ],
});
const bundlePath = new URL('./.p544-unsent-send.bundle.mjs', import.meta.url);
writeFileSync(bundlePath, built.outputFiles[0].text);
let unsent;
try {
  unsent = await import(bundlePath.href);
} finally {
  rmSync(bundlePath, { force: true });
}
const { ManagedHostBrowserConnection } = await import('../../connectivity/managed-host-browser.mjs');
const { createClient, MatrixEvent, PendingEventOrdering, Room } = await import('matrix-js-sdk');

const origin = dom.window.location.origin;
const ROOM = '!r:p544';
const unavailableBody = `<!doctype html><html><head>
<meta name="oysterun-route-state" content="host-unavailable"></head><body>Host unavailable</body></html>`;

// A Host that is stopped until hostBack() and counts what reaches it.
function managedHost() {
  let back = false;
  const host = { sends: 0 };
  const connection = new ManagedHostBrowserConnection({
    origin,
    presenceHealthRecoveryDelaysMs: [1],
    managedUrlProbeIntervalMs: 20,
    fetchImpl: async (input) => {
      const url = new URL(String(input), origin);
      if (url.pathname === '/health') {
        return back ? Response.json({ status: 'ok' }) : new Response(unavailableBody, { status: 404, headers: { 'Content-Type': 'text/html' } });
      }
      if (url.pathname.includes('/send/')) {
        if (!back) return new Response(unavailableBody, { status: 404, headers: { 'Content-Type': 'text/html' } });
        host.sends += 1;
        return Response.json({ event_id: `$p544-${host.sends}` });
      }
      return Response.json({});
    },
  });
  connection.start = async () => {};
  connection.restartWebRtc = async () => {};
  return { connection, host, setBack: () => { back = true; } };
}

// pendingEventOrdering: the web app's own client (client/initMatrix.ts) uses the SDK default, chronological.
function matrixClient(connection, pendingEventOrdering = PendingEventOrdering.Detached) {
  const userId = '@owner:p544';
  const client = createClient({
    baseUrl: origin,
    userId,
    accessToken: 'p544',
    fetchFn: (input, init) => connection.fetch(input, init),
    pendingEventOrdering,
  });
  return { client, userId };
}

test('Host stopped: the send fails, its copy stays as an unsent row with the P390 wording, nothing reaches the Host or is resent', async () => {
  const { connection, host, setBack } = managedHost();
  const { client, userId } = matrixClient(connection);
  const room = new Room(ROOM, client, userId, { pendingEventOrdering: PendingEventOrdering.Detached });
  client.store.storeRoom(room);
  // Twice: the first send meets the Relay's Host-unavailable page, the second is refused by the browser gate.
  for (const text of ['first while stopped', 'second while stopped']) {
    const error = await unsent
      .sendOysterunMatrixMessage(client, ROOM, { msgtype: 'm.text', body: text }, { clientRequestId: `req-${text}` })
      .then(() => null, (reason) => reason);
    assert.ok(error, `the send of "${text}" fails`);
    assert.doesNotMatch(String(error?.message), /^$/);
  }
  const pending = room.getPendingEvents();
  assert.equal(pending.length, 2, 'both messages stay as local copies (not dropped)');
  for (const event of pending) {
    assert.equal(unsent.isOysterunUnsentLocalEcho(event.status), true, `row "${event.getContent().body}" is unsent`);
  }
  assert.equal(unsent.OYSTERUN_UNSENT_MESSAGE_TEXT, 'Message may not have been sent.');
  assert.doesNotMatch(unsent.OYSTERUN_UNSENT_MESSAGE_TEXT, /was not sent|not sent\./);
  assert.equal(host.sends, 0, 'the stopped Host received nothing');
  setBack();
  await connection.waitForPresenceRecovery();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(host.sends, 0, 'nothing is resent automatically after the Host returns');
  assert.equal(room.getPendingEvents().length, 2);
  await connection.close();
  client.stopClient();
});

test('the text goes back only into an empty message box; a newer draft is kept', () => {
  assert.equal(unsent.shouldRestoreOysterunUnsentText('', 'hello'), true);
  assert.equal(unsent.shouldRestoreOysterunUnsentText('  \n', 'hello'), true);
  assert.equal(unsent.shouldRestoreOysterunUnsentText('newer draft', 'hello'), false);
  assert.equal(unsent.shouldRestoreOysterunUnsentText('', '   '), false);
});

test('a Chat reconnect keeps the unsent record (tab session storage), per room', () => {
  unsent.rememberOysterunUnsentMessage(sessionStorage, ROOM, { clientRequestId: 'req-1', text: 'hello' });
  // A remount reads it back from storage, not from memory.
  assert.deepEqual(unsent.readOysterunUnsentMessage(sessionStorage, ROOM), { clientRequestId: 'req-1', text: 'hello' });
  assert.equal(unsent.readOysterunUnsentMessage(sessionStorage, '!other:p544'), null);
  unsent.forgetOysterunUnsentMessage(sessionStorage, ROOM);
  assert.equal(unsent.readOysterunUnsentMessage(sessionStorage, ROOM), null);
  sessionStorage.setItem(`oysterun.unsent_message:${ROOM}`, '{"text":1}');
  assert.throws(() => unsent.readOysterunUnsentMessage(sessionStorage, ROOM), /Malformed/);
  sessionStorage.clear();
});

test('P390 delivery check: the Host event with the same client request ID means delivered; the restored text is removed only if unchanged', () => {
  const record = { clientRequestId: 'req-delivered', text: 'hello there' };
  const committed = (id, requestId) =>
    new MatrixEvent({
      type: 'm.room.message',
      room_id: ROOM,
      sender: '@owner:p544',
      event_id: id,
      content: { msgtype: 'm.text', body: 'hello there', [unsent.OYSTERUN_HOST_CORRELATION_NAMESPACE]: { client_request_id: requestId } },
    });
  assert.equal(unsent.isOysterunUnsentMessageDelivered(record, [committed('$other', 'req-other')]), false);
  assert.equal(unsent.isOysterunUnsentMessageDelivered(record, [committed('~local', 'req-delivered')]), false, 'a local copy is not delivery');
  assert.equal(unsent.isOysterunUnsentMessageDelivered(record, [committed('$host', 'req-delivered')]), true);
  assert.equal(unsent.shouldClearRestoredOysterunText('hello there', record), true);
  assert.equal(unsent.shouldClearRestoredOysterunText('hello there, edited', record), false);
});

// RoomInput's own send handling, taken from its source: what a send does after it succeeds or fails.
const roomInputSource = readFileSync(new URL('../src/app/features/room/RoomInput.tsx', import.meta.url), 'utf8');
const roomInputAst = ts.createSourceFile('RoomInput.tsx', roomInputSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const roomInputParts = new Map();
const collect = (node) => {
  if (ts.isVariableDeclaration(node) && node.initializer && ts.isArrowFunction(node.initializer))
    roomInputParts.set(node.name.getText(roomInputAst), node.initializer.getText(roomInputAst));
  // The plain (not awaited) send: `sendPromise.then(...)...finally(...)`.
  if (ts.isExpressionStatement(node) && node.expression.getText(roomInputAst).startsWith('sendPromise'))
    roomInputParts.set('sendPromiseSettled', node.expression.getText(roomInputAst));
  ts.forEachChild(node, collect);
};
collect(roomInputAst);
const roomInputJs = (name) => {
  const text = roomInputParts.get(name);
  assert.ok(text, `RoomInput has ${name}`);
  return ts.transpileModule(`(${text})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText.replace(/;\s*$/, '');
};

// A message box and the RoomInput send path around the code above: Send takes the box text, empties the box at once
// (resetEditor) and sends; an empty box sends nothing.
function roomInputComposer(client) {
  const box = { text: '' };
  let requests = 0;
  const send = () => {
    const submittedComposerText = box.text;
    if (!submittedComposerText.trim()) return null;
    requests += 1;
    const clientRequestId = `req-composer-${requests}`;
    const sendPromise = unsent.sendOysterunMatrixMessage(client, ROOM, { msgtype: 'm.text', body: submittedComposerText }, { clientRequestId });
    const context = vm.createContext({
      sendPromise,
      submittedComposerText,
      optimisticClientRequestId: clientRequestId,
      pendingToken: { clientRequestId },
      voiceInputCorrelation: undefined,
      roomId: ROOM,
      mx: client,
      editor: {},
      isMarkdown: true,
      sessionStorage,
      console: { error() {} },
      OYSTERUN_HOST_CORRELATION_NAMESPACE: unsent.OYSTERUN_HOST_CORRELATION_NAMESPACE,
      readOysterunUnsentMessage: unsent.readOysterunUnsentMessage,
      forgetOysterunUnsentMessage: unsent.forgetOysterunUnsentMessage,
      rememberOysterunUnsentMessage: unsent.rememberOysterunUnsentMessage,
      shouldRestoreOysterunUnsentText: unsent.shouldRestoreOysterunUnsentText,
      getOysterunComposerPlainText: () => box.text,
      getOysterunMatrixRoomId: () => ROOM,
      Transforms: { insertText: (_editor, text) => { box.text = text + box.text; } },
      Editor: { start: () => null },
      cloneOysterunMsgDraft: (draft) => draft,
      setMsgDraft() {},
      clearMsgDraft() {},
      setRouteCComposerPlainText() {},
      setVoiceInputNotice() {},
      notifyOysterunRouteCOptimisticProviderResponding() {},
      finishRouteCSendPending() {},
    });
    const settled = vm.runInContext(
      `const handleMessageSendAccepted = ${roomInputJs('handleMessageSendAccepted')};
const forgetResentUnsentMessage = ${roomInputJs('forgetResentUnsentMessage')};
const handleMessageSendFailed = ${roomInputJs('handleMessageSendFailed')};
const restoreFailedMessageText = ${roomInputJs('restoreFailedMessageText')};
${roomInputJs('sendPromiseSettled')}`,
      context
    );
    box.text = '';
    return settled.catch(() => undefined);
  };
  return { box, send };
}

test('F1: Send of the restored text empties the message box at once and for good; a second Send in that moment sends nothing', async () => {
  sessionStorage.clear();
  const { connection, host, setBack } = managedHost();
  const { client, userId } = matrixClient(connection, PendingEventOrdering.Chronological);
  const room = new Room(ROOM, client, userId);
  client.store.storeRoom(room);
  const composer = roomInputComposer(client);
  const text = 'resend me once';

  composer.box.text = text;
  await composer.send();
  assert.equal(composer.box.text, text, 'the failed send put its text back');
  assert.notEqual(unsent.readOysterunUnsentMessage(sessionStorage, ROOM), null);
  const unsentRows = () => room.getLiveTimeline().getEvents().filter((event) => event.status === 'not_sent');
  assert.equal(unsentRows().length, 1, 'the unsent row is in the timeline');

  setBack();
  await connection.waitForPresenceRecovery();
  const resend = composer.send();
  assert.equal(composer.box.text, '', 'the box empties at once on Send');
  assert.equal(composer.send(), null, 'a second Send right away has nothing to send');
  await resend;
  assert.equal(composer.box.text, '', 'the box stays empty after the Host accepted the message');
  assert.equal(composer.send(), null, 'a second Send after that still has nothing to send');
  assert.equal(host.sends, 1, 'the Host received the message exactly once');
  assert.equal(unsent.readOysterunUnsentMessage(sessionStorage, ROOM), null, 'the unsent record is forgotten');
  assert.equal(unsentRows().length, 0, 'the earlier unsent copy is removed');
  await connection.close();
  client.stopClient();
  sessionStorage.clear();
});
