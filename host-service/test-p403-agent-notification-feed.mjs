// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

// P403: an Agent `notifications send` reaches the open web pages (Host and Chat pages) through the Host feed
// /notifications/agent, like Mail through /notifications/mail, whether or not Cloud push is set up; the Cloud
// candidate is unchanged. Real server.mjs on a scratch port; "Cloud" is a local recorder of the Host's candidate
// requests; nothing here contacts production Cloud.
const hostService = dirname(fileURLToPath(import.meta.url));
const configDir = process.env.OYSTERUN_CONFIG_DIR;
assert(configDir, "run through the isolation runner (scratch OYSTERUN_CONFIG_DIR)");
assert(!configDir.endsWith("/.oysterun"), "refusing a non-scratch config dir");
mkdirSync(configDir, { recursive: true });

const candidates = [];
const cloud = createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => (raw += chunk));
  req.on("end", () => {
    if (req.method === "GET" && req.url.startsWith("/api/v2/notifications/targets")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          contract_version: "v2",
          cloud_stage: "prod",
          host_id: "host-p403",
          registration_epoch: "ep_p403_1",
          policy_revision: 1,
          rollout_mode: "switched_to_v2",
          targets: [
            {
              installation_id: "inst-p403-phone",
              platform: "ios",
              display_label: "iPhone · P403",
              short_code: "P403",
              enabled: true,
              target_policy_version: 1,
              registered: true,
              permission_state: "authorized",
              active_grant_sources: ["paired_qr"],
              updated_at: "2027-01-01T00:00:00Z",
            },
          ],
        })
      );
      return;
    }
    if (req.method === "POST" && req.url.startsWith("/api/v2/notifications/candidates")) {
      candidates.push({ authorization: req.headers.authorization, body: JSON.parse(raw) });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ contract_version: "v2", accepted: true, disposition: "accepted", candidate_id: `cand-${candidates.length}`, selected_token_count: 1, submitted_provider_count: 1, skipped_count: 0 }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });
});
await new Promise((resolve) => cloud.listen(0, "127.0.0.1", resolve));
const cloudUrl = `http://127.0.0.1:${cloud.address().port}`;
const deviceToken = `p403-${randomBytes(8).toString("hex")}`;
process.env.OYSTERUN_BACKEND_URL = cloudUrl;
process.env.OYSTERUN_DEVICE_TOKEN = deviceToken;

const { hashDashboardPassword } = await import("./dashboard-password.mjs");

async function freePort() {
  const server = createNetServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  assert.notEqual(port, 8802);
  return port;
}

const password = randomBytes(18).toString("base64url");
const port = await freePort();
const browseRoot = mkdtempSync(join(tmpdir(), "p403-browse-"));
writeFileSync(
  join(configDir, "config.json"),
  JSON.stringify(
    {
      port,
      display_name: "P403 test Host",
      dashboard_user: "p403",
      dashboard_password_hash: hashDashboardPassword(password),
      default_browse_path: browseRoot,
    },
    null,
    2
  ),
  { mode: 0o600 }
);

const base = `http://127.0.0.1:${port}`;
const logPath = join(configDir, "p403-server.log");
const logFd = openSync(logPath, "a");
const host = spawn(process.execPath, ["server.mjs"], {
  cwd: hostService,
  env: { ...process.env, OYSTERUN_PORT: String(port), OYSTERUN_BOUNDARY_TEST: "1" },
  stdio: ["ignore", logFd, logFd],
});
closeSync(logFd);

const results = [];
const check = (name, condition, detail) => {
  results.push({ name, ok: Boolean(condition) });
  console.log(`${condition ? "ok" : "not ok"} - ${name}${condition ? "" : ` ${JSON.stringify(detail)}`}`);
};

