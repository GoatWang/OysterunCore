// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { FETCH_ROUTE } from "./cli-test-route.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, after } from "node:test";
import { dispatchProductCommand, parseCliArgv, runProductCli } from "./cli/product-cli.mjs";

const scratch = mkdtempSync(join(tmpdir(), "p395-"));
const html = join(scratch, "mail.html");
writeFileSync(html, "<p>P395 fixture</p>");
after(() => rmSync(scratch, { recursive: true, force: true }));
const env = {
  ...process.env,
  OYSTERUN_HOST_ORIGIN: "http://127.0.0.1:1",
  OYSTERUN_CAPABILITY_TOKEN: "fixture-capability",
  OYSTERUN_SESSION_ID: "caller",
  OYSTERUN_AGENT_ID: "fixture-agent",
};
const flags = ["--session-id", "--session-ref", "--session"];
// Inventory includes less visible consumers: history resume, callbacks,
// runtime Telegram status, scheduler target selection and Mail attribution.
const commands = [
  ["sessions", "status"], ["sessions", "url"],
  ["sessions", "profile", "get"], ["sessions", "profile", "update", "--notifications-enabled", "false"],
  ["sessions", "rename", "--session-name", "Renamed"],
  ...["stop", "interrupt", "restart", "resume"].map(a => ["sessions", a]),
  ...["get", "enable", "disable", "update"].map(a => ["sessions", "telegram", a]),
  ["chat", "send", "--text", "fixture"], ["chat", "recent"], ["chat", "messages"],
  ["chat", "messages-around", "--event-id", "$fixture"], ["chat", "search", "--query", "fixture"],
  ...["get", "list", "cancel"].map(a => ["chat", "callback", a, "--id", "callback-fixture"]),
  ["chat", "loop", "list"], ["chat", "loop", "create", "--interval", "1m", "--text", "fixture"],
  ...["update", "enable", "disable", "delete"].map(a => ["chat", "loop", a, "--loop-id", "loop-fixture"]),
  ["scheduler", "create", "--name", "fixture", "--prompt", "fixture"],
  ...["update", "enable", "disable", "delete"].map(a => ["scheduler", a, "--schedule-id", "schedule-fixture"]),
  ["mail", "send", "--title", "fixture", "--html-file", html],
  ["mail", "update", "--mail-id", "mail-fixture", "--title", "fixture"],
  ["telegram", "status"],
];

async function run(argv, runtime = env) {
  let out = "", err = "";
  const calls = [];
  const code = await runProductCli({ transport: FETCH_ROUTE, argv, env: runtime,
    stdout: { write: text => { out += text; } },
    stderr: { write: text => { err += text; } },
    fetchFn: async (address, init) => {
      const url = new URL(address);
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), method: init.method, body });
      let data = { status: "ok", session_id: url.searchParams.get("session_id") || "other", agent_id: "fixture-agent", results: [] };
      if (url.pathname === "/sessions/history") data = { sessions: ["caller", "other"].map(session_id => ({
        session_id, session_name: session_id === "other" ? "Other Session" : "Caller Session",
        agent_id: "fixture-agent", runtime: "codex", provider: "codex", model: "gpt-6-astra",
        agent_folder: scratch,
      })) };
      return { ok: true, status: 200, text: async () => JSON.stringify(data) };
    },
  });
  return { code, out, err, calls };
}

for (const command of commands) {
  const label = command.slice(0, command[2]?.startsWith("--") ? 2 : 3).join(" ");
  test(`${label}: every explicit empty target fails before fetch`, async () => {
    for (const flag of flags) {
      const invalid = [
        [flag], [flag, ""], [flag, "  \t\n"], [`${flag}=`], [`${flag}=  `],
        [flag, "", flag, "other"], [flag, "other", flag, ""],
        ["--session-id", "other", flag, "  "],
      ];
      for (const target of invalid) {
        for (const mode of ["--dry-run", "--confirm"]) {
          const r = await run([...command, ...target, mode, "--json"]);
          assert.equal(r.code, 2, `${label} ${JSON.stringify(target)} ${mode}`);
          assert.equal(r.out, "");
          assert.equal(JSON.parse(r.err).error.message, `${flag} requires a value`);
          assert.equal(r.calls.length, 0, "no lookup, mutation or other Host request");
        }
      }
    }
  });
  test(`${label}: omission and valid targets preserve dispatch`, async () => {
    for (const target of [[], ["--session-id", "other"], ["--session-ref", "Other Session"], ["--session", "Other Session"]]) {
      const r = await run([...command, ...target, "--confirm", "--json"]);
      assert.equal(r.code, 0, `${label} ${JSON.stringify(target)}: ${r.err}`);
      assert.equal(r.err, "");
      assert.ok(r.calls.length > 0, `${label} should reach the existing Host route`);
      // P671: sessions url and chat search then read GET /health for the Host address.
      const request = r.calls.filter((call) => call.path !== "/health").at(-1);
      const payload = request.body || request.query;
      const selectedId = target.length ? "other" : "caller";
      if (command[0] === "mail") {
        const absent = command[1] === "update" ? undefined : "";
        assert.equal(payload.session_id, target[0] === "--session-id" ? "other" : absent);
      } else if (command[0] === "scheduler") {
        assert.equal(payload.saved_session_id, command[1] === "create" ? selectedId : undefined);
      } else if (command[1] === "resume" || command[1] === "callback") {
        assert.equal(payload.session_id, selectedId);
      } else if (target.length && target[0] !== "--session-id") {
        assert.equal(payload.session_ref, "Other Session");
        assert.equal(payload.session_id, undefined);
      } else {
        assert.equal(payload.session_id, selectedId);
        assert.equal(payload.session_ref, undefined);
      }
    }
  });
}

