// Telegram poll stop (ROUND_20261017, Owner choice A): turning Telegram off or stopping the Session ends the
// listener's waiting long poll at once, and an update that this poll still returns is not handled: it is not
// committed to the Chat, the provider gets nothing, and nothing is sent to Telegram. The update is not acknowledged,
// so Telegram delivers it again when Telegram is turned on (decision (a)). A restarted listener receives updates.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TelegramMockAdapter } from "./telegram-adapter.mjs";
import { createTelegramBridgeManager } from "./telegram-bridge.mjs";

const folder = mkdtempSync(join(tmpdir(), "telegram-poll-stop-"));
const config = () => ({ enabled: true, sendToolMessages: false, botToken: "poll-stop-made-up-token", allowedUsers: ["."] });
const session = { id: "poll-stop-a", agentId: "agent-a", cwd: folder, alive: true, telegramConfig: config() };
const adapter = new TelegramMockAdapter();
const commits = [];
const deliveries = [];
const manager = createTelegramBridgeManager({
  adapter,
  autoStartPolling: false,
  getSession: () => session,
  getBinding: (sessionId) => ({
    host_session_id: sessionId, host_agent_id: session.agentId,
    matrix_room_id: `!${sessionId}:oysterun.local`, matrix_user_id: `@${sessionId}:oysterun.local`,
  }),
  readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
  readTranscriptMessagesAfter: async ({ afterSeq }) => ({
    messages: [], sync: { next_after_seq: Number(afterSeq || 0), latest_seq: Number(afterSeq || 0), has_more: false },
  }),
  commitMatrixUserMessage: async ({ text, clientRequestId }) => {
    commits.push(text);
    return { event_id: `$poll-stop-${commits.length}`, txn_id: `txn-${clientRequestId}`, matrix_user_id: "@poll-stop:oysterun.local" };
  },
  deliverMatrixUserEvent: async (payload) => {
    deliveries.push(payload);
    return { delivered: true };
  },
  logger: { log() {}, info() {}, warn() {} },
});
const telegramUpdate = (updateId, text) => ({
  update_id: updateId,
  message: { message_id: updateId, date: 1, text, chat: { id: 4242, type: "private" }, from: { id: 4243, is_bot: false } },
});
const outbound = () => adapter.getSentMessages().length;

try {
  assert.equal((await manager.ensureSession(session, "poll_stop_on")).status, "telegram_listener_started");
  const listener = manager.listeners.get(session.id);
  const offsetBefore = listener.updateOffset;

  // The listener's long poll is waiting when Telegram is turned off.
  const originalGetUpdates = adapter.getUpdates.bind(adapter);
  let release;
  let pollArgs;
  adapter.getUpdates = (args) => {
    pollArgs = args;
    return new Promise((resolve) => { release = resolve; });
  };
  const poll = manager.pollSession(session.id, { timeoutSeconds: 25 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(pollArgs?.signal, "the long poll carries the listener's abort signal");
  assert.equal(pollArgs.signal.aborted, false);
  const sentBefore = outbound();
  session.telegramConfig = { ...config(), enabled: false };
  manager.stopSession(session.id, "telegram_disabled");
  assert.equal(pollArgs.signal.aborted, true, "the stop ends the waiting poll at once");

  // The waiting poll still returns the Owner's message: it is not handled.
  release([telegramUpdate(offsetBefore + 1, "hello after off")]);
  const result = await poll;
  assert.equal(result.status, "telegram_listener_stopped");
  assert.equal(result.processed, 0);
  assert.deepEqual(commits, [], "not committed to the Chat");
  assert.deepEqual(deliveries, [], "the provider gets nothing");
  assert.equal(outbound(), sentBefore, "nothing is sent to Telegram");
  assert.equal(listener.updateOffset, offsetBefore, "the update is not acknowledged (Telegram delivers it again)");

  // Telegram turned on again: the restarted listener receives the redelivered message and the next one.
  adapter.getUpdates = originalGetUpdates;
  session.telegramConfig = config();
  assert.equal((await manager.ensureSession(session, "poll_stop_on_again")).status, "telegram_listener_started");
  const restarted = manager.listeners.get(session.id);
  assert.notEqual(restarted, listener);
  assert.notEqual(restarted.pollAbort, listener.pollAbort, "a new listener has its own abort signal");
  adapter.queueMessage({ updateId: restarted.updateOffset, chatId: "4242", text: "hello after off", fromId: "4243" });
  adapter.queueMessage({ updateId: restarted.updateOffset + 1, chatId: "4242", text: "next hello", fromId: "4243" });
  const again = await manager.pollSession(session.id, { timeoutSeconds: 0 });
  assert.equal(again.status, "telegram_poll_complete");
  assert.equal(again.processed, 2);
  assert.deepEqual(commits, ["hello after off", "next hello"]);
  assert.equal(deliveries.length, 2);

  // The real adapter rejects an aborted request: the stopped listener's poll ends quietly (no poll failure).
  adapter.getUpdates = ({ signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" })));
  });
  const aborted = manager.pollSession(session.id, { timeoutSeconds: 25 });
  await new Promise((resolve) => setImmediate(resolve));
  manager.stopSession(session.id, "session_exit");
  assert.equal((await aborted).status, "telegram_listener_stopped");
  assert.equal(commits.length, 2);
  console.log("PASS Telegram poll stop: the waiting poll is aborted, a late update is not handled, a restart receives");
} finally {
  rmSync(folder, { recursive: true, force: true });
}
