// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// P772 (Owner 2026-12-07: "改成跟更新一樣。重啟前先檢查，發現資料夾不見就先告訴使用者，讓他處理完再重啟。兩個按鈕的做法一致"):
// a restart the user asks for (Restart Host, service:restart with or without --restore-sessions) refuses a
// running Session whose folder was deleted before anything stops, with the update's message; restarts and
// restores the user did not ask for keep P361's skip.

const root = mkdtempSync(join(tmpdir(), "oysterun-p772-restart-check-"));
const configDir = join(root, "host");
mkdirSync(configDir, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;
test.after(() => rmSync(root, { recursive: true, force: true }));

const { ensureLocalServiceControlToken, LOCAL_SERVICE_CONTROL_HEADER } = await import("./service-control-token.mjs");
const { buildLifecycleResult } = await import("./lifecycle-result.mjs");
const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
const service = readFileSync(new URL("../tool_scripts/oysterun_release_service.sh", import.meta.url), "utf8");
const cli = fileURLToPath(new URL("./cli/run-host-lifecycle.mjs", import.meta.url));
const MESSAGE = 'the folder of Session "notes" (/x/notes) no longer exists, so Oysterun cannot keep that Session through the restart. Stop that Session or put the folder back first';

function runCheck(port) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, "--action", "check"], {
      env: { ...process.env, OYSTERUN_CONFIG_DIR: configDir, OYSTERUN_PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("exit", (code) => resolve({ code, stderr }));
  });
}

async function withHost(handler, run) {
  const seen = [];
  const host = createServer((req, res) => { seen.push({ method: req.method, url: req.url, token: req.headers[LOCAL_SERVICE_CONTROL_HEADER.toLowerCase()] }); handler(req, res); });
  await new Promise((resolve) => host.listen(0, "127.0.0.1", resolve));
  try { return await run(host.address().port, seen); } finally { await new Promise((resolve) => host.close(resolve)); }
}