test("stop/interrupt/restart preserve exact default and explicit target requests", async () => {
  for (const action of ["stop", "interrupt", "restart"]) {
    for (const [target, expected] of [
      [[], { session_id: "caller" }], [["--session-id", "other"], { session_id: "other" }],
      [["--session-ref", "Other Session"], { session_ref: "Other Session" }],
      [["--session", "Other Session"], { session_ref: "Other Session" }],
    ]) {
      for (const mode of ["--dry-run", "--confirm"]) {
        const r = await run(["sessions", action, ...target, mode, "--json"]);
        assert.equal(r.code, 0);
        if (mode === "--dry-run") {
          assert.equal(r.calls.length, 0);
          assert.deepEqual(JSON.parse(r.out).result.request, { method: "POST", path: `/session/${action}`, body: expected });
        } else {
          assert.equal(r.calls.length, 1);
          assert.deepEqual(r.calls[0], { path: `/session/${action}`, method: "POST", query: {}, body: expected });
        }
      }
    }
  }
});

test("missing final value, help precedence, delimiter and existing duplicate precedence", async () => {
  for (const flag of flags) {
    const r = await run(["sessions", "stop", "--json", "--confirm", flag]);
    assert.equal(r.code, 2); assert.equal(r.calls.length, 0);
    assert.equal(JSON.parse(r.err).error.message, `${flag} requires a value`);
    for (const help of ["--help", "-h"]) {
      const h = await run(["sessions", "stop", flag, help, "--confirm"]);
      assert.equal(h.code, 0); assert.equal(h.calls.length, 0); assert.equal(h.err, "");
    }
  }
  const literal = parseCliArgv(["chat", "send", "--text=--session-id", "--", "--session-ref"]);
  assert.equal(literal.options.text, "--session-id"); assert.equal(literal.options.sessionRef, undefined);
  const r = await run(["sessions", "stop", "--session-id", "first", "--session-id", "other", "--confirm"]);
  assert.equal(r.code, 0); assert.deepEqual(r.calls[0].body, { session_id: "other" });
});

test("empty option validation also protects direct dispatch and external operators", async () => {
  for (const key of ["sessionId", "sessionRef", "session"]) {
    for (const value of [true, false, "", "  ", undefined, null]) {
      let calls = 0;
      await assert.rejects(dispatchProductCommand({ transport: FETCH_ROUTE, module: "sessions", action: "stop", rest: [],
        options: { [key]: value, confirm: true }, env,
        fetchFn: async () => { calls++; throw Error("must not fetch"); },
      }), error => error.exitCode === 2 && /requires a value/.test(error.message));
      assert.equal(calls, 0);
    }
  }
  const outside = { ...env }; delete outside.OYSTERUN_SESSION_ID;
  const r = await run(["sessions", "stop", "--session-ref=", "--confirm", "--json"], outside);
  assert.equal(r.code, 2); assert.equal(r.calls.length, 0);
  assert.equal(JSON.parse(r.err).error.message, "--session-ref requires a value");
  const absent = await run(["sessions", "stop", "--confirm", "--json"], outside);
  assert.equal(absent.code, 2); assert.equal(absent.calls.length, 0);
  assert.equal(JSON.parse(absent.err).error.message, "session id or session ref is required");
});

test("real CLI exits 2 without fetch for each destructive command and target alias", () => {
  const marker = join(scratch, "fetch-called");
  const preload = join(scratch, "fetch-guard.mjs");
  writeFileSync(preload, `import {writeFileSync} from 'node:fs'; globalThis.fetch=async()=>{writeFileSync(${JSON.stringify(marker)},'called');throw Error('unexpected fetch');};`);
  const cli = fileURLToPath(new URL("../bin/oysterun.mjs", import.meta.url));
  for (const action of ["stop", "interrupt", "restart"]) {
    for (const flag of flags) {
      for (const mode of ["--confirm", "--dry-run"]) {
        const result = spawnSync(process.execPath, ["--import", preload, cli, "sessions", action, flag, "", mode, "--json"], {
          env, encoding: "utf8", timeout: 10_000,
        });
        assert.equal(result.status, 2, result.stderr);
        assert.equal(result.stdout, "");
        assert.equal(JSON.parse(result.stderr).error.message, `${flag} requires a value`);
        assert.equal(existsSync(marker), false);
      }
    }
  }
});
