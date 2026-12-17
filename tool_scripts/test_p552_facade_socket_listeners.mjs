// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
// P552 (release check B24): every Matrix facade request left one 'close'
// listener on its keep-alive socket, so a Chat's many requests on one
// connection logged MaxListenersExceededWarning. Real sockets: the listener
// count stays flat across requests, no warning, and P506's revocation still
// ends a request that is open on a token.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import http from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "oysterun-p552-"));
after(() => rmSync(root, { recursive: true, force: true }));
for (const key of Object.keys(process.env)) if (key.startsWith("OYSTERUN_")) delete process.env[key];
process.env.OYSTERUN_CONFIG_DIR = join(root, "host");
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(root, "matrix", "homeserver.db");
mkdirSync(process.env.OYSTERUN_CONFIG_DIR, { recursive: true });
writeFileSync(join(process.env.OYSTERUN_CONFIG_DIR, "config.json"), JSON.stringify({ port: 39552 }));
const {
  authenticateRouteCMatrixFacadeRequest,
  issueRouteCMatrixFacadeCredential,
  revokeAllRouteCMatrixFacadeTokens,
} = await import("../host-service/matrix-credential-issuer.mjs");

const claims = { _dashboardAuth: true, user_id: "dashboard-admin" };
const issue = (id) => issueRouteCMatrixFacadeCredential({
  binding: { host_session_id: id, host_agent_id: "p552-agent", matrix_room_id: `!${id}:p552.test`, matrix_user_id: "@human:p552.test" },
  hostOrigin: "http://p552.test",
  claims,
}).accessToken;

const warnings = [];
process.on("warning", (warning) => warnings.push(warning));

async function facadeServer({ hold = () => false } = {}) {
  const sockets = new Map();
  const server = http.createServer((req, res) => {
    const auth = authenticateRouteCMatrixFacadeRequest(req, { url: new URL(req.url, "http://p552.test") });
    if (!sockets.has(req.socket)) sockets.set(req.socket, sockets.size + 1);
    if (hold(req)) return; // a /sync long-poll that stays open
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      ok: auth.ok,
      socket: sockets.get(req.socket),
      close_listeners: req.socket.listenerCount("close"),
    }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: server.address().port };
}

function get(port, path, token, agent) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path, agent, headers: { authorization: `Bearer ${token}` } }, (res) => {
      let body = "";
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve(JSON.parse(body)));
    });
    req.on("error", reject);
  });
}

test("P552 many facade requests on one keep-alive socket leave no listeners behind", async () => {
  const token = issue("s1");
  const { server, port } = await facadeServer();
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const results = [];
    for (let i = 0; i < 25; i += 1) results.push(await get(port, `/_matrix/client/v3/sync?since=${i}`, token, agent));
    assert.ok(results.every((result) => result.ok), "every request is authenticated");
    assert.deepEqual(new Set(results.map((result) => result.socket)), new Set([1]), "all requests share one socket");
    const counts = results.map((result) => result.close_listeners);
    assert.equal(Math.max(...counts), Math.min(...counts), `close listeners grew: ${counts.join(",")}`);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(warnings.filter((warning) => warning.name === "MaxListenersExceededWarning").map(String), []);
  } finally {
    agent.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("P552 revocation still ends a request that is open on a token", async () => {
  const token = issue("s2");
  const { server, port } = await facadeServer({ hold: (req) => req.url.startsWith("/_matrix/client/v3/sync") });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const open = new Promise((resolve) => {
      const req = http.get({ host: "127.0.0.1", port, path: "/_matrix/client/v3/sync", agent, headers: { authorization: `Bearer ${token}` } });
      req.on("error", (error) => resolve(error.code));
      req.on("response", () => resolve("answered"));
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(revokeAllRouteCMatrixFacadeTokens().closed_request_count, 1);
    assert.equal(await open, "ECONNRESET", "the held request ends when its token is revoked");
  } finally {
    agent.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});
