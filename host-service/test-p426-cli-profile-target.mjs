// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FETCH_ROUTE } from "./cli-test-route.mjs";
import {
  PRODUCT_CLI_USAGE,
  dispatchProductCommand,
  formatProductCliUsage,
  resolveTarget,
  runProductCli,
} from "./cli/product-cli.mjs";

// P426 kept explicit targets ahead of inherited state. P701/P702 retired the
// named CLI profile: each Host keeps its own login, and --profile fails before
// any login store read or network request.

function store(t, body) {
  const root = mkdtempSync(join(tmpdir(), "p426-cli-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "cli-profiles.json");
  writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body), { mode: 0o600 });
  return { OYSTERUN_CLI_PROFILE_PATH: path };
}

test("P426 explicit --host/--origin/--target win over inherited and saved state", (t) => {
  const env = { ...store(t, { version: 2, hosts: {}, profiles: {} }), OYSTERUN_HOST_ORIGIN: "https://current.test/" };
  for (const key of ["host", "origin", "target"]) {
    assert.equal(resolveTarget({ options: { [key]: "https://explicit.test/" }, env }).origin, "https://explicit.test");
  }
  assert.equal(resolveTarget({ options: { host: "https://same.test", origin: "https://same.test/" }, env }).origin, "https://same.test");
  for (const options of [{ host: "https://a.test", target: "https://b.test" }, { host: "" }, { host: "https://a.test/path" },
    { host: "https://user:pw@a.test" }, { host: "https://a.test?x=1" }, { host: "http://192.168.1.4:8802" }]) {
    assert.throws(() => resolveTarget({ options, env }), /Conflicting Host target|Host address is required|single HTTPS Host origin/, JSON.stringify(options));
  }
});

test("P701 --profile is rejected by every command before the store is read or a request is sent", async (t) => {
  // An unreadable store would fail on read; the retired flag must fail first.
  const env = store(t, "{not json");
  const modules = Object.keys(PRODUCT_CLI_USAGE);
  for (const module of modules) {
    const [action] = PRODUCT_CLI_USAGE[module][0][0].split(" ");
    let fetched = 0;
    let out = "";
    const code = await runProductCli({ transport: FETCH_ROUTE, argv: [module, action, "--profile", "x", "--json"], env,
      stdout: { write: s => { out += s; } }, stderr: { write: s => { out += s; } }, fetchFn: async () => { fetched++; throw Error("network"); } });
    assert.notEqual(code, 0, module);
    assert.equal(fetched, 0, module);
    assert.match(out, /--profile is retired\. Use auth login --host <Host URL>\./, module);
  }
  for (const action of ["login", "status", "logout"]) {
    await assert.rejects(dispatchProductCommand({ transport: FETCH_ROUTE, module: "auth", action, rest: [],
      options: { profile: "", password: "p" }, env, fetchFn: async () => { throw Error("network"); } }), /--profile is retired/);
  }
});

test("P701 usage no longer offers --profile; Session profile settings remain", () => {
  for (const module of Object.keys(PRODUCT_CLI_USAGE)) {
    const usage = formatProductCliUsage(module);
    assert.doesNotMatch(usage, /--profile <name>/, module);
  }
  const sessions = formatProductCliUsage("sessions");
  assert.match(sessions, /sessions profile get/);
  assert.match(sessions, /sessions profile update/);
  assert.match(formatProductCliUsage("auth"), /auth login \[--host <url>\]/);
});

test("P701 sessions profile get still reaches the Session settings route", async () => {
  const calls = [];
  const env = { OYSTERUN_HOST_ORIGIN: "http://127.0.0.1:9", OYSTERUN_CAPABILITY_TOKEN: "session-token", OYSTERUN_SESSION_ID: "s-current" };
  const result = await dispatchProductCommand({ transport: FETCH_ROUTE, module: "sessions", action: "profile", rest: ["get"], options: {}, env,
    fetchFn: async (url, init) => { calls.push({ url, init }); return Response.json({ session_id: "s-current" }); } });
  assert.equal(result.status, "session_profile");
  assert.ok(calls.length > 0);
  assert.ok(calls.every(call => call.init.headers["X-Oysterun-Capability-Auth"] === "runtime"));
});