try {
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (host.exitCode !== null) throw new Error(`scratch Host exited:\n${readFileSync(logPath, "utf8").slice(-2000)}`);
    try {
      if ((await fetch(`${base}/health`)).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("scratch Host health timeout");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const login = await fetch(`${base}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  assert.equal(login.status, 200, "dashboard login");
  const { token } = await login.json();
  const send = (body) =>
    fetch(`${base}/notifications/send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  // A feed socket that records every frame it receives.
  async function openFeed(path, { cookieToken = token, queryToken = null } = {}) {
    const frames = [];
    const query = queryToken ? `?token=${encodeURIComponent(queryToken)}` : "";
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}${query}`, {
      headers: cookieToken
        ? { Cookie: `oysterun_dashboard_token=${encodeURIComponent(cookieToken)}` }
        : {},
    });
    const closed = new Promise((resolve) => ws.on("close", (code) => resolve(code)));
    ws.on("message", (data) => frames.push(JSON.parse(String(data))));
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    return { ws, frames, closed };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
  const agentFrames = (feed) => feed.frames.filter((frame) => frame.type === "agent_notification");

  const agentFeed = await openFeed("/notifications/agent");
  const mailFeed = await openFeed("/notifications/mail");
  const replyFeed = await openFeed("/notifications/complete-message");
  await settle();
  check(
    "agent feed: authenticated socket gets the status and heartbeat frames",
    agentFeed.frames.some((frame) => frame.type === "status" && frame.source === "agent_notification_sent" && frame.active === true) &&
      agentFeed.frames.some((frame) => frame.type === "feed.heartbeat"),
    agentFeed.frames
  );

  const sent = await send({ title: "P403 Agent", body: "Agent notification body", url: "/app/mail", dedupe_key: "p403-agent-1" });
  check("notifications send still answers notification_sent", sent.status === 200 && (await sent.json()).status === "notification_sent", sent.status);
  await settle();
  // R1027-OW5: every committed frame also carries the replay cursor of this feed.
  const agentFeedInstance = agentFeed.frames.find((frame) => frame.type === "status")?.feed_instance;
  check(
    "agent feed: status frame names the replay instance",
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(agentFeedInstance || ""),
    agentFeed.frames
  );
  check(
    "agent feed: one agent_notification frame with key, title, body, route and replay cursor",
    JSON.stringify(agentFrames(agentFeed)) ===
      JSON.stringify([
        {
          type: "agent_notification",
          source: "agent_notification_sent",
          candidate: { key: "p403-agent-1", title: "P403 Agent", body: "Agent notification body", url: "/app/mail" },
          feed_instance: agentFeedInstance,
          feed_seq: 1,
        },
      ]),
    agentFrames(agentFeed)
  );
  check(
    "Cloud still receives the same candidate (cli_notification, same dedupe key)",
    candidates.length === 1 &&
      candidates[0].body.semantic_type === "cli_notification" &&
      candidates[0].body.dedupe_key === "p403-agent-1" &&
      candidates[0].body.body === "Agent notification body",
    candidates.map((item) => item.body)
  );
  check(
    "Mail and reply feeds carry no Agent frame",
    agentFrames(mailFeed).length === 0 && agentFrames(replyFeed).length === 0,
    { mail: mailFeed.frames, reply: replyFeed.frames }
  );

  const defaults = await send({ body: "Default title and route" });
  check("send without title/route/key accepted", defaults.status === 200, defaults.status);
  await settle();
  const defaultFrame = agentFrames(agentFeed)[1]?.candidate;
  check(
    "default title Oysterun, route /app and a generated key",
    defaultFrame?.title === "Oysterun" &&
      defaultFrame?.url === "/app" &&
      /^cli-notification-(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(
        defaultFrame?.key || ""
      ),
    defaultFrame
  );

  const dryRun = await send({ body: "Dry run", dry_run: true });
  check("dry run answers notification_send_dry_run", dryRun.status === 200 && (await dryRun.json()).status === "notification_send_dry_run", dryRun.status);
  const empty = await send({ title: "No body" });
  check("send without body is rejected (400)", empty.status === 400, empty.status);
  await settle();
  check("dry run and rejected send reach no web page", agentFrames(agentFeed).length === 2, agentFrames(agentFeed));

  const rejected = await openFeed("/notifications/agent", {
    cookieToken: null,
    queryToken: token,
  }).catch((error) => ({ error }));
  const rejectedCode = rejected.error ? 4001 : await rejected.closed;
  check(
    "agent feed rejects even a valid dashboard token in the query",
    rejectedCode === 4001 && (rejected.error || rejected.frames.every((frame) => frame.type === "error")),
    rejected.frames || String(rejected.error)
  );

  for (const feed of [agentFeed, mailFeed, replyFeed]) feed.ws.close();
} finally {
  host.kill("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  if (host.exitCode === null) host.kill("SIGKILL");
  await new Promise((resolve) => cloud.close(resolve));
  rmSync(browseRoot, { recursive: true, force: true });
}
const failed = results.filter((result) => !result.ok);
console.log(`# pass ${results.length - failed.length}`);
console.log(`# fail ${failed.length}`);
if (failed.length) process.exit(1);
