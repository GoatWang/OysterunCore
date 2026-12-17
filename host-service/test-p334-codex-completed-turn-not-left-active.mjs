import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P334: a Codex root turn that Codex already reported completed must not stay
// active because of when stdout was read, and an Interrupt that Codex answers
// with "no active turn" must not keep blocking the queued messages. Based on
// the Codex Restart Model RCA repro B1/B2: the real SessionManager and
// CodexAppServerAdapter against a fake `codex app-server` whose stdout framing
// is controlled per turn.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "p334-codex-turn-"));
process.env.OYSTERUN_CONFIG_DIR = join(root, "config");
mkdirSync(process.env.OYSTERUN_CONFIG_DIR, { recursive: true });
const agentFolder = join(root, "agent");
mkdirSync(agentFolder, { recursive: true });
test.after(() => rmSync(root, { recursive: true, force: true }));

const { CodexAppServerAdapter } = await import("./adapters/codex-app-server-adapter.mjs");
const { SessionManager } = await import("./session-manager.mjs");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Fake `codex app-server`. `state.turnMode` frames the next turn's output:
//   "separate":  response, turn/started, turn/completed in separate chunks;
//   "coalesced": all three in ONE chunk (a Host event loop behind by the turn length);
//   "response_late": turn/started and turn/completed first, the response in a later chunk;
//   "running":   response and turn/started; the turn runs until interrupted;
//   "lost_completion": the turn ends inside Codex but turn/completed never reaches the Host.
function fakeCodex({ log, state }) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.pid = 4334;
  const line = (message) => `${JSON.stringify(message)}\n`;
  const emitChunk = (text) => proc.stdout.emit("data", Buffer.from(text));
  proc.stdin = {
    writable: true,
    write(chunk) {
      for (const raw of String(chunk).split("\n").filter(Boolean)) {
        const request = JSON.parse(raw);
        if (!("id" in request) || !request.method) continue;
        log.push({ id: request.id, method: request.method, params: request.params });
        setTimeout(() => {
          if (request.method === "thread/start") {
            emitChunk(line({ id: request.id, result: { thread: { id: "thread-1" } } }));
          } else if (request.method === "turn/start") {
            const threadId = request.params?.threadId;
            const turnId = `turn-${++state.turnSeq}`;
            const response = line({ id: request.id, result: { turn: { id: turnId, status: "inProgress" } } });
            const started = line({ method: "turn/started", params: { threadId, turn: { id: turnId, status: "inProgress" } } });
            const completed = line({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
            const mode = state.turnMode;
            if (mode === "coalesced") {
              emitChunk(response + started + completed);
            } else if (mode === "response_late") {
              emitChunk(started + completed);
              setTimeout(() => emitChunk(response), 10);
            } else if (mode === "running") {
              state.activeProviderTurn = turnId;
              emitChunk(response);
              setTimeout(() => emitChunk(started), 2);
              state.completeRunning = () => {
                state.activeProviderTurn = null;
                emitChunk(line({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "interrupted" } } }));
              };
            } else if (mode === "lost_completion") {
              emitChunk(response);
              setTimeout(() => emitChunk(started), 2);
            } else {
              emitChunk(response);
              setTimeout(() => emitChunk(started), 2);
              setTimeout(() => emitChunk(completed), 6);
            }
          } else if (request.method === "turn/interrupt") {
            if (state.activeProviderTurn && state.activeProviderTurn === request.params?.turnId) {
              emitChunk(line({ id: request.id, result: {} }));
              setTimeout(() => state.completeRunning?.(), 2);
            } else {
              emitChunk(line({ id: request.id, error: { code: -32600, message: "no active turn to interrupt" } }));
            }
          } else {
            emitChunk(line({ id: request.id, result: {} }));
          }
        }, 2);
      }
      return true;
    },
    end() { this.writable = false; },
  };
  proc.kill = () => {
    if (proc.exited) return;
    proc.exited = true;
    queueMicrotask(() => proc.emit("exit", null, "SIGTERM"));
  };
  return proc;
}

function stubAdapter(providerId) {
  return {
    providerId,
    capabilities: {},
    supportsResume: () => true,
    startSession() { throw new Error(`${providerId} is not used here`); },
  };
}

async function waitFor(predicate, label) {
  for (let i = 0; i < 400; i++) {
    if (predicate()) return;
    await sleep(5);
  }
  throw new Error(`timed out: ${label}`);
}

let sessionCount = 0;
async function codexSession() {
  const log = [];
  const state = { turnSeq: 0, turnMode: "separate", activeProviderTurn: null, completeRunning: null };
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    codexAdapter: new CodexAppServerAdapter({ command: process.execPath, spawnFn: () => fakeCodex({ log, state }) }),
    adapter: stubAdapter("claude"),
    xaiAdapter: stubAdapter("xai"),
    getCurrentConfig: () => ({ codex_command: process.execPath }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) },
  });
  const sessionId = `p334-${(sessionCount += 1)}`;
  const session = manager.start({ agentId: `agent-${sessionId}`, cwd: agentFolder, provider: "codex",
    sessionId, sessionName: sessionId, model: "gpt-5.4" });
  await waitFor(() => session._ready === true, "Session ready");
  const events = [];
  session.on("event", (event) => events.push(event));
  const turnStarts = () => log.filter((entry) => entry.method === "turn/start").length;
  const idle = () => session.activeTurnId === null && session._sending === false;
  const close = async () => {
    for (const id of [...manager.sessions.keys()]) await manager.killSession(id).catch(() => {});
  };
  return { log, state, session, events, turnStarts, idle, close };
}

