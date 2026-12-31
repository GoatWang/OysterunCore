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

// P407: every Host notification sender carries the Host Preferences "App notification sound" switch to Cloud as
// sound_enabled (true when ON or unset, false when OFF): the test notification and the Agent notification
// (server.mjs, through the real HTTP routes), the reply (ApnsCompleteMessageDispatcher) and Mail
// (ApnsMailNotificationDispatcher). The switch is set through the real PUT /dev/preferences the Preferences UI uses.
// "Cloud" is a local recorder of the Host's candidate requests; nothing here contacts production Cloud.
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
          host_id: "host-p407",
          registration_epoch: "ep_p407_1",
          policy_revision: 1,
          rollout_mode: "switched_to_v2",
          targets: [
            {
              installation_id: "inst-p407-phone",
              platform: "ios",
              display_label: "iPhone · P407",
              short_code: "P407",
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
const deviceToken = `p407-${randomBytes(8).toString("hex")}`;
process.env.OYSTERUN_BACKEND_URL = cloudUrl;
process.env.OYSTERUN_DEVICE_TOKEN = deviceToken;

const { hashDashboardPassword } = await import("./dashboard-password.mjs");
const { readConfig } = await import("./config.mjs");
const { ApnsCompleteMessageDispatcher } = await import("./apns-complete-message-dispatcher.mjs");
const { ApnsMailNotificationDispatcher } = await import("./mail-notification-dispatcher.mjs");
const { cloudNotificationSoundEnabled } = await import("./notification-sound.mjs");
const { COMPLETE_MESSAGE_PROVIDER_COMPLETION_MARKER, COMPLETE_MESSAGE_PROVIDER_COMPLETION_PENDING_STATE } =
  await import("./provider-completion-notification-contract.mjs");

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
const browseRoot = mkdtempSync(join(tmpdir(), "p407-browse-"));
writeFileSync(
  join(configDir, "config.json"),
  JSON.stringify(
    {
      port,
      display_name: "P407 test Host",
      dashboard_user: "p407",
      dashboard_password_hash: hashDashboardPassword(password),
      default_browse_path: browseRoot,
    },
    null,
    2
  ),
  { mode: 0o600 }
);

const base = `http://127.0.0.1:${port}`;
const logPath = join(configDir, "p407-server.log");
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
  const api = (path, method = "GET", body) =>
    fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });

  // A Host config without the setting counts as ON (the config default).
  check("unset setting -> sound_enabled true", cloudNotificationSoundEnabled({}) === true, {});
  check("missing config -> sound_enabled true", cloudNotificationSoundEnabled(undefined) === true, {});

  for (const enabled of [true, false]) {
    const mode = enabled ? "ON" : "OFF";
    const put = await api("/dev/preferences", "PUT", { notification_sound_app_enabled: enabled });
    assert.equal(put.status, 200, `PUT /dev/preferences ${mode}`);
    assert.equal(readConfig().notification_sound_app_enabled, enabled, `switch ${mode} persisted to Host config`);
    const sent = (sender) => candidates.filter((item) => item.sender === sender && item.mode === mode);
    const tag = (sender) => {
      for (const item of candidates) if (!item.sender) Object.assign(item, { sender, mode });
    };

    const test = await api("/devices/push/test", "POST", { installation_id: "inst-p407-phone" });
    assert.equal(test.status, 200, `test notification ${mode}: ${await test.clone().text()}`);
    tag("test_notification");
    const agent = await api("/notifications/send", "POST", { title: "P407 Agent", body: `Agent notification ${mode}` });
    assert.equal(agent.status, 200, `Agent notification ${mode}: ${await agent.clone().text()}`);
    tag("agent_notification");

    const getHostConfig = () => ({ ...readConfig(), backend_url: cloudUrl, device_token: deviceToken });
    const turnId = `p407-turn-${mode}`;
    const reply = new ApnsCompleteMessageDispatcher({
      configDir,
      getHostConfig,
      getSession: () => ({ sessionName: "P407 test" }),
      logger: { log() {}, warn() {} },
    });
    reply.rememberProviderTurnTerminalState(turnId, { successful: true });
    const replyResult = await reply.dispatchCommittedProviderOutputMatrixEvent({
      type: "m.room.message",
      room_id: "!p407:localhost",
      sender: "@oysterun-provider:localhost",
      event_id: `$p407-reply-${mode}`,
      content: {
        msgtype: "m.text",
        body: `Reply ${mode}`,
        "org.oysterun.semantic.v1": {
          semantic_type: "message.assistant",
          semantic_category: "message.assistant",
          semantic_id: `p407-sem-${mode}`,
          host_session_id: "p407-session",
          matrix_room_id: "!p407:localhost",
          assistant_content_hash: `p407-hash-${mode}`,
          provider_turn_id: turnId,
          provider_completion_marker: COMPLETE_MESSAGE_PROVIDER_COMPLETION_MARKER,
          provider_completion_state: COMPLETE_MESSAGE_PROVIDER_COMPLETION_PENDING_STATE,
          provider_completion_success_required: true,
          provider_completion_turn_id: turnId,
        },
      },
      unsigned: { host_session_id: "p407-session", committed_transcript_truth: "matrix_room_timeline" },
    });
    assert.equal(replyResult.ok, true, `reply ${mode}: ${JSON.stringify(replyResult)}`);
    tag("reply");
    const mail = new ApnsMailNotificationDispatcher({ configDir, getHostConfig, logger: { log() {}, warn() {} } });
    const mailResult = await mail.dispatchCommittedMailItem({
      id: `p407-mail-${mode}`,
      recipient_user_id: "host_owner",
      title: `Mail ${mode}`,
      summary: "P407 mail",
      body_markdown: "P407 mail body",
      created_at: new Date().toISOString(),
    });
    assert.equal(mailResult.ok, true, `Mail ${mode}: ${JSON.stringify(mailResult)}`);
    tag("mail");

    for (const sender of ["test_notification", "agent_notification", "reply", "mail"]) {
      const rows = sent(sender);
      check(
        `${sender} ${mode}: one candidate with sound_enabled ${enabled}`,
        rows.length === 1 && rows[0].body.sound_enabled === enabled,
        rows.map((row) => row.body)
      );
      check(
        `${sender} ${mode}: candidate authenticated with the Host device token`,
        rows.length === 1 && rows[0].authorization === `Bearer ${deviceToken}`,
        rows.length
      );
    }
  }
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
