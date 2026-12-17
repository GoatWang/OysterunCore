// P545: launchd bootout signals the Host and the supervisor's cleanup trap
// signals it again. A repeated SIGTERM must not run a second shutdown that
// checkpoints the already closed message-search index database.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { MessageSearchIndex, messageSearchIndexPath } from "./message-search-index.mjs";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));

function sourceDatabase(path) {
  const db = new Database(path);
  db.exec(`CREATE TABLE matrix_rooms(room_id TEXT PRIMARY KEY,matrix_user_id TEXT);
    CREATE TABLE matrix_events(event_id TEXT PRIMARY KEY,room_id TEXT,type TEXT,sender TEXT,stream_seq INTEGER,is_state INTEGER,origin_server_ts INTEGER,semantic_type TEXT,search_text TEXT,content_json TEXT,unsigned_json TEXT);`);
  db.prepare("INSERT INTO matrix_rooms VALUES(?,?)").run("!one:local", "@owner:local");
  db.prepare("INSERT INTO matrix_events VALUES(?,?,?,?,?,0,?,?,?,?,'{}')").run(
    "$1", "!one:local", "m.room.message", "@owner:local", 1, 10, "message.user", "alpha tunnel",
    JSON.stringify({ msgtype: "m.text", body: "alpha tunnel" }),
  );
  db.close();
}

