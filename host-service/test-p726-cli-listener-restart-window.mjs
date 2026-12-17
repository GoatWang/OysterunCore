// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P726: right after a Host restart the CLI said "Selected Host configuration does not match its listener" for
// about a minute (walk VM, 2026-12-03): the Host was down for a few seconds and then answered /health slower
// than the 150 ms identity probe while it restored Sessions. The selected Host's own pinned listener is now
// waited for; a listener with another key is still refused at once (P702).
import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachHostListenerIdentity } from "./host-listener-identity.mjs";
import { selectHostRoute } from "./cli/host-route.mjs";

const roots = [];
function root() { const dir = mkdtempSync(join(tmpdir(), "p726-")); roots.push(dir); return dir; }
test.after(() => roots.forEach(dir => rmSync(dir, { recursive: true, force: true })));

// A Host listener with the P702 identity; healthDelay makes /health slow like a Host restoring Sessions.
async function startHost(dir, { port = 0, healthDelay = 0 } = {}) {
  let identity;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://host");
    if (url.pathname === "/health") {
      if (healthDelay) await new Promise(resolve => setTimeout(resolve, healthDelay));
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ status: "ok", ...(url.searchParams.has("cli_identity") ? { cli_listener: identity.describe() } : {}) }));
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, path: url.pathname, encrypted: Boolean(req.socket.encrypted) }));
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", resolve); });
  identity = attachHostListenerIdentity(server, { root: dir, port: server.address().port,
    registration: () => null, addresses: () => ({ host_origins: [] }) });
  return { server, identity, port: server.address().port };
}
const stop = host => new Promise(resolve => { host.server.closeAllConnections?.(); host.server.close(resolve); });
const target = binding => ({ origin: `http://127.0.0.1:${binding.port}`, binding, requireLocal: true, legacyRuntime: false, profile: null });

async function viaRoute(route) {
  const response = await route.request("/sessions", { method: "GET", headers: {} });
  route.close?.();
  return response.json();
}

test("a Host that is restarting is reached once it is back, not refused as a mismatch", async () => {
  const dir = root();
  const first = await startHost(dir);
  const binding = first.identity.binding();
  await stop(first);
  // The Host is down (connection refused) and comes back on the same port and key 1.2 s later.
  let second;
  const back = setTimeout(async () => { second = await startHost(dir, { port: binding.port }); }, 1200);
  try {
    const started = Date.now();
    const route = await selectHostRoute(target(binding), { restartWaitMs: 8000, restartRetryMs: 100 });
    assert.ok(Date.now() - started >= 1000, "waited for the restart");
    assert.equal(route.hostId, binding.host_id);
    assert.deepEqual(await viaRoute(route), { ok: true, path: "/sessions", encrypted: true });
  } finally { clearTimeout(back); if (second) await stop(second); }
});

test("a Host whose /health is slow while it restores Sessions is still reached", async () => {
  const dir = root();
  const host = await startHost(dir, { healthDelay: 400 });
  try {
    const binding = host.identity.binding();
    const route = await selectHostRoute(target(binding), { restartWaitMs: 3000, restartRetryMs: 100 });
    assert.equal((await viaRoute(route)).encrypted, true);
    // The previous fixed 150 ms identity probe sees no listener here.
    await assert.rejects(selectHostRoute(target(binding), { bindingProbeMs: 150, restartWaitMs: 300, restartRetryMs: 100 }),
      /not answering on its local listener/);
  } finally { await stop(host); }
});

test("a Host that stays down gets a clear message after the bounded wait", async () => {
  const dir = root();
  const host = await startHost(dir);
  const binding = host.identity.binding();
  await stop(host);
  const started = Date.now();
  await assert.rejects(selectHostRoute(target(binding), { restartWaitMs: 600, restartRetryMs: 100 }),
    new RegExp(`The selected Host is not answering on its local listener \\(port ${binding.port}\\)\\. It may be restarting`));
  const waited = Date.now() - started;
  assert.ok(waited >= 600 && waited < 5000, `bounded wait ${waited} ms`);
});

test("another listener on the Host's port is still refused at once (P702 wrong-Host protection)", async () => {
  const dir = root();
  const host = await startHost(dir);
  const binding = host.identity.binding();
  await stop(host);
  const stranger = await startHost(root(), { port: binding.port });
  try {
    assert.notEqual(stranger.identity.binding().pin, binding.pin);
    const started = Date.now();
    await assert.rejects(selectHostRoute(target(binding), { restartWaitMs: 8000, restartRetryMs: 100 }),
      /Selected Host configuration does not match its listener/);
    assert.ok(Date.now() - started < 3000, "no waiting for a listener that answered with another key");
  } finally { await stop(stranger); }
});

test("an ordinary web server answering on the Host's port is refused at once, whatever it replies", async () => {
  const dir = root();
  const host = await startHost(dir);
  const binding = host.identity.binding();
  await stop(host);
  const replies = [
    [404, { "Content-Type": "text/html" }, "<html><body>Not Found</body></html>"],
    [302, { Location: "http://127.0.0.1:1/elsewhere" }, ""],
    [200, { "Content-Type": "text/html" }, "<html><body>Welcome</body></html>"],
  ];
  for (const [status, headers, body] of replies) {
    const requests = [];
    const web = http.createServer((req, res) => { requests.push(req.headers.authorization || null); res.writeHead(status, headers); res.end(body); });
    await new Promise((resolve, reject) => { web.once("error", reject); web.listen(binding.port, "127.0.0.1", resolve); });
    try {
      const started = Date.now();
      await assert.rejects(selectHostRoute(target(binding), { restartWaitMs: 8000, restartRetryMs: 100 }),
        /Selected Host configuration does not match its listener/, `HTTP ${status}`);
      assert.ok(Date.now() - started < 3000, `HTTP ${status}: no waiting for a listener that answered`);
      assert.ok(requests.length > 0 && requests.every(auth => auth === null), `HTTP ${status}: probed without a credential`);
    } finally { await new Promise(resolve => { web.closeAllConnections?.(); web.close(resolve); }); }
  }
});
