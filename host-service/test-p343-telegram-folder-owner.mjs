// P343: a Session whose folder's Telegram is used by another live Session gets no Chat reminder (that is not a
// listener failure), and its Session row names the owner while it is blocked. When the owner turns Telegram off or
// stops, the row changes, so an open Profile re-reads and shows Telegram off and editable. The bot-used-in-another-
// folder case keeps its existing reminder. Ownership rules (P080) are unchanged.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TelegramMockAdapter } from "./telegram-adapter.mjs";
import { createTelegramBridgeManager } from "./telegram-bridge.mjs";
import { SessionCollectionService } from "./session-collection-service.mjs";
import { restorePersistedTelegramSession } from "./restart-restore-state.mjs";

const root = mkdtempSync(join(tmpdir(), "p343-telegram-folder-owner-"));
const folder = join(root, "shared-folder");
const otherFolder = join(root, "other-folder");
mkdirSync(folder, { recursive: true });
mkdirSync(otherFolder, { recursive: true });

const config = (token) => ({ enabled: true, sendToolMessages: false, botToken: token, allowedUsers: ["."] });

function harness(sessions, { listPeers = false } = {}) {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const adapters = new Map(sessions.map((session) => [session.id, new TelegramMockAdapter()]));
  const ownerChanges = [];
  const failureChanges = [];
  const manager = createTelegramBridgeManager({
    adapter: adapters.values().next().value,
    selectAdapter: ({ session }) => adapters.get(session.id),
    autoStartPolling: false,
    onStartFailureChange: (sessionId) => failureChanges.push(sessionId),
    onFolderOwnerChange: (sessionId) => ownerChanges.push(sessionId),
    getSession: (sessionId) => byId.get(sessionId) || null,
    ...(listPeers ? { listSessionIds: () => [...byId.keys()] } : {}),
    getBinding: (sessionId) => ({
      host_session_id: sessionId,
      host_agent_id: byId.get(sessionId)?.agentId,
      matrix_room_id: `!${sessionId}:oysterun.local`,
      matrix_user_id: `@${sessionId}:oysterun.local`,
    }),
    readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
    readTranscriptMessagesAfter: async ({ afterSeq }) => ({
      messages: [],
      sync: { next_after_seq: Number(afterSeq || 0), latest_seq: Number(afterSeq || 0), has_more: false },
    }),
    commitMatrixUserMessage: async ({ session, text }) => ({
      event_id: `$${session.id}-1`,
      txn_id: `${session.id}-1`,
      matrix_user_id: `@${session.id}:oysterun.local`,
      provider_text: text,
    }),
    deliverMatrixUserEvent: async () => ({ status: "delivered" }),
    logger: { log() {}, info() {}, warn() {} },
  });
  return { manager, ownerChanges, failureChanges, adapters };
}

