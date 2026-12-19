// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachHostListenerIdentity } from "./host-listener-identity.mjs";

const cli = fileURLToPath(new URL("../bin/oysterun.mjs", import.meta.url));
// P702: the CLI reaches a loopback Host only through that Host's verified listener, read from the selected config
// folder. The fixture Host carries the listener identity and the CLI selects its folder.
let hostEnv = {};

// Pause the pipe readers so the OS buffer cannot hide an early process.exit.
async function run(args) {
  const child = spawn(process.execPath, [cli, ...args], {
    env: { ...process.env, ...hostEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(child, "close");
  const stdout = [];
  const stderr = [];
  const timeout = setTimeout(() => child.kill("SIGKILL"), 15_000);
  child.stdout.on("data", chunk => stdout.push(chunk));
  child.stderr.on("data", chunk => stderr.push(chunk));
  child.stdout.pause();
  child.stderr.pause();
  const resume = setTimeout(() => {
    child.stdout.resume();
    child.stderr.resume();
  }, 150);
  try {
    const [code, signal] = await closed;
    assert.equal(signal, null, "CLI must finish without forced termination");
    return { code, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally {
    clearTimeout(timeout);
    clearTimeout(resume);
  }
}

async function withResponse(status, body, check) {
  const root = mkdtempSync(join(tmpdir(), "p377-cli-"));
  let identity;
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://p377.test");
    if (url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(url.searchParams.has("cli_identity") ? { status: "ok", cli_listener: identity.describe() } : { status: "ok" }));
      return;
    }
    assert.equal(req.url, "/sessions");
    assert.equal(req.socket.encrypted, true, "the CLI uses the verified local listener");
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  identity = attachHostListenerIdentity(server, { root, port, registration: () => null, addresses: () => ({ host_origins: [] }) });
  hostEnv = { OYSTERUN_CONFIG_DIR: root, OYSTERUN_CLI_PROFILE_PATH: join(root, "profiles.json") };
  try {
    await check(["sessions", "list", "--host", `http://127.0.0.1:${port}`, "--token", "fixture-token", "--json"]);
  } finally {
    hostEnv = {};
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
}

test("large JSON survives backpressure, Unicode and repeated CLI invocations", async () => {
  const body = { status: "sessions_listed", sessions: [{ name: "長回覆🦪".repeat(30_000) + "END-P377" }] };
  await withResponse(200, body, async args => {
    for (let i = 0; i < 2; i++) {
      const output = await run(args);
      assert.equal(output.code, 0);
      assert.equal(output.stderr, "");
      assert.ok(Buffer.byteLength(output.stdout) > 300_000);
      const parsed = JSON.parse(output.stdout);
      assert.equal(parsed.ok, true);
      assert.deepEqual(parsed.result, body);
      assert.equal(output.stdout, `${JSON.stringify(parsed, null, 2)}\n`);
    }
  });
});

for (const [status, code] of [[400, 2], [500, 1]]) {
  test(`large JSON error drains stderr and retains exit ${code} (HTTP ${status})`, async () => {
    const message = "failure-".repeat(40_000) + "END-P377";
    await withResponse(status, { error: message }, async args => {
      const output = await run(args);
      assert.equal(output.code, code);
      assert.equal(output.stdout, "");
      const parsed = JSON.parse(output.stderr);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.error.message, `GET /sessions failed (${status}): ${message}`);
      assert.equal(output.stderr, `${JSON.stringify(parsed, null, 2)}\n`);
    });
  });
}

test("unknown-command and invalid uninstall diagnostics drain without falling through", async () => {
  const value = "x".repeat(100_000);
  const unknown = await run([value]);
  assert.equal(unknown.code, 2);
  assert.equal(unknown.stdout, "");
  assert.equal(unknown.stderr, `oysterun: unknown command: ${value}\nRun 'oysterun --help' for usage.\n`);
  const uninstall = await run(["uninstall", value]);
  assert.equal(uninstall.code, 2);
  assert.equal(uninstall.stdout, "");
  assert.equal(uninstall.stderr, `oysterun uninstall: unknown uninstall argument: ${value}\nRun 'oysterun uninstall --help' for usage.\n`);
});

test("small JSON and removed setup argument retain output and exit codes", async () => {
  const body = { status: "sessions_listed", sessions: [] };
  await withResponse(200, body, async args => {
    const output = await run(args);
    assert.equal(output.code, 0);
    assert.equal(output.stderr, "");
    assert.deepEqual(JSON.parse(output.stdout).result, body);
  });
  const output = await run(["setup", "--local"]);
  assert.equal(output.code, 2);
  assert.equal(output.stdout, "");
  assert.equal(output.stderr, "oysterun: setup --local was removed; `oysterun setup` is already Local-first by default (or pass --local-only).\n");
});

test("plain-text product output also drains without changing its format", async () => {
  const body = { status: "s".repeat(300_000), session_id: "p377-end" };
  await withResponse(200, body, async args => {
    const output = await run(args.filter(arg => arg !== "--json"));
    assert.equal(output.code, 0);
    assert.equal(output.stderr, "");
    assert.ok(output.stdout === `${body.status}\nsession_id: p377-end\n`);
  });
});
