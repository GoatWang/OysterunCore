// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { buildSanitizedStructuralReplayManifest } from "./debug-routec-structural-replay.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p070-http-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const agentFolder = join(browseRoot, "p070-agent");
const matrixLegacyPath = join(configDir, "matrix", "homeserver.db");
const matrixPath = join(configDir, "matrix", "homeserver.sqlite");
const structuralManifestPath = join(testRoot, "structural-manifest.json");
const dashboardPassword = "p070-test-password";
const boundaryDeviceCredential = ["p070", "boundary", "credential"].join("-");
mkdirSync(agentFolder, { recursive: true });

function buildStructuralManifest() {
  const human = "@owner:p070-http.test";
  const content = (body, semanticType) =>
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
        content_json: content("owner", "m.room.message"),
      },
      {
        sender: "@assistant:p070-http.test",
        semantic_type: "message.assistant",
        origin_server_ts: 2,
        is_state: 0,
        content_json: content("assistant", "message.assistant"),
      },
    ],
  });
}

writeFileSync(
  structuralManifestPath,
  `${JSON.stringify(buildStructuralManifest(), null, 2)}\n`
);

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p070=${Date.now()}`);
const { hashDashboardPassword } = await import(
  `./dashboard-password.mjs?p070=${Date.now()}`
);
const sessionHistory = await import(`./session-history.mjs?p070=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(dashboardPassword),
  default_browse_path: browseRoot,
  debug_fixture_provider_enabled: true,
  debug_large_tool_spillover_provider_enabled: true,
  debug_p135_codex_replay_provider_enabled: true,
  debug_routec_structural_replay_provider_enabled: true,
  device_id: "p070-boundary-host",
  device_token: boundaryDeviceCredential,
  cloud_registration_state: "registered",
});
if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

async function reservePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((err) => {
        if (err) reject(err);
        else resolve(address.port);
      });
    });
  });
}

async function waitFor(label, fn, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(
    `Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`
  );
}

async function requestJson(baseUrl, path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method || "GET",
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const body = await response.json();
  return { status: response.status, body };
}

function snapshotRoomRows(db, roomId) {
  return db
    .prepare(
      `SELECT event_id, stream_seq, type, sender, semantic_type, content_json,
              unsigned_json, origin_server_ts
       FROM matrix_events
       WHERE room_id = ?
       ORDER BY stream_seq ASC`
    )
    .all(roomId);
}