try {
  // Same folder: A uses Telegram, B is blocked by the folder rule.
  {
    const a = { id: "p343-a", agentId: "agent-a", cwd: folder, alive: true, telegramConfig: config("p343-token-a") };
    const b = { id: "p343-b", agentId: "agent-b", cwd: folder, alive: true, telegramConfig: config("p343-token-b") };
    const { manager, ownerChanges, failureChanges } = harness([a, b]);
    assert.equal((await manager.ensureSession(a, "p343_owner_start")).status, "telegram_listener_started");
    const blocked = await manager.ensureSession(b, "p343_sibling_start");
    assert.equal(blocked.reason, "agent_folder_owned_by_another_session");
    assert.equal(blocked.owner_session_id, a.id);

    // Requirement 1: no Chat reminder input, no start failure for B.
    assert.equal(manager.listenerAlert(b.id), null);
    assert.equal(manager.runtimeStatus(b.id).start_failure, null);
    assert.equal(failureChanges.includes(b.id), false);
    // The Profile still sees the owner; the Session row names it.
    assert.equal(manager.runtimeStatus(b.id).disabled_reason, "agent_folder_owned_by_another_session");
    assert.equal(manager.runtimeStatus(b.id).owner_session_id, a.id);
    assert.equal(manager.folderOwnerSessionId(b.id), a.id);
    assert.equal(manager.folderOwnerSessionId(a.id), null);
    assert.deepEqual(ownerChanges, [b.id]);
    assert.deepEqual(manager.sessionsBlockedByFolderOwner(a.id), [b.id]);
    assert.deepEqual(manager.sessionsBlockedByFolderOwner(b.id), []);

    // Requirement 3: the owner turns Telegram off (its listener stops) -> B released and its row change signalled.
    manager.stopSession(a.id, "telegram_disabled");
    assert.equal(manager.folderOwnerSessionId(b.id), null);
    assert.equal(manager.runtimeStatus(b.id).disabled, undefined);
    assert.deepEqual(manager.sessionsBlockedByFolderOwner(a.id), []);
    assert.equal(manager.listenerAlert(b.id), null);
    assert.deepEqual(ownerChanges, [b.id, b.id]);
    // P080 unchanged: B is not started by the release; an explicit start of B now owns the folder.
    assert.equal(manager.listeners.has(b.id), false);
    assert.equal((await manager.ensureSession(b, "p343_sibling_takeover")).status, "telegram_listener_started");
    manager.stopSession(b.id, "p343_cleanup");
  }

  // Reverse case (Owner check 2026-10-21): A turned Telegram off, then B in the same folder turned it on. A is not
  // trying Telegram itself, yet its Profile must show the folder's Telegram locked and naming B, without a reload;
  // when B turns it off, A is editable again with its own value. Display only: A claims and starts nothing.
  {
    const off = (token) => ({ ...config(token), enabled: false });
    const a = { id: "p343-rev-a", agentId: "agent-a", cwd: folder, alive: true, telegramConfig: config("p343-rev-token") };
    const b = { id: "p343-rev-b", agentId: "agent-b", cwd: folder, alive: true, telegramConfig: config("p343-rev-token") };
    const { manager, ownerChanges } = harness([a, b], { listPeers: true });
    // Steps 1-4: A uses Telegram; B (started with the folder setting) is blocked and names A.
    assert.equal((await manager.ensureSession(a, "p343_rev_owner")).status, "telegram_listener_started");
    assert.equal((await manager.ensureSession(b, "p343_rev_sibling")).reason, "agent_folder_owned_by_another_session");
    assert.equal(manager.folderOwnerSessionId(b.id), a.id);
    // Step 5: A turns Telegram off; B is released and follows the folder's saved setting (off).
    a.telegramConfig = off("p343-rev-token");
    manager.stopSession(a.id, "telegram_disabled");
    b.telegramConfig = off("p343-rev-token");
    assert.equal(manager.folderOwnerSessionId(b.id), null);
    assert.equal(manager.folderOwnerSessionId(a.id), null);
    assert.equal(manager.runtimeStatus(a.id).status, "telegram_listener_inactive");
    // The reverse: B turns Telegram on and owns the folder; A (off) is told, and names B.
    ownerChanges.length = 0;
    b.telegramConfig = config("p343-rev-token");
    assert.equal((await manager.ensureSession(b, "p343_rev_b_on")).status, "telegram_listener_started");
    assert.ok(ownerChanges.includes(a.id), "A's row changes when B becomes the folder owner (no reload)");
    const aStatus = manager.runtimeStatus(a.id);
    assert.equal(aStatus.disabled, true);
    assert.equal(aStatus.disabled_reason, "agent_folder_owned_by_another_session");
    assert.equal(aStatus.owner_session_id, b.id);
    assert.equal(aStatus.display_only, true);
    assert.equal(aStatus.start_failure, null);
    assert.equal(manager.folderOwnerSessionId(a.id), b.id);
    assert.equal(manager.listenerAlert(a.id), null, "no Chat reminder for A");
    assert.equal(manager.listeners.has(a.id), false, "A claims and starts nothing");
    assert.equal(manager.ownershipClaims.has(a.id), false);
    assert.equal(manager.runtimeStatus(b.id).status, "telegram_listener_active");
    // B turns Telegram off: A is released (its row changes again) and is editable with its own value.
    ownerChanges.length = 0;
    b.telegramConfig = off("p343-rev-token");
    manager.stopSession(b.id, "telegram_disabled");
    assert.ok(ownerChanges.includes(a.id), "A's row changes when the folder owner leaves");
    assert.equal(manager.folderOwnerSessionId(a.id), null);
    assert.equal(manager.runtimeStatus(a.id).status, "telegram_listener_inactive");
    // P080 unchanged: if A turns Telegram on while B owns it, A is blocked by the existing start path.
    b.telegramConfig = config("p343-rev-token");
    await manager.ensureSession(b, "p343_rev_b_on_again");
    a.telegramConfig = config("p343-rev-token");
    const blockedA = await manager.ensureSession(a, "p343_rev_a_on");
    assert.equal(blockedA.reason, "agent_folder_owned_by_another_session");
    assert.equal(blockedA.owner_session_id, b.id);
    assert.equal(manager.runtimeStatus(a.id).display_only, undefined, "a real block, not the display-only one");
    manager.stopSession(b.id, "p343_cleanup");
    manager.stopSession(a.id, "p343_cleanup");
  }

  // Case Design (P362) follow-up. Each case starts from fresh Sessions in the shared folder; a Session whose own value is
  // off is never started (it shows the owner through the display-only status).
  const off = (token) => ({ ...config(token), enabled: false });
  const pair = (tag, aConfig, bConfig) => [
    { id: `p343-${tag}-a`, agentId: "agent-a", cwd: folder, alive: true, telegramConfig: aConfig },
    { id: `p343-${tag}-b`, agentId: "agent-b", cwd: folder, alive: true, telegramConfig: bConfig },
  ];
  const lockedBy = (manager, sessionId, ownerId) => {
    const status = manager.runtimeStatus(sessionId);
    assert.equal(status.disabled, true, `${sessionId} locked`);
    assert.equal(status.disabled_reason, "agent_folder_owned_by_another_session");
    assert.equal(status.owner_session_id, ownerId);
    assert.equal(manager.folderOwnerSessionId(sessionId), ownerId);
  };
  const unlocked = (manager, sessionId) => {
    assert.equal(manager.runtimeStatus(sessionId).status, "telegram_listener_inactive", `${sessionId} unlocked`);
    assert.equal(manager.folderOwnerSessionId(sessionId), null);
  };

  // U-STOP: the owner's Session is stopped (session.exit -> stopSession("session_exit")) instead of turning Telegram
  // off: the peer's row changes and it is unlocked.
  {
    const [a, b] = pair("ustop", off("p343-ustop-token"), config("p343-ustop-token"));
    const { manager, ownerChanges } = harness([a, b], { listPeers: true });
    await manager.ensureSession(b, "p343_ustop_b_on");
    lockedBy(manager, a.id, b.id);
    ownerChanges.length = 0;
    manager.stopSession(b.id, "session_exit");
    assert.ok(ownerChanges.includes(a.id), "A's row changes when the owner's Session stops");
    unlocked(manager, a.id);
  }

  // U-REP: the owner A turns Telegram on, off, on with the same B watching (B's own value follows the folder: off).
  {
    const [a, b] = pair("urep", config("p343-urep-token"), off("p343-urep-token"));
    const { manager, ownerChanges } = harness([a, b], { listPeers: true });
    for (const cycle of [1, 2]) {
      ownerChanges.length = 0;
      a.telegramConfig = config("p343-urep-token");
      assert.equal((await manager.ensureSession(a, `p343_urep_on_${cycle}`)).status, "telegram_listener_started");
      assert.ok(ownerChanges.includes(b.id), `cycle ${cycle}: B's row changes when A turns on`);
      lockedBy(manager, b.id, a.id);
      ownerChanges.length = 0;
      a.telegramConfig = off("p343-urep-token");
      manager.stopSession(a.id, "telegram_disabled");
      assert.ok(ownerChanges.includes(b.id), `cycle ${cycle}: B's row changes when A turns off`);
      unlocked(manager, b.id);
    }
  }

  // U-3S: three Sessions in one folder: both peers of the owner are locked and notified, and both are released.
  {
    const [a, b] = pair("u3s", off("p343-u3s-token"), config("p343-u3s-token"));
    const c = { id: "p343-u3s-c", agentId: "agent-c", cwd: folder, alive: true, telegramConfig: off("p343-u3s-token") };
    const { manager, ownerChanges } = harness([a, b, c], { listPeers: true });
    await manager.ensureSession(b, "p343_u3s_b_on");
    assert.ok(ownerChanges.includes(a.id) && ownerChanges.includes(c.id), "every peer's row changes");
    lockedBy(manager, a.id, b.id);
    lockedBy(manager, c.id, b.id);
    ownerChanges.length = 0;
    manager.stopSession(b.id, "telegram_disabled");
    assert.ok(ownerChanges.includes(a.id) && ownerChanges.includes(c.id), "every peer's row changes on release");
    unlocked(manager, a.id);
    unlocked(manager, c.id);
  }

  // U-FAIL: the owner's start fails after its claim was recorded (the getMe failure and the poll-conflict release):
  // a peer that saw the pending owner gets a row change and is unlocked. Ownership rules (P080) are unchanged.
  for (const failure of ["get_me", "poll_conflict"]) {
    const [a, b] = pair(`ufail-${failure}`, off("p343-ufail-token"), config("p343-ufail-token"));
    const { manager, ownerChanges, adapters } = harness([a, b], { listPeers: true });
    const adapterB = adapters.get(b.id);
    let rejectStart;
    const blocked = new Promise((resolve, reject) => { rejectStart = reject; });
    if (failure === "get_me") {
      adapterB.getBotIdentity = () => blocked;
    } else {
      adapterB.getUpdates = () => blocked;
    }
    const start = manager.ensureSession(b, `p343_ufail_${failure}`);
    for (let i = 0; i < 20 && manager.folderOwnerSessionId(a.id) !== b.id; i += 1) await new Promise((r) => setImmediate(r));
    lockedBy(manager, a.id, b.id);  // the pending owner
    ownerChanges.length = 0;
    rejectStart(new Error(failure === "get_me" ? "Unauthorized (401)" : "Conflict: terminated by other getUpdates request"));
    if (failure === "get_me") {
      await assert.rejects(start);
    } else {
      assert.equal((await start).status, "telegram_listener_conflict");
    }
    assert.ok(ownerChanges.includes(a.id), `${failure}: A's row changes when the pending owner's start fails`);
    unlocked(manager, a.id);
    manager.stopSession(b.id, "p343_cleanup");
  }

  // U-RST: Host restart restore with the owner record: the prior owner B is restored first and listens; the peer A,
  // whose folder value is on, is blocked naming B (the existing start path), and A's row changed when B took the folder.
  {
    const [a, b] = pair("urst", config("p343-urst-token"), config("p343-urst-token"));
    const { manager, ownerChanges } = harness([a, b], { listPeers: true });
    const restore = (session, ownedBeforeRestart) => restorePersistedTelegramSession({
      session,
      reason: "host_restart_restore",
      ownedBeforeRestart,
      resolveConfig: () => ({ layers: { persisted: config("p343-urst-token") } }),
      buildConfig: (layers) => layers.persisted,
      refreshSession: (candidate, reason) => manager.ensureSession(candidate, reason),
    });
    assert.equal((await restore(b, true)).listening, true, "the prior owner listens again");
    assert.ok(ownerChanges.includes(a.id), "A's row changes when the restored owner takes the folder");
    lockedBy(manager, a.id, b.id);
    const restoredA = await restore(a, false);
    assert.equal(restoredA.listening, false);
    lockedBy(manager, a.id, b.id);
    assert.equal(manager.runtimeStatus(a.id).display_only, undefined, "A's folder value is on: the real block");
    manager.stopSession(b.id, "p343_cleanup");
    manager.stopSession(a.id, "p343_cleanup");
  }

  // A Session in another folder never shows this folder's owner.
  {
    const a = { id: "p343-iso-a", agentId: "agent-a", cwd: folder, alive: true, telegramConfig: config("p343-iso-token") };
    const c = { id: "p343-iso-c", agentId: "agent-c", cwd: otherFolder, alive: true,
      telegramConfig: { ...config("p343-iso-token-c"), enabled: false } };
    const { manager, ownerChanges } = harness([a, c], { listPeers: true });
    await manager.ensureSession(a, "p343_iso_owner");
    assert.equal(manager.folderOwnerSessionId(c.id), null);
    assert.equal(manager.runtimeStatus(c.id).status, "telegram_listener_inactive");
    assert.equal(ownerChanges.includes(c.id), false);
    manager.stopSession(a.id, "p343_cleanup");
  }

  // Same bot in another folder: the existing bot_in_use reminder stays (out of P343 scope).
  {
    const a = { id: "p343-bot-a", agentId: "agent-a", cwd: folder, alive: true, telegramConfig: config("p343-shared-bot") };
    const c = { id: "p343-bot-c", agentId: "agent-c", cwd: otherFolder, alive: true, telegramConfig: config("p343-shared-bot") };
    const { manager, ownerChanges } = harness([a, c]);
    await manager.ensureSession(a, "p343_bot_owner");
    const blocked = await manager.ensureSession(c, "p343_bot_sibling");
    assert.equal(blocked.reason, "bot_identity_owned_by_another_session");
    assert.equal(manager.listenerAlert(c.id)?.reason_class, "bot_in_use");
    assert.equal(manager.folderOwnerSessionId(c.id), null);
    assert.deepEqual(ownerChanges, []);
    manager.stopSession(a.id, "p343_cleanup");
  }

  // The Session collection carries the owner on running rows only, and a change of it is a row change (event).
  {
    const row = (id, owner) => ({
      kind: "running", session_id: id, agent_id: `agent-${id}`, session_name: id, tags: [], agent_folder: folder,
      runtime: "codex", model: "m", started_at: "2026-10-20T00:00:00.000Z", last_active_at: "2026-10-20T00:00:00.000Z",
      running: true, resume_supported: false, resume_unavailable_reason: null, telegram_folder_owner_session_id: owner,
    });
    let rows = [row("p343-a", null), row("p343-b", "p343-a")];
    const service = new SessionCollectionService({ readRows: () => rows, collectionId: "p343-fixture" });
    const events = [];
    service.subscribe((event) => events.push(event));
    service.reconcile({ changeKinds: ["create"] });
    const snapshot = Object.fromEntries(service.snapshot({ view: "all" }).rows.map((r) => [r.session_id, r]));
    assert.equal(snapshot["p343-b"].telegram_folder_owner_session_id, "p343-a");
    assert.equal(snapshot["p343-a"].telegram_folder_owner_session_id, null);
    rows = [row("p343-a", null), row("p343-b", null)];
    const changed = service.reconcile({ changeKinds: ["telegram_listener"], affectedSessionIds: ["p343-b"] });
    assert.ok(changed, "releasing the owner is a collection change");
    assert.deepEqual(changed.affected_session_ids, ["p343-b"]);
    assert.deepEqual(changed.change_kinds, ["telegram_listener"]);
    const historyRow = { ...row("p343-h", "p343-a"), kind: "history", running: false, resume_supported: true };
    rows = [...rows, historyRow];
    service.reconcile({ changeKinds: ["create"] });
    const history = service.snapshot({ view: "all" }).rows.find((r) => r.session_id === "p343-h");
    assert.equal(history.telegram_folder_owner_session_id, null);
    assert.equal(events.length, 3);
  }
  // Host wiring: the row field, the change callback, and on the owner's folder save the blocked Sessions re-read
  // the folder Telegram setting before the owner's listener refresh.
  {
    const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
    assert.match(server, /telegram_folder_owner_session_id: telegramBridgeManager\.folderOwnerSessionId\(row\.session_id\)/);
    assert.match(server, /onFolderOwnerChange: \(sessionId\) =>\s*commitSessionCollectionChange\(\["telegram_listener"\], \[sessionId\]\)/);
    assert.match(server, /listSessionIds: \(\) => sessionManager\.list\(\)\.map\(\(entry\) => entry\.sessionId\)/);
    const save = server.indexOf("telegramBridgeManager.sessionsBlockedByFolderOwner(session.id)");
    assert.ok(save > 0, "owner save re-reads blocked Sessions");
    const refresh = server.indexOf('"session_profile_config_persisted"', save);
    assert.ok(refresh > save && refresh - save < 900, "before the owner's listener refresh");
    assert.match(server.slice(save, refresh), /blocked\.telegramConfig = buildResolvedSessionTelegramConfig\(\s*resolveAgentRuntimeConfig\(blocked\.cwd\)\.layers/);
  }
  console.log("PASS P343 folder Telegram owner: no reminder, row names the owner, release signalled, bot case unchanged");
} finally {
  rmSync(root, { recursive: true, force: true });
}
