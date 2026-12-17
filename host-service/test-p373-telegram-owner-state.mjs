// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DesiredOpenSessionStateOwner } from "./desired-open-session-state.mjs";

test("P373 additive ownership writes preserve legacy shape, redact, and keep other restoring owners", () => {
  const root = mkdtempSync(join(tmpdir(), "p373-state-"));
  try {
    const store = new DesiredOpenSessionStateOwner({
      configDir: root,
      stackName: "p373",
    });
    const record = (id) => ({
      session_id: id,
      session_name: id,
      agent_id: id,
      agent_folder: root,
      provider: "debug-fixture",
    });
    store.upsert(record("a"));
    const old = readFileSync(store.path, "utf8");
    assert.equal(store.read().state.telegram, undefined);
    assert.equal(readFileSync(store.path, "utf8"), old);
    const snapshot = (id, status = "active") => ({
      schema: "test",
      owners: [
        {
          session_id: id,
          ownership_status: status,
          adapter_kind: "mock",
          bot_token: "must-not-persist",
          allowed_users: ["private"],
        },
      ],
    });
    store.setTelegramOwnership(snapshot("a"), "a");
    store.setTelegramOwnership(snapshot("b", "pending"), "b");
    store.upsert(record("b"));
    store.upsert({ ...record("a"), session_name: "renamed" });
    assert.deepEqual(
      store.read().state.telegram.owners.map((r) => r.session_id),
      ["a", "b"]
    );
    assert.equal(
      readFileSync(store.path, "utf8").includes("must-not-persist"),
      false
    );
    store.setTelegramOwnership(snapshot("a"), "a");
    assert.equal(
      store.read().state.telegram.owners.find((r) => r.session_id === "b")
        .ownership_status,
      "pending"
    );
    store.setTelegramOwnership({ schema: "test", owners: [] }, "a");
    assert.deepEqual(
      store.read().state.telegram.owners.map((r) => r.session_id),
      ["b"]
    );
    store.remove("a");
    assert.equal(store.read().state.telegram.owners.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Execute the production selector, including the gate-closed branch. No network adapter is called.
test("P373 first-start selection remains debug gated and never falls back to real when mock is configured", async () => {
  const source = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const selector = source
    .slice(
      source.indexOf("  selectAdapter: ({ session, defaultAdapter }) =>"),
      source.indexOf(
        "  getSession: (sessionId) => sessionManager.getSession(sessionId)",
        source.indexOf("const telegramBridgeManager")
      )
    )
    .replace(/^  selectAdapter: /, "")
    .trim()
    .replace(/,$/, "");
  const create = new Function(
    "telegramMockRuntimeSessionIds",
    "readConfig",
    "isTelegramMockRuntimeDebugGateOpen",
    "getOrCreateTelegramMockAdapter",
    "telegramMockDebugGateClosedAdapter",
    "return (" + selector + ");"
  );
  const real = { kind: "real" },
    mock = { kind: "mock" },
    closed = { kind: "closed" };
  for (const gate of [false, true])
    for (const enabled of [false, true]) {
      const select = create(
        new Set(),
        () => ({ debug_telegram_mock_enabled: enabled }),
        () => gate,
        () => mock,
        closed
      );
      assert.equal(
        select({ session: { id: "new-session" }, defaultAdapter: real }),
        enabled ? (gate ? mock : closed) : real
      );
    }
  const bound = create(
    new Set(["existing"]),
    () => ({}),
    () => false,
    () => mock,
    closed
  );
  assert.equal(
    bound({ session: { id: "existing" }, defaultAdapter: real }),
    closed
  );
});

test("P373 pending startup and release are persisted before asynchronous identity completes", async () => {
  const { createTelegramBridgeManager } = await import("./telegram-bridge.mjs");
  const root = mkdtempSync(join(tmpdir(), "p373-pending-"));
  let resolveIdentity;
  const identity = new Promise((resolve) => {
    resolveIdentity = resolve;
  });
  const store = new DesiredOpenSessionStateOwner({
    configDir: root,
    stackName: "p373",
  });
  const session = {
    id: "pending",
    cwd: root,
    alive: true,
    telegramConfig: { enabled: true, botToken: "fake", allowedUsers: ["."] },
  };
  const manager = createTelegramBridgeManager({
    adapter: { kind: "mock", getBotIdentity: () => identity },
    getSession: () => session,
    commitMatrixUserMessage: async () => {
      throw Error("unexpected inbound");
    },
    deliverMatrixUserEvent: async () => {
      throw Error("unexpected delivery");
    },
    getBinding: () => ({
      matrix_room_id: "!pending:test",
      host_session_id: "pending",
    }),
    readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
    autoStartPolling: false,
    onOwnershipChange: (snapshot, id) =>
      store.setTelegramOwnership(snapshot, id),
    logger: { info() {}, warn() {}, log() {} },
  });
  try {
    const start = manager.ensureSession(session, "test");
    assert.equal(
      store.read().state.telegram.owners[0].ownership_status,
      "pending"
    );
    manager.stopSession(session.id, "user_stop");
    assert.deepEqual(store.read().state.telegram.owners, []);
    resolveIdentity({ id: "fake", username: "fake" });
    await assert.rejects(start, /ownership claim was lost/);
    assert.deepEqual(store.read().state.telegram.owners, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
