// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DebugFixtureProviderAdapter } from "./adapters/debug-fixture-provider-adapter.mjs";
import { DebugLargeToolSpilloverProviderAdapter } from "./adapters/debug-large-tool-spillover-provider-adapter.mjs";
import { DebugP135CodexReplayProviderAdapter } from "./adapters/debug-p135-codex-replay-provider-adapter.mjs";
import { DebugRouteCStructuralReplayProviderAdapter } from "./adapters/debug-routec-structural-replay-provider-adapter.mjs";
import { ClaudeCodeAdapter } from "./adapters/claude-code-adapter.mjs";
import { CodexAppServerAdapter } from "./adapters/codex-app-server-adapter.mjs";
import { MockChatAdapter } from "./adapters/test-only-mock-chat-adapter.mjs";
import { buildSanitizedStructuralReplayManifest } from "./debug-routec-structural-replay.mjs";
import {
  PRODUCT_FIXTURE_PROVIDER_IDS,
  getProvider,
  listProviders,
} from "./provider-registry.mjs";
import {
  assertHostSessionFixtureStart,
  HOST_SESSION_RESUME_IDENTITY_KIND,
  PROVIDER_METADATA_RESUME_IDENTITY_KIND,
} from "./provider-resume-contract.mjs";

assert.throws(
  () =>
    assertHostSessionFixtureStart({
      sessionId: "resume-child",
      resumeSessionId: "resume-parent",
      fixtureResumeGeneration: 0,
    }),
  /resume identity must equal sessionId/
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForCondition(label, fn, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = fn();
    if (value) return value;
    await sleep(5);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function buildP135Manifest() {
  return {
    fixtures: [
      {
        id: "p135-codex-replay-default",
        timing_contract: {
          ready_delay_ms: 1,
          turn_start_delay_ms: 1,
          semantic_event_interval_ms: 1,
          completion_delay_ms: 1,
          minimum_turn_active_ms: 5,
        },
        tool_block_count: 1,
        lines_per_tool_result: 1,
      },
    ],
  };
}

function buildStructuralManifest() {
  const human = "@owner:p070.test";
  const matrixContent = (body, semanticType) =>
    JSON.stringify({
      msgtype: "m.text",
      body,
      "org.oysterun.semantic.v1": { semantic_type: semanticType },
    });
  return buildSanitizedStructuralReplayManifest({
    humanSender: human,
    rows: [
      {
        sender: human,
        semantic_type: "m.room.message",
        origin_server_ts: 1,
        is_state: 0,
        content_json: matrixContent("owner", "m.room.message"),
      },
      {
        sender: "@assistant:p070.test",
        semantic_type: "message.assistant",
        origin_server_ts: 2,
        is_state: 0,
        content_json: matrixContent("assistant", "message.assistant"),
      },
    ],
  });
}

const fixtureCases = [
  {
    id: "debug-fixture",
    create: () => new DebugFixtureProviderAdapter(),
    prepareSession: (session) => {
      session.delayMs = 1;
    },
    payload: () => "P070 fixture resume",
  },
  {
    id: "debug-large-tool-spillover",
    create: () => new DebugLargeToolSpilloverProviderAdapter(),
    payload: () => "1",
  },
  {
    id: "debug-p135-codex-replay",
    create: () =>
      new DebugP135CodexReplayProviderAdapter({
        manifest: buildP135Manifest(),
      }),
    payload: () => "P070 fixture resume",
  },
  {
    id: "debug-routec-structural-replay",
    create: () =>
      new DebugRouteCStructuralReplayProviderAdapter({
        manifest: buildStructuralManifest(),
        env: {},
      }),
    payload: (generation) =>
      `P015 Owner #${String(generation + 1).padStart(4, "0")} [P070]`,
  },
];

assert.deepEqual(
  [...PRODUCT_FIXTURE_PROVIDER_IDS].sort(),
  fixtureCases.map((entry) => entry.id).sort()
);
assert.equal(
  listProviders({ config: {}, env: {} }).some((entry) =>
    PRODUCT_FIXTURE_PROVIDER_IDS.includes(entry.id)
  ),
  false
);
const enabledProviders = listProviders({
  config: {
    debug_fixture_provider_enabled: true,
    debug_large_tool_spillover_provider_enabled: true,
    debug_p135_codex_replay_provider_enabled: true,
    debug_routec_structural_replay_provider_enabled: true,
  },
  env: {},
});
for (const fixture of fixtureCases) {
  assert.equal(
    getProvider(fixture.id, { config: {}, env: {} }),
    null,
    `${fixture.id} must fail closed while its server-side debug flag is disabled`
  );
  const provider = enabledProviders.find((entry) => entry.id === fixture.id);
  assert.equal(provider?.capabilities?.resume, true, fixture.id);
  const adapter = fixture.create();
  const capabilities = adapter.capabilities || adapter.getCapabilities();
  assert.equal(capabilities.resume, true, fixture.id);
  assert.equal(adapter.supportsResume(), true, fixture.id);
  assert.equal(
    adapter.getResumeIdentityKind(),
    HOST_SESSION_RESUME_IDENTITY_KIND,
    fixture.id
  );
  assert.equal(
    adapter.resolveResumeIdentityFromHistory({ session_id: "p070-session" }),
    "p070-session",
    fixture.id
  );
}

const mock = new MockChatAdapter();
assert.equal(PRODUCT_FIXTURE_PROVIDER_IDS.includes(mock.providerId), false);
assert.equal(
  enabledProviders.some((entry) => entry.id === mock.providerId),
  false
);
assert.equal(typeof mock.getResumeIdentityKind, "undefined");

const claude = new ClaudeCodeAdapter();
assert.equal(
  claude.getResumeIdentityKind(),
  PROVIDER_METADATA_RESUME_IDENTITY_KIND
);
assert.equal(claude.resolveResumeIdentityFromHistory({}), null);
assert.equal(
  claude.resolveResumeIdentityFromHistory({ provider_resume_id: "claude-r" }),
  "claude-r"
);
const codex = new CodexAppServerAdapter();
assert.equal(
  codex.getResumeIdentityKind(),
  PROVIDER_METADATA_RESUME_IDENTITY_KIND
);
assert.equal(codex.resolveResumeIdentityFromHistory({}), null);
assert.equal(
  codex.resolveResumeIdentityFromHistory({
    provider_resume_id: "codex-r",
    provider_thread_id: "codex-t",
  }),
  "codex-t"
);

for (const fixture of fixtureCases) {
  const turnIds = [];
  const derivedIds = [];
  const sessionId = `p070-${fixture.id}-session`;
  for (const generation of [0, 1, 2]) {
    const adapter = fixture.create();
    const session = adapter.startSession({
      sessionId,
      cwd: "/tmp",
      agentId: "p070-agent",
      model:
        fixture.id === "debug-fixture"
          ? "0.5s"
          : fixture.id === "debug-p135-codex-replay"
          ? "p135-codex-replay-default"
          : null,
      resumeSessionId: generation > 0 ? sessionId : undefined,
      fixtureResumeGeneration: generation,
    });
    fixture.prepareSession?.(session);
    const events = [];
    session.on("event", (event) => events.push(event));
    await waitForCondition(
      `${fixture.id} ready`,
      () => session._ready === true
    );
    adapter.sendMessage(session, fixture.payload(generation));
    const completed = await waitForCondition(
      `${fixture.id} generation ${generation} completion`,
      () => events.find((event) => event.type === "turn.completed")
    );
    turnIds.push(completed.provider_turn_id);
    for (const event of events) {
      if (event.type === "tool.call" && typeof event.call_id === "string") {
        derivedIds.push(event.call_id);
      }
    }
    assert.equal(session.id, sessionId);
    assert.equal(session.fixtureResumeGeneration, generation);
    adapter.stopSession(session);
  }
  assert.equal(new Set(turnIds).size, turnIds.length, fixture.id);
  assert.equal(new Set(derivedIds).size, derivedIds.length, fixture.id);
  if (fixture.id !== "debug-routec-structural-replay") {
    assert.equal(turnIds[0], `${fixture.id}-turn-1`, fixture.id);
    assert.equal(turnIds[1], `${fixture.id}-resume-1-turn-1`, fixture.id);
    assert.equal(turnIds[2], `${fixture.id}-resume-2-turn-1`, fixture.id);
  }
}

const tempConfigDir = mkdtempSync(join(tmpdir(), "oysterun-p070-history-"));
const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = tempConfigDir;
try {
  const history = await import(`./session-history.mjs?p070=${Date.now()}`);
  history.saveSessionRecord({
    session_id: "p070-history-session",
    session_name: "P070 History",
    agent_id: "p070-agent",
    agent_folder: "/tmp",
    runtime: "debug-fixture",
    model: "0.5s",
    provider_resume_id: null,
    provider_thread_id: null,
    resume_identity_kind: HOST_SESSION_RESUME_IDENTITY_KIND,
    fixture_resume_generation: 2,
  });
  const record = history
    .getSessionHistory()
    .find((entry) => entry.session_id === "p070-history-session");
  assert.equal(record.resume_identity_kind, HOST_SESSION_RESUME_IDENTITY_KIND);
  assert.equal(record.fixture_resume_generation, 2);
  assert.equal(record.provider_resume_id, null);
} finally {
  if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;
  rmSync(tempConfigDir, { recursive: true, force: true });
}

const serverSource = readFileSync(
  new URL("./server.mjs", import.meta.url),
  "utf8"
);
// P429: the row actions live in the shared sessionRowActions.tsx. P421: the
// Session sidebar is the only Session list (the Sessions page is gone).
const sessionsSurfaceSource = [
  "../dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx",
  "../dev/client/web-chat/src/oysterun/sessionRowActions.tsx",
  "../dev/client/web-chat/src/oysterun/OysterunStoppedSessions.ts",
]
  .map((path) => readFileSync(new URL(path, import.meta.url), "utf8"))
  .join("\n");
assert.match(serverSource, /resume_dispositions: resumeDispositions/);
assert.match(serverSource, /buildHistoryResumeDisposition/);
assert.doesNotMatch(serverSource, /ROUTEC_RESUMABLE_HISTORY_RUNTIMES/);
// P459: the stopped list has one reader, shared with the Chat sidebar.
assert.match(sessionsSurfaceSource, /readOysterunStoppedSessions\(\)/);
assert.match(
  sessionsSurfaceSource,
  /readOysterunStoppedSessionPreviews\(\)/
);
assert.match(sessionsSurfaceSource, /resume_supported: row\.resume_supported === true/);
assert.match(sessionsSurfaceSource, /openSessionSetupForRow\(action\.id as 'duplicate' \| 'resume', row, navigate\)/);
assert.match(sessionsSurfaceSource, /action === 'resume' \? '&resume=1' : ''/);
assert.match(sessionsSurfaceSource, /action\.id === 'resume' && !row\.resume_supported/);
assert.doesNotMatch(
  sessionsSurfaceSource,
  /historySessionHasProviderResumeMetadata/
);

console.log("P070 fixture history Resume contract tests passed");
