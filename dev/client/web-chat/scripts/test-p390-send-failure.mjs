// P390: a chat send answered by the Relay's "Host unavailable" page says the
// request may not have been sent, in both cases that page covers (the Host was
// not reached, or the Host received the send and the connection then dropped).
// A message the Host received appears as sent once its event arrives with the
// sender's transaction ID; an unconfirmed message stays unsent and is never
// resent automatically.
import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.window = {
  location: {
    href: 'https://h-abcdefghijklmnop.tunnel.oysterun.com/app/sessions',
    origin: 'https://h-abcdefghijklmnop.tunnel.oysterun.com',
  },
};
globalThis.document = {
  visibilityState: 'visible',
  addEventListener() {},
  removeEventListener() {},
};
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { onLine: true, connection: { addEventListener() {}, removeEventListener() {} } },
});
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};

const { ManagedHostBrowserConnection } = await import(
  '../../connectivity/managed-host-browser.mjs'
);
const { createClient, EventStatus, MatrixEvent, PendingEventOrdering, Room } = await import(
  'matrix-js-sdk'
);

const managedOrigin = window.location.origin;
const unavailableBody = `<!doctype html><html><head>
<meta name="oysterun-route-state" content="host-unavailable">
</head><body>Host unavailable</body></html>`;
const unavailableResponse = () =>
  new Response(unavailableBody, {
    status: 404,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(unavailableBody)),
    },
  });
const SEND_PATH = '/_matrix/client/v3/rooms/!r%3Ap390/send/m.room.message/txn-p390';

// hostReceivesSend: the Relay forwarded the send and the Host committed it
// before the connection dropped; otherwise the Host never saw it.
function relay({ hostReceivesSend, outageMs = 120 }) {
  const startedAt = Date.now();
  const hostBack = () => Date.now() - startedAt >= outageMs;
  const host = { sends: 0, relayedSends: 0 };
  const connection = new ManagedHostBrowserConnection({
    origin: managedOrigin,
    presenceHealthRecoveryDelaysMs: [1],
    managedUrlProbeIntervalMs: 30,
    fetchImpl: async (input, init = {}) => {
      const url = new URL(String(input), managedOrigin);
      if (url.pathname === '/health') {
        return hostBack() ? Response.json({ status: 'ok' }) : unavailableResponse();
      }
      if (url.pathname.includes('/send/')) {
        host.relayedSends += 1;
        if (hostBack()) {
          host.sends += 1;
          return Response.json({ event_id: '$p390' });
        }
        if (hostReceivesSend) host.sends += 1;
        return unavailableResponse();
      }
      return Response.json({ status: 'ok' });
    },
  });
  connection.start = async () => {};
  connection.restartWebRtc = async () => {};
  return { connection, host };
}

const send = (connection) =>
  connection
    .fetch(SEND_PATH, { method: 'PUT', body: JSON.stringify({ msgtype: 'm.text', body: 'hi' }) })
    .then(
      () => null,
      (error) => error,
    );

for (const hostReceivesSend of [false, true]) {
  const name = hostReceivesSend ? 'Host received the send, then the connection dropped' : 'Host not reached';
  test(`${name}: the error says the send may not have been sent and it is never replayed`, async () => {
    const { connection, host } = relay({ hostReceivesSend });
    const error = await send(connection);
    assert.equal(error?.code, 'managed_host_unavailable');
    assert.match(error.message, /may not have been sent/);
    assert.doesNotMatch(error.message, /was not sent/);
    assert.equal(host.sends, hostReceivesSend ? 1 : 0);
    await connection.waitForPresenceRecovery();
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(connection.status().managed_host_unavailable, false);
    assert.equal(host.relayedSends, 1, 'not replayed after recovery');
    await connection.close();
  });
}

test('a send the gate refuses in the browser still says it was not sent', async () => {
  const { connection, host } = relay({ hostReceivesSend: false, outageMs: 60_000 });
  await send(connection);
  assert.equal(connection.status().managed_host_unavailable, true);
  const refused = await send(connection);
  assert.equal(refused?.code, 'managed_host_unavailable');
  assert.match(refused.message, /the request was not sent/);
  assert.equal(host.relayedSends, 1, 'the refused send never left the browser');
  await connection.close();
});

// The Matrix client's view after recovery, with the event shape the Host sends
// (routec-matrix-storage-adapter.mjs: unsigned.transaction_id = the send's txn).
function unsentLocalEcho() {
  const userId = '@owner:p390';
  const client = createClient({ baseUrl: managedOrigin, userId, accessToken: 'p390' });
  const room = new Room('!r:p390', client, userId, {
    pendingEventOrdering: PendingEventOrdering.Detached,
  });
  const local = new MatrixEvent({
    type: 'm.room.message',
    room_id: room.roomId,
    sender: userId,
    content: { msgtype: 'm.text', body: 'hi' },
    event_id: '~!r:p390:txn-p390',
  });
  local.setTxnId('txn-p390');
  local.setStatus(EventStatus.SENDING);
  room.addPendingEvent(local, 'txn-p390');
  room.updatePendingEvent(local, EventStatus.NOT_SENT);
  return { room, local, userId };
}

test('Host received it: the arrived event replaces the unsent copy, shown once as sent', async () => {
  const { room, local, userId } = unsentLocalEcho();
  assert.equal(local.status, EventStatus.NOT_SENT);
  const arrived = new MatrixEvent({
    type: 'm.room.message',
    room_id: room.roomId,
    sender: userId,
    content: { msgtype: 'm.text', body: 'hi' },
    event_id: '$p390',
    origin_server_ts: Date.now(),
    unsigned: { transaction_id: 'txn-p390' },
  });
  await room.addLiveEvents([arrived], { addToState: false });
  assert.equal(local.status, null, 'no longer unsent');
  assert.equal(local.getId(), '$p390');
  assert.equal(room.getPendingEvents().length, 0, 'nothing left to resend');
  const bodies = room.getLiveTimeline().getEvents().map((event) => event.getContent().body);
  assert.deepEqual(bodies, ['hi'], 'shown exactly once');
});

test('Host not reached: the copy stays unsent and nothing resends it', async () => {
  const { room, local } = unsentLocalEcho();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(local.status, EventStatus.NOT_SENT);
  assert.equal(room.getPendingEvents().length, 1);
  assert.equal(room.getLiveTimeline().getEvents().length, 0);
});