function hashRows(rows) {
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

function expectedTurnId(providerId, generation) {
  if (providerId === "debug-routec-structural-replay") {
    return `debug-routec-structural-replay-turn-${String(
      generation + 1
    ).padStart(6, "0")}`;
  }
  const generationPart = generation > 0 ? `-resume-${generation}` : "";
  return `${providerId}${generationPart}-turn-1`;
}

const fixtureCases = [
  {
    provider: "debug-fixture",
    preferredModel: "0.5s",
    message: () => "P070 HTTP fixture",
  },
  {
    provider: "debug-large-tool-spillover",
    preferredModel: "spillover-fake",
    message: () => "1",
  },
  {
    provider: "debug-p135-codex-replay",
    preferredModel: "p135-codex-replay-default",
    message: () => "P070 HTTP replay",
  },
  {
    provider: "debug-routec-structural-replay",
    preferredModel: "routec-structural-replay",
    message: (generation) =>
      `P015 Owner #${String(generation + 1).padStart(4, "0")} [P070 HTTP]`,
  },
];

const port = await reservePort();
const baseUrl = `http://127.0.0.1:${port}`;
const logs = [];
const childEnv = { ...process.env };
for (const key of [
  "OYSTERUN_ROUTEC_STACK_NAME",
  "OYSTERUN_STACK_NAME",
  "OYSTERUN_STACK",
  "OYSTERUN_RELEASE_STACK",
  "OYSTERUN_ROUTEC_STACK_ROOT",
  "OYSTERUN_HOST_ORIGIN",
  "OYSTERUN_SESSION_ID",
  "OYSTERUN_AGENT_ID",
  "OYSTERUN_CAPABILITY_TOKEN",
]) {
  delete childEnv[key];
}
Object.assign(childEnv, {
  HOME: testRoot,
  OYSTERUN_CONFIG_DIR: configDir,
  OYSTERUN_PORT: String(port),
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: matrixLegacyPath,
  OYSTERUN_BOUNDARY_TEST: "1",
  OYSTERUN_REPO_ROOT: join(__dirname, ".."),
  OYSTERUN_DEBUG_ROUTEC_STRUCTURAL_REPLAY_MANIFEST_PATH: structuralManifestPath,
  OYSTERUN_DEBUG_ROUTEC_STRUCTURAL_REPLAY_BATCH_DELAY_MS: "1",
});
const child = spawn(process.execPath, ["server.mjs"], {
  cwd: __dirname,
  env: childEnv,
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
child.stderr.on("data", (chunk) => logs.push(chunk.toString()));

let db = null;
try {
  await waitFor("P070 test Host health", async () => {
    const response = await fetch(`${baseUrl}/health`);
    return response.ok;
  });
  const login = await requestJson(baseUrl, "/auth/login", {
    method: "POST",
    body: { username: "admin", password: dashboardPassword },
  });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const token = login.body.token;
  assert.equal(typeof token, "string");
  const providerCatalog = await requestJson(baseUrl, "/providers", { token });
  assert.equal(
    providerCatalog.status,
    200,
    JSON.stringify(providerCatalog.body)
  );
  const providerById = new Map(
    providerCatalog.body.providers.map((provider) => [provider.id, provider])
  );
  for (const fixture of fixtureCases) {
    const provider = providerById.get(fixture.provider);
    assert(provider, `${fixture.provider} missing from configured catalog`);
    assert.equal(provider.capabilities.resume, true, fixture.provider);
    const model = fixture.preferredModel || provider.defaultModel;
    const startPayload = {
      agent_id: "p070-agent",
      agent_folder: agentFolder,
      session_name: `P070 ${fixture.provider}`,
      provider: fixture.provider,
      model,
      permission_mode: "default",
    };
    const start = await requestJson(baseUrl, "/session/start", {
      method: "POST",
      token,
      body: startPayload,
    });
    assert.equal(
      start.status,
      200,
      `${fixture.provider} start: ${JSON.stringify(start.body)}`
    );
    const sessionId = start.body.session_id;
    const roomId =
      start.body.routec_matrix_binding_materialization?.binding?.matrix_room_id;
    assert.equal(typeof sessionId, "string");
    assert.equal(
      typeof roomId,
      "string",
      `${fixture.provider} missing Matrix room: ${JSON.stringify(start.body)}`
    );
    fixture.sessionId = sessionId;
    fixture.roomId = roomId;
    fixture.startPayload = startPayload;
    if (!db) {
      await waitFor("P070 Matrix SQLite file", () => existsSync(matrixPath));
      db = new Database(matrixPath, { readonly: true });
    }

    for (const generation of [0, 1, 2]) {
      if (generation > 0) {
        const resume = await requestJson(baseUrl, "/session/resume", {
          method: "POST",
          token,
          body: {
            ...startPayload,
            session_id: sessionId,
            source_session_id: sessionId,
          },
        });
        assert.equal(
          resume.status,
          200,
          `${fixture.provider} resume ${generation}: ${JSON.stringify(
            resume.body
          )}`
        );
        assert.equal(resume.body.session_id, sessionId);
        assert.equal(resume.body.matrix_room_id, roomId);
        assert.equal(resume.body.resume_identity_kind, "host_session");
        assert.equal(resume.body.fixture_resume_generation, generation);
        assert.equal(resume.body.provider_resume_id, null);
        assert.equal(resume.body.copied_transcript_to_child_session, false);
      }

      const send = await requestJson(baseUrl, "/session/send", {
        method: "POST",
        token,
        body: {
          session_id: sessionId,
          text: fixture.message(generation),
          nickname: "Owner",
        },
      });
      assert.equal(
        send.status,
        200,
        `${fixture.provider} send ${generation}: ${JSON.stringify(send.body)}`
      );
      const turnId = expectedTurnId(fixture.provider, generation);
      await waitFor(`${fixture.provider} ${turnId} Matrix commit`, () =>
        db
          .prepare(
            `SELECT 1
             FROM matrix_events
             WHERE room_id = ? AND content_json LIKE ?
             LIMIT 1`
          )
          .get(roomId, `%${turnId}%`)
      );

      const rowsBeforeStop = snapshotRoomRows(db, roomId);
      assert(rowsBeforeStop.length > 0);
      if (generation === 0) {
        fixture.oldRows = rowsBeforeStop;
        fixture.oldRowsHash = hashRows(rowsBeforeStop);
      }
      const stop = await requestJson(baseUrl, "/session/stop", {
        method: "POST",
        token,
        body: { session_id: sessionId },
      });
      assert.equal(
        stop.status,
        200,
        `${fixture.provider} stop ${generation}: ${JSON.stringify(stop.body)}`
      );
      if (generation < 2) {
        const dispositionResponse = await requestJson(
          baseUrl,
          `/sessions/matrix-transcripts?agent_id=${encodeURIComponent(
            "p070-agent"
          )}`,
          { token }
        );
        assert.equal(dispositionResponse.status, 200);
        const disposition = dispositionResponse.body.resume_dispositions.find(
          (entry) => entry.session_id === sessionId
        );
        assert.deepEqual(disposition, {
          session_id: sessionId,
          resume_supported: true,
          resume_identity_kind: "host_session",
          resume_unavailable_reason: null,
        });
      }
    }

    const finalRows = snapshotRoomRows(db, roomId);
    const oldRowsAfter = finalRows.slice(0, fixture.oldRows.length);
    assert.equal(hashRows(oldRowsAfter), fixture.oldRowsHash, fixture.provider);
    assert.deepEqual(oldRowsAfter, fixture.oldRows, fixture.provider);
    assert.equal(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM matrix_rooms WHERE host_session_id = ?"
        )
        .get(sessionId).count,
      1,
      fixture.provider
    );
    assert.equal(
      new Set(finalRows.map((row) => row.event_id)).size,
      finalRows.length,
      fixture.provider
    );
    assert.equal(
      new Set(finalRows.map((row) => row.stream_seq)).size,
      finalRows.length,
      fixture.provider
    );
    assert(
      db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM matrix_txn_map
           WHERE room_id = ? AND event_id IN (
             SELECT event_id FROM matrix_events WHERE room_id = ?
           )`
        )
        .get(roomId, roomId).count > 0,
      `${fixture.provider} should retain transaction mappings`
    );
  }

  const globalSequenceProof = db
    .prepare(
      `SELECT COUNT(*) AS total, COUNT(DISTINCT stream_seq) AS unique_count
       FROM matrix_events`
    )
    .get();
  assert.equal(globalSequenceProof.total, globalSequenceProof.unique_count);

  const failClosedFixture = fixtureCases[0];
  const mismatched = await requestJson(baseUrl, "/session/resume", {
    method: "POST",
    token,
    body: {
      ...failClosedFixture.startPayload,
      session_id: failClosedFixture.sessionId,
      source_session_id: failClosedFixture.sessionId,
      provider: "debug-large-tool-spillover",
      model: "spillover-fake",
    },
  });
  assert.equal(mismatched.status, 409);
  assert.equal(mismatched.body.code, "same_session_resume_runtime_mismatch");

  const unknownExplicit = await requestJson(baseUrl, "/session/resume", {
    method: "POST",
    token,
    body: {
      ...failClosedFixture.startPayload,
      session_id: failClosedFixture.sessionId,
      source_session_id: failClosedFixture.sessionId,
      provider: "unknown-p070-provider",
    },
  });
  assert.equal(unknownExplicit.status, 400);
  assert.match(unknownExplicit.body.error, /Unknown provider/);

  const concurrentResumeBody = {
    ...failClosedFixture.startPayload,
    session_id: failClosedFixture.sessionId,
    source_session_id: failClosedFixture.sessionId,
  };
  const concurrent = await Promise.all([
    requestJson(baseUrl, "/session/resume", {
      method: "POST",
      token,
      body: concurrentResumeBody,
    }),
    requestJson(baseUrl, "/session/resume", {
      method: "POST",
      token,
      body: concurrentResumeBody,
    }),
  ]);
  assert.deepEqual(
    concurrent.map((entry) => entry.status).sort((a, b) => a - b),
    [200, 409]
  );
  // P758 race (release pre-check 2026-12-07): the second Resume waits on the provider-start preparation and must
  // still get the live-Session conflict, not a 500 from the Session map.
  const concurrentConflict = concurrent.find((entry) => entry.status === 409);
  assert.equal(concurrentConflict.body.code, "same_session_resume_live_session_conflict");
  const concurrentSuccess = concurrent.find((entry) => entry.status === 200);
  assert.equal(concurrentSuccess.body.fixture_resume_generation, 3);
  assert.equal(concurrentSuccess.body.session_id, failClosedFixture.sessionId);
  const concurrentStop = await requestJson(baseUrl, "/session/stop", {
    method: "POST",
    token,
    body: { session_id: failClosedFixture.sessionId },
  });
  assert.equal(concurrentStop.status, 200);

  // The same race for two new Sessions with one name: one starts, the other gets the name conflict.
  const raceStartBody = { ...failClosedFixture.startPayload, session_name: "P070 start race" };
  const raceStarts = await Promise.all([
    requestJson(baseUrl, "/session/start", { method: "POST", token, body: raceStartBody }),
    requestJson(baseUrl, "/session/start", { method: "POST", token, body: raceStartBody }),
  ]);
  assert.deepEqual(
    raceStarts.map((entry) => entry.status).sort((a, b) => a - b),
    [200, 409],
    JSON.stringify(raceStarts.map((entry) => entry.body))
  );
  assert.match(raceStarts.find((entry) => entry.status === 409).body.error, /P070 start race/);
  const raceStop = await requestJson(baseUrl, "/session/stop", {
    method: "POST",
    token,
    body: { session_id: raceStarts.find((entry) => entry.status === 200).body.session_id },
  });
  assert.equal(raceStop.status, 200);

  sessionHistory.updateSessionRecord(failClosedFixture.sessionId, {
    runtime: "claude",
    model: "sonnet",
    provider_resume_id: null,
    provider_thread_id: null,
    resume_identity_kind: "provider_metadata",
  });
  const realProviderMissingMetadata = await requestJson(
    baseUrl,
    "/session/resume",
    {
      method: "POST",
      token,
      body: {
        session_id: failClosedFixture.sessionId,
        source_session_id: failClosedFixture.sessionId,
        agent_id: "p070-agent",
        agent_folder: agentFolder,
        session_name: failClosedFixture.startPayload.session_name,
        provider: "claude",
        model: "sonnet",
        permission_mode: "default",
      },
    }
  );
  assert.equal(realProviderMissingMetadata.status, 409);
  assert.equal(
    realProviderMissingMetadata.body.code,
    "provider_resume_metadata_missing"
  );

  sessionHistory.updateSessionRecord(failClosedFixture.sessionId, {
    runtime: "unknown-p070-provider",
    resume_identity_kind: null,
  });
  const unknownHistoryProvider = await requestJson(baseUrl, "/session/resume", {
    method: "POST",
    token,
    body: {
      session_id: failClosedFixture.sessionId,
      source_session_id: failClosedFixture.sessionId,
      agent_id: "p070-agent",
      agent_folder: agentFolder,
      session_name: failClosedFixture.startPayload.session_name,
    },
  });
  assert.equal(unknownHistoryProvider.status, 409);
  assert.equal(
    unknownHistoryProvider.body.code,
    "same_session_resume_provider_unavailable"
  );
  console.log("P070 fixture history Resume HTTP/Matrix tests passed");
} catch (err) {
  throw new Error(
    `${err.message}\nHost logs:\n${logs.join("").slice(-12_000)}`
  );
} finally {
  db?.close();
  child.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, 2_000)),
  ]);
  if (child.exitCode === null && child.signalCode === null)
    child.kill("SIGKILL");
  rmSync(testRoot, { recursive: true, force: true });
}