test("P545 repeated index shutdown checkpoints once, before the database closes", async () => {
  const root = mkdtempSync(join(tmpdir(), "p545-index-"));
  try {
    const sourcePath = join(root, "source.sqlite");
    sourceDatabase(sourcePath);
    const indexPath = join(root, "cache/search/message-search.sqlite");
    const index = new MessageSearchIndex({ sourcePath, indexPath, lifecycleBlocked: () => false });
    assert.equal(index.buildBatch().complete, true);
    const steps = [];
    const checkpoint = index.checkpoint.bind(index);
    index.checkpoint = () => { steps.push(`checkpoint open=${index.db.open}`); checkpoint(); };
    const close = index.db.close.bind(index.db);
    index.db.close = () => { steps.push("close"); return close(); };

    await Promise.all([index.shutdown(), index.shutdown()]);
    await index.shutdown();

    assert.deepEqual(steps, ["checkpoint open=true", "close"]);
    assert.equal(index.db.open, false);
    // The index written before shutdown is reused on the next start, not rebuilt.
    const resumed = new MessageSearchIndex({ sourcePath, indexPath, lifecycleBlocked: () => false });
    assert.equal(resumed.status("tunnel").state, "ready");
    assert.equal(resumed.status("tunnel").indexed, true);
    resumed.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

async function reservePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

test("P545 a Host that receives SIGTERM twice shuts down once without a fatal error", async () => {
  const root = mkdtempSync(join(tmpdir(), "p545-host-"));
  const configDir = join(root, "config");
  const jsonStoragePath = join(root, "matrix", "homeserver.db");
  const browseRoot = join(root, "agents");
  mkdirSync(join(browseRoot, "p545-agent"), { recursive: true });
  mkdirSync(dirname(jsonStoragePath), { recursive: true });
  // P579: Host shutdown no longer waits for open connections, so the Host
  // stays in its shutdown sequence only while a step is still running. A Grok
  // Session whose ACP process ignores SIGTERM keeps sessionManager.stopAll()
  // waiting (the adapter kills it after 5 s), so the second signal arrives
  // mid-shutdown.
  const binDir = join(root, "bin");
  mkdirSync(binDir, { recursive: true });
  const fakeGrok = join(binDir, "grok");
  writeFileSync(fakeGrok, `#!${process.execPath}
if (process.argv.includes("--version")) { process.stdout.write("grok 1.0.50\\n"); process.exit(0); }
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
const write = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");
let buffer = "";
let sessionId = "p545-grok-session";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (!message.method || !Object.prototype.hasOwnProperty.call(message, "id")) continue;
    const { id, method, params } = message;
    if (method === "initialize") write({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [{ id: "cached_token", name: "Cached token" }] } });
    else if (method === "session/new" || method === "session/load") {
      sessionId = params?.sessionId || sessionId;
      write({ jsonrpc: "2.0", id, result: method === "session/new" ? { sessionId } : {} });
    } else if (method === "session/set_config_option") {
      write({ jsonrpc: "2.0", id, result: { configOptions: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: params?.value, options: [{ value: params?.value, name: params?.value }] }] } });
    } else write({ jsonrpc: "2.0", id, result: {} });
  }
});
`);
  chmodSync(fakeGrok, 0o755);
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  const { writeConfig } = await import(`./config.mjs?p545=${Date.now()}`);
  const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p545=${Date.now()}`);
  const { writeProviderModelParams } = await import(`./provider-model-params.mjs?p545=${Date.now()}`);
  writeConfig({
    dashboard_user: "admin",
    dashboard_password_hash: hashDashboardPassword("p545-test-password"),
    default_browse_path: browseRoot,
    device_id: "p545-boundary-host",
    device_token: "p545-boundary-device-token",
    cloud_registration_state: "registered",
    grok_command: fakeGrok,
  });
  writeProviderModelParams({
    provider_models: {
      xai: {
        source: "p545_fixture",
        models: [{ id: "grok-4.7", label: "Grok 4.7", reasoningEffortOptions: ["low", "high"], defaultReasoningEffort: "high", hidden: false, isDefault: true }],
      },
    },
  }, { configDir });

  const port = await reservePort();
  const env = { ...process.env };
  for (const key of [
    "OYSTERUN_ROUTEC_STACK_NAME", "OYSTERUN_STACK_NAME", "OYSTERUN_STACK", "OYSTERUN_RELEASE_STACK",
    "OYSTERUN_ROUTEC_STACK_ROOT", "OYSTERUN_HOST_ORIGIN", "OYSTERUN_SESSION_ID", "OYSTERUN_AGENT_ID",
    "OYSTERUN_CAPABILITY_TOKEN",
  ]) delete env[key];
  Object.assign(env, {
    HOME: root,
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: jsonStoragePath,
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_REPO_ROOT: dirname(hostServiceDir),
  });
  const logs = [];
  const child = spawn(process.execPath, ["server.mjs"], { cwd: hostServiceDir, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  try {
    const deadline = Date.now() + 30_000;
    let ready = false;
    while (!ready && Date.now() < deadline && child.exitCode === null) {
      try { ready = (await fetch(`http://127.0.0.1:${port}/health`)).ok; } catch {}
      if (!ready) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(ready, true, logs.join(""));
    assert.equal(existsSync(messageSearchIndexPath(configDir)), true);

    const login = await fetch(`http://127.0.0.1:${port}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "p545-test-password" }),
    });
    assert.equal(login.status, 200);
    const { token } = await login.json();
    const started = await fetch(`http://127.0.0.1:${port}/session/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        agent_id: "p545-agent",
        agent_folder: join(browseRoot, "p545-agent"),
        session_name: "P545 slow stop",
        provider: "xai",
        model: "grok-4.7",
        reasoning_effort: "high",
        approval_policy: "always-approve",
      }),
    });
    assert.equal(started.status, 200, `${await started.text()}\n${logs.join("")}`);
    // Bootout's SIGTERM; the supervisor trap's SIGTERM follows once shutdown is under way.
    child.kill("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    assert.equal(child.exitCode, null, logs.join(""));
    assert.doesNotMatch(logs.join(""), /Matrix WAL shutdown checkpoint:/, "still stopping the Grok Session");
    child.kill("SIGTERM");
    const result = await exited;
    const output = logs.join("");
    assert.doesNotMatch(output, /Fatal runtime/, output);
    assert.doesNotMatch(output, /database connection is not open/, output);
    assert.equal([...output.matchAll(/Matrix WAL shutdown checkpoint:/g)].length, 1, output);
    assert.deepEqual(result, { code: 0, signal: null }, output);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await exited;
    }
    rmSync(root, { recursive: true, force: true });
  }
});
