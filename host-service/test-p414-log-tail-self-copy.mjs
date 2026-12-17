// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { spawn } from "node:child_process";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const COMMON = join(REPO_ROOT, "tool_scripts/oysterun_service_common.sh");
// macOS tail copies its window to EOF through a 4096-byte stdout buffer; a window above that
// reads its own output when stdout is the same file (P414). 40 lines of 200 bytes = 8000 bytes.
const WINDOW_LINES = Array.from({ length: 60 }, (_, i) => `${`log line ${i} `.padEnd(199, "x")}\n`).join("");
const GROWTH_LIMIT = 40 * 200 + 1024;
const KILL_AT = 16 * 1024 * 1024;

// Launchd opens StandardOutPath/StandardErrorPath O_RDWR|O_APPEND on the Host log; run the real
// wait_for_http with both stdout and stderr on that log, without launchd.
function runWithStderrOnLog(log, body) {
  const script = `
set -uo pipefail
source "${COMMON}" >/dev/null 2>&1
LOG="$1"
${body}
echo "unexpected: wait_for_http returned" >&2
exit 3`;
  return new Promise((resolve) => {
    const fd = openSync(log, "a+");
    const before = statSync(log).size;
    const child = spawn("/bin/bash", ["-c", script, "p414", log], { stdio: ["ignore", fd, fd], detached: true });
    closeSync(fd);
    let killed = null;
    const watchdog = setInterval(() => {
      if (statSync(log).size - before > KILL_AT) killed = "log grew without bound";
      if (killed) {
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
      }
    }, 5);
    const timeout = setTimeout(() => {
      killed = "did not exit";
      try { process.kill(-child.pid, "SIGKILL"); } catch {}
    }, 15000);
    child.on("exit", (status) => {
      clearInterval(watchdog);
      clearTimeout(timeout);
      setTimeout(() => {
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
        resolve({ status, killed, growth: statSync(log).size - before });
      }, 50);
    });
  });
}

function assertOneBoundedCopy(result, log) {
  assert.equal(result.killed, null, `${result.killed}; growth ${result.growth} bytes`);
  assert.equal(result.status, 1);
  assert.ok(result.growth <= GROWTH_LIMIT, `log grew ${result.growth} bytes`);
  const text = readFileSync(log, "utf8");
  assert.match(text, /Last Host service log lines:\n/);
  assert.equal(text.split("log line 59 ").length - 1, 2, "the last log line is copied exactly once");
}

test("P414 a Host that exits before health prints its log tail once when stderr is the Host log", async () => {
  const root = mkdtempSync(join(tmpdir(), "p414-self-copy-"));
  try {
    const log = join(root, "oysterun-host.log");
    writeFileSync(log, WINDOW_LINES);
    const result = await runWithStderrOnLog(log, `
/bin/sh -c 'exit 1' & child=$!
wait "$child"
wait_for_http "http://127.0.0.1:1/health" "Host service" "$child" "$LOG"`);
    assertOneBoundedCopy(result, log);
    assert.match(readFileSync(log, "utf8"), /error: Host service exited before becoming healthy/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("P414 the launchd relaunch branch prints its log tail once when stderr is the Host log", async () => {
  const root = mkdtempSync(join(tmpdir(), "p414-self-copy-launchd-"));
  try {
    const log = join(root, "oysterun-host.log");
    writeFileSync(log, WINDOW_LINES);
    // Only the launchd readers, curl and sleep are stubbed, as in the P299 wait_for_http test.
    const result = await runWithStderrOnLog(log, `
is_macos() { return 0; }
RUNS=1
sleep() { RUNS=$((RUNS + 1)); return 0; }
curl() { return 7; }
launchctl_runs_for_label() { echo "$RUNS"; }
launchctl_pid_for_label() { return 0; }
launchctl_label_exists() { return 0; }
wait_for_http "http://127.0.0.1:1/health" "Host service" "" "$LOG" "com.oysterun.host.p414-test"`);
    assertOneBoundedCopy(result, log);
    assert.match(readFileSync(log, "utf8"), /exited repeatedly before becoming healthy/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