test("one check: Update & Restart, Restart Host and the terminal restart use the same Session-folder refusal", () => {
  assert.match(server, /function isMissingSessionFolder\(row\) \{\n  return Boolean\(row\?\.agent_folder\) && !existsSync\(row\.agent_folder\);/);
  assert.match(server, /if \(error\.code === "ENOENT" && isMissingSessionFolder\(row\)\) return missingSessionFolderRow\(row\);/);
  // Preparation of both Update & Restart and Restart Host (scheduleHostRestartPrepared -> prepareHostContinuity).
  assert.match(server, /assertSessionFoldersAvailable\(baseline\.sessions\.filter\(\(row\) => row\.observation_error === "agent_folder_missing"\)\);\n  compareContinuityIdentities\(/);
  assert.match(server, /function scheduleHostRestartPrepared[\s\S]{0,900}prepareHostContinuity\(\{ operationId, targetVersion: currentVersion, toolchain, transactionKind: "restart_only"/);
  assert.match(server, /function checkUserRestartSessionFolders\(\) \{\n  assertSessionFoldersAvailable\(sessionManager\.snapshotHostRestartState\(\)\n\s+\.filter\(\(row\) => \(row\.alive_before_restart \|\| row\.ready_before_restart\) && isMissingSessionFolder\(row\)\)/);
  assert.equal((server.match(/assertSessionFoldersAvailable\(/g) || []).length, 3, "defined once, used by preparation and the restart check");
  assert.equal((server.match(/no longer exists, so Oysterun cannot keep/g) || []).length, 1, "one message");
  // The check route sits with the local service-control lifecycle routes and changes nothing.
  assert.match(server, /\(req\.method === "POST" && path === "\/admin\/restart-check"\)\n\s+\) \{\n\s+const serviceControlClaims = authenticateLocalServiceControlRequest\(req\);/);
  assert.match(server, /if \(path === "\/admin\/restart-check"\) \{\n\s+try \{\n\s+return respond\(res, 200, checkUserRestartSessionFolders\(\)\);/);
});

test("restarts the user did not ask for keep P361's skip", () => {
  assert.equal((server.match(/checkUserRestartSessionFolders\(\)/g) || []).length, 2, "defined once, called only by the user restart check route");
  // Restart scheduling is reached only from the user routes (Restart Host / service:restart --restore-sessions / dev route).
  assert.equal((server.match(/scheduleHostLifecycleTransaction\(\{\n\s+kind: (?:normalizeString\(body\.kind\)|"restart_only")/g) || []).length, 2);
  for (const fn of ["executeDesiredOpenReconciliation", "restorePacedRestartSessions", "reattachRestartSnapshotSessionsOnce"]) {
    const start = server.indexOf(`function ${fn}(`);
    assert.ok(start >= 0, fn);
    const body = server.slice(start, server.indexOf("\n}\n", start));
    assert.doesNotMatch(body, /assertSessionFoldersAvailable|checkUserRestartSessionFolders|restart-check/, fn);
  }
  // P361 S2 still drops a missing-folder record once at restore.
  assert.match(server + readFileSync(new URL("./session-manager.mjs", import.meta.url), "utf8"), /outcome\.reason === "agent_folder_missing"/);
});

test("the terminal restart asks the Host before restart_oysterun.sh, only for a plain user restart", () => {
  const branch = service.slice(service.indexOf("  restart)\n"), service.indexOf("  update)\n"));
  const check = branch.indexOf('run_host_lifecycle_request check "" "" || restart_check_status=$?');
  assert.ok(check > 0);
  assert.ok(check < branch.indexOf('"${SCRIPT_DIR}/restart_oysterun.sh" --stack "${STACK_NAME}" "${RESTART_ARGS[@]}"'));
  assert.ok(check < branch.lastIndexOf('"${SCRIPT_DIR}/restart_oysterun.sh" --stack "${STACK_NAME}"\n'));
  assert.match(branch, /if \[\[ -z "\$\{OYSTERUN_LIFECYCLE_OPERATION_ID:-\}" \]\]; then\n\s+restart_check_status=0\n\s+run_host_lifecycle_request check "" "" \|\| restart_check_status=\$\?\n\s+if \[\[ "\$\{restart_check_status\}" -eq 3 \]\]; then\n\s+exit 1/);
  // --restore-sessions goes through the Host's own restart (same preparation check); a stopped Host just starts.
  assert.match(branch, /elif \[\[ "\$\{RESTORE_SESSIONS\}" -eq 1 \]\]; then\n\s+if[\s\S]{0,120}run_host_lifecycle_request run restart_only/);
  assert.ok(branch.indexOf("start_oysterun.sh") < check);
});

test("check action: the folder refusal stops the restart (exit 3); a Host that cannot answer is restarted as before", async () => {
  ensureLocalServiceControlToken({ configDir });
  await withHost((req, res) => { res.writeHead(409, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: MESSAGE, code: "p233_agent_folder_missing" })); }, async (port, seen) => {
    const result = await runCheck(port);
    assert.equal(result.code, 3, result.stderr);
    assert.equal(result.stderr.trim(), `[oysterun-lifecycle] Host restart refused; nothing was changed: ${MESSAGE}.`);
    assert.deepEqual(seen.map((entry) => [entry.method, entry.url, Boolean(entry.token)]), [["POST", "/admin/restart-check", true]]);
  });
  await withHost((req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end('{"status":"restart_check_passed"}'); },
    async (port) => assert.equal((await runCheck(port)).code, 0));
  await withHost((req, res) => { res.writeHead(404); res.end("not found"); }, async (port) => {
    const result = await runCheck(port);
    assert.equal(result.code, 0);
    assert.match(result.stderr, /Session folder check unavailable \(HTTP 404\); restarting as before\./);
  });
  const closed = createServer();
  await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const port = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  const unreachable = await runCheck(port);
  assert.equal(unreachable.code, 0);
  assert.match(unreachable.stderr, /Session folder check unavailable \(.*\); restarting as before\./);
});

test("the Restart Host result shows the same Session-folder reason as the update refusal", () => {
  const result = buildLifecycleResult({ operation: { operation_id: "op-r", transaction_kind: "restart_only", status: "restart_rejected",
    running: false, restart_attempted: false, current_version: "1.6.0-beta.52", target_version: "1.6.0-beta.52",
    lifecycle_progress: { schema: "oysterun.lifecycle_progress.v1", kind: "restart", current_step: 1, total_steps: 3, stage: "x", status: "failed" },
    root_failure: { stage: "preparation", check: "agent_folder_missing", code: "p233_agent_folder_missing", safe_message: MESSAGE } },
  currentVersion: "1.6.0-beta.52" });
  assert.equal(result.headline, "Host restart did not start");
  assert.equal(result.summary, "Nothing was changed. The Host is still running and ready to use.");
  assert.equal(result.reason, MESSAGE);
  assert.equal(result.details[1], `Reason: T${MESSAGE.slice(1)}.`);
});