// Turn 1 establishes the thread with ordinary framing.
async function firstTurn(h) {
  h.session.send("first");
  await waitFor(() => h.turnStarts() === 1 && h.idle(), "first turn done");
}

// The next message after the turn under test reaches Codex and completes.
async function assertNextMessageRuns(h, label) {
  h.state.turnMode = "separate";
  const before = h.turnStarts();
  const completedBefore = h.events.filter((event) => event.type === "turn.completed").length;
  h.session.send(`${label} next`);
  await waitFor(() => h.turnStarts() === before + 1, `${label}: next message sends turn/start`);
  await waitFor(
    () => h.events.filter((event) => event.type === "turn.completed").length === completedBefore + 1 && h.idle(),
    `${label}: next turn completes`
  );
  assert.equal(h.events.filter((event) => event.subtype === "turn.queue_wait").length, 0, `${label}: no turn.queue_wait`);
}

for (const mode of ["coalesced", "response_late"]) {
  test(`P334 ${mode}: a turn Codex reported completed is not left active; the next message is sent`, async () => {
    const h = await codexSession();
    try {
      await firstTurn(h);
      h.state.turnMode = mode;
      h.session.send("second");
      await waitFor(() => h.events.some((event) => event.type === "turn.completed" && event.provider_turn_id === "turn-2"), "second turn completed");
      await waitFor(() => h.log.filter((entry) => entry.method === "turn/start").length === 2 && h.session._sending === false, "second response applied");
      await sleep(20);
      assert.equal(h.session.activeTurnId, null, "no stale active turn after turn/completed");
      await assertNextMessageRuns(h, mode);
    } finally {
      await h.close();
    }
  });
}

test("P334 a message queued behind the coalesced turn is sent once that turn is over", async () => {
  const h = await codexSession();
  try {
    await firstTurn(h);
    h.state.turnMode = "coalesced";
    h.session.send("second");
    h.session.send("third, queued while the second is being sent");
    await waitFor(() => h.turnStarts() === 3 && h.idle(), "queued message reaches turn/start");
    assert.equal(h.events.filter((event) => event.type === "turn.completed").length, 3);
  } finally {
    await h.close();
  }
});

test("P334 Interrupt answered with no active turn releases the turn and sends the queued message", async () => {
  const h = await codexSession();
  try {
    await firstTurn(h);
    // The turn ends inside Codex, but its turn/completed never reaches the Host.
    h.state.turnMode = "lost_completion";
    h.session.send("second");
    await waitFor(() => h.session.activeTurnId === "turn-2", "Host holds turn-2");
    h.state.turnMode = "separate";
    h.session.send("third");
    await waitFor(() => h.events.some((event) => event.subtype === "turn.queue_wait"), "third waits behind turn-2");
    assert.equal(h.turnStarts(), 2);
    const outcome = await h.session.interrupt();
    assert.equal(outcome.status, "no_active_turn");
    assert.equal(outcome.reason, "provider_root_turn_missing");
    assert.equal(outcome.provider_interrupt_attempted, true);
    await waitFor(() => h.turnStarts() === 3, "queued third message sends turn/start");
    await waitFor(() => h.idle(), "third turn completes");
    assert.equal(h.log.filter((entry) => entry.method === "turn/interrupt").length, 1);
  } finally {
    await h.close();
  }
});

test("P334 B1 separate chunks are unchanged", async () => {
  const h = await codexSession();
  try {
    await firstTurn(h);
    h.session.send("second");
    await waitFor(() => h.turnStarts() === 2 && h.idle(), "second turn done");
    await assertNextMessageRuns(h, "separate");
  } finally {
    await h.close();
  }
});

test("P334 a running turn still queues the next message and Interrupt still stops it", async () => {
  const h = await codexSession();
  try {
    await firstTurn(h);
    h.state.turnMode = "running";
    h.session.send("long");
    await waitFor(() => h.session.activeTurnId === "turn-2" && h.state.activeProviderTurn === "turn-2", "turn-2 running");
    h.session.send("queued while running");
    await waitFor(() => h.events.some((event) => event.subtype === "turn.queue_wait"), "queued behind the running turn");
    await sleep(30);
    assert.equal(h.turnStarts(), 2, "no turn/start while the turn runs");
    assert.equal(h.session.activeTurnId, "turn-2");
    h.state.turnMode = "separate";
    const outcome = await h.session.interrupt();
    assert.equal(outcome.status, "accepted");
    await waitFor(() => h.events.some((event) => event.type === "turn.completed" && event.provider_turn_id === "turn-2"), "interrupted turn completes");
    await waitFor(() => h.turnStarts() === 3 && h.idle(), "queued message runs after the interrupt");
  } finally {
    await h.close();
  }
});
