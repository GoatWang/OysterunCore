// P398 part E: `oysterun chat search --all-sessions --query <text>` searches
// every Session the caller may read and returns, per hit, the Session id,
// name, folder, whether it is stopped and an open_url (final draft section 4).
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { attachHostListenerIdentity } from "./host-listener-identity.mjs";
import { runProductCli } from "./cli/product-cli.mjs";

const userOrigin = "https://p398.example.test";

async function run(argv, body = {}) {
  const root = mkdtempSync(join(tmpdir(), "p398-cli-"));
  const calls = [];
  let origin;
  let identity;
  const server = createServer((req, res) => {
    const url = new URL(req.url, origin);
    res.setHeader("Content-Type", "application/json");
    if (url.pathname === "/health") {
      // Search links use the advertised address. CLI traffic uses the bound local listener.
      const health = { host_address: userOrigin, host_origins: [userOrigin] };
      if (url.searchParams.has("cli_identity")) health.cli_listener = identity.describe();
      res.end(JSON.stringify(health));
      return;
    }
    if (!req.socket.encrypted || req.headers.authorization !== "Bearer dashboard-token") {
      res.writeHead(401).end();
      return;
    }
    calls.push({ url, headers: req.headers });
    const reply = typeof body === "function" ? body(calls.length) : { status: 200, body };
    res.writeHead(reply.status).end(JSON.stringify(reply.body));
  });
  try {
    await once(server.listen(0, "127.0.0.1"), "listening");
    const { port } = server.address();
    origin = `http://127.0.0.1:${port}`;
    identity = attachHostListenerIdentity(server, {
      root, port, registration: () => null, addresses: () => ({ host_origins: [userOrigin] }),
    });
    let stdout = "";
    let stderr = "";
    const exitCode = await runProductCli({
      argv: ["chat", "search", "--host", origin, "--token", "dashboard-token", "--json", ...argv],
      env: { OYSTERUN_CONFIG_DIR: root, OYSTERUN_CLI_PROFILE_PATH: join(root, "profiles.json") },
      stdout: { write: (value) => { stdout += value; } },
      stderr: { write: (value) => { stderr += value; } },
    });
    return { exitCode, calls, stdout, stderr };
  } finally {
    await new Promise(resolve => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
}

const hostBody = {
  contract: "oysterun.cross_session_search.v1",
  scope: "all",
  total_groups: 12,
  next_group_offset: 10,
  groups: [
    {
      session_id: "s-stopped",
      session_name: "Relay work",
      agent_id: "agent-a",
      agent_folder: "/w/a",
      provider: "codex",
      running: false,
      state: "stopped",
      stopped_at_ms: Date.UTC(2026, 9, 28, 1, 47),
      hit_count: 4,
      hits: [
        { stream_seq: 9, sub: 0, category: "message.assistant", event: { event_id: "$e9", sender: "@a:oysterun.local", origin_server_ts: 1, content: { body: "The tunnel is up" } } },
      ],
      remaining: 3,
      next_cursor: "9.0",
    },
    {
      session_id: "s-live",
      session_name: "Docs",
      agent_id: "agent-b",
      agent_folder: "/w/b",
      provider: "claude",
      running: true,
      state: "running",
      hit_count: 1,
      hits: [
        { stream_seq: 3, sub: 2, category: "tool.call", event: { event_id: "$e3", sender: "@t:oysterun.local", origin_server_ts: 2, content: { body: "curl tunnel" } } },
      ],
    },
  ],
};

test("--all-sessions calls the Host cross-Session search and flattens the hits", async () => {
  const { exitCode, calls, stdout, stderr } = await run(["--all-sessions", "--query", "tunnel"], hostBody);
  assert.equal(exitCode, 0, stderr);
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.pathname, "/sessions/messages/search");
  assert.deepEqual([...url.searchParams.entries()], [["q", "tunnel"]]);
  const result = JSON.parse(stdout).result;
  assert.equal(result.scope, "all_sessions");
  assert.equal(result.session_count, 12);
  assert.equal(result.next_batch, "10");
  assert.deepEqual(
    result.results.map((hit) => [hit.session_id, hit.session_name, hit.agent_folder, hit.stopped, hit.event_id, hit.preview]),
    [
      ["s-stopped", "Relay work", "/w/a", true, "$e9", "The tunnel is up"],
      ["s-live", "Docs", "/w/b", false, "$e3", "curl tunnel"],
    ]
  );
  assert.equal(result.results[0].stopped_at, "2026-10-28T01:47:00.000Z");
  assert.equal(result.results[0].open_url, userOrigin + "/app/sessions/s-stopped/chat?focus_event_id=%24e9");
  // Each match says how to continue its Session (review 4).
  assert.deepEqual(
    result.results.map((hit) => [hit.session_remaining, hit.session_next_batch]),
    [[3, "9.0"], [0, null]]
  );
});

test("--all-sessions polls a background slow search and returns the same CLI envelope", async () => {
  const { exitCode, calls, stdout, stderr } = await run(
    ["--all-sessions", "--query", "短"],
    call => call === 1
      ? { status: 202, body: { contract: "oysterun.background_message_search.v1", job_id: "job-cli", state: "running", poll_after_ms: 1 } }
      : { status: 200, body: { contract: "oysterun.background_message_search.v1", job_id: "job-cli", state: "complete", result: hostBody } }
  );
  assert.equal(exitCode, 0, stderr);
  assert.equal(calls.length, 2);
  assert.equal(new URL(calls[1].url).pathname, "/sessions/messages/search-jobs/job-cli");
  assert.ok(calls[0].headers["x-oysterun-search-client"]);
  assert.equal(calls[1].headers["x-oysterun-search-client"], calls[0].headers["x-oysterun-search-client"]);
  assert.equal(JSON.parse(stdout).result.count, 2);
});

test("--all-sessions --session-id continues one Session's matches by the same rules", async () => {
  const body = { contract: "oysterun.cross_session_search.v1", scope: "session", group: { ...hostBody.groups[0], next_cursor: "4.0" } };
  const { exitCode, calls, stdout, stderr } = await run(
    ["--all-sessions", "--session-id", "s-stopped", "--query", "tunnel", "--next-batch", "9.0"],
    body
  );
  assert.equal(exitCode, 0, stderr);
  const url = new URL(calls[0].url);
  assert.equal(url.pathname, "/sessions/messages/search");
  assert.deepEqual(Object.fromEntries(url.searchParams), { q: "tunnel", scope: "session", session_id: "s-stopped", cursor: "9.0" });
  const result = JSON.parse(stdout).result;
  assert.equal(result.scope, "all_sessions_one_session");
  assert.equal(result.session_hit_count, 4);
  assert.equal(result.next_batch, "4.0");
  assert.deepEqual(result.results.map((hit) => hit.event_id), ["$e9"]);
  const first = await run(["--all-sessions", "--session-id", "s-stopped", "--query", "tunnel"], body);
  assert.equal(new URL(first.calls[0].url).searchParams.has("cursor"), false);
  const bad = await run(["--all-sessions", "--session-id", "s-stopped", "--query", "tunnel", "--next-batch", "10"]);
  assert.notEqual(bad.exitCode, 0, "a Sessions-page next_batch is not a Session cursor");
  assert.equal(bad.calls.length, 0);
});

test("--next-batch continues with the next Sessions", async () => {
  const { calls } = await run(["--all-sessions", "--query", "tunnel", "--next-batch", "10"], { groups: [] });
  assert.equal(new URL(calls[0].url).searchParams.get("group_offset"), "10");
});

test("--all-sessions cannot be combined with a Session name, sender or limit; filters are not CLI options", async () => {
  for (const extra of [["--session-ref", "x"], ["--sender", "@a:x"], ["--limit", "5"]]) {
    const { exitCode, calls, stderr } = await run(["--all-sessions", "--query", "tunnel", ...extra]);
    assert.notEqual(exitCode, 0, extra.join(" "));
    assert.equal(calls.length, 0);
    assert.match(stderr, /cannot be combined/);
  }
  const bad = await run(["--all-sessions", "--query", "tunnel", "--next-batch", "abc"]);
  assert.notEqual(bad.exitCode, 0);
  assert.equal(bad.calls.length, 0);
});

test("without --all-sessions, chat search stays the current-Session search", async () => {
  const { calls } = await run(["--session-id", "s1", "--query", "tunnel"], { results: [] });
  assert.equal(new URL(calls.at(-1).url).pathname, "/session/messages/search");
});
