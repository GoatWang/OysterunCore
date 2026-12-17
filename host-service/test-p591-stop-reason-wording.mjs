// P591 fix-forward: (1) Verifier 1 F1 — the restart result gives Sessions that were not started again their own
// lines (no "tried once more") and shows a Session's recorded stop reason; (2) Owner OOM option 2 — Linux confirms an
// out-of-memory kill through the cgroup v2 oom_kill counter, everything else reads "Suspected out of memory".
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildLifecycleResult, sessionStopReasonText } from "./lifecycle-result.mjs";
import { createOomKillAttributor, readCgroupOomKillCount } from "./oom-kill-evidence.mjs";

const OOM = "provider_runtime_exited_suspected_out_of_memory";
const restartResult = (notRunning) =>
  buildLifecycleResult({
    operation: { operation_id: "op-r", transaction_kind: "restart_only", status: "restart_complete", running: false,
      restart_attempted: true },
    receipt: { operation_id: "op-r", source: { version: "1.6.0-beta.41" }, target: { version: "1.6.0-beta.41" },
      restart_attempted: true,
      target_retention: { failed_check: { stage: "session_qualification", check: "restore_incomplete" },
        reattach: { not_running: notRunning } } },
    currentVersion: "1.6.0-beta.41",
  });

test("A-07b: a Session that came back and was killed later is not 'tried once more'; its stop reason is shown", () => {
  const result = restartResult([{ session_id: "c6", session_name: "Codex 6", reason: "exited_after_restore",
    stop_reason: OOM, stop_oom_confirmed: false }]);
  assert.equal(result.problems[0].reason, "suspected out of memory");
  assert.equal(result.details[0], "1 Session is not running after the restart: Codex 6.");
  assert.equal(result.details[1],
    "Codex 6 came back after the restart and stopped later, so Oysterun did not start it again. Reason: suspected out of memory.");
  assert.doesNotMatch(JSON.stringify(result), /tried once more|could not resume this Session/);
});

test("A-07b on Linux with a confirmed OOM kill reads 'out of memory'", () => {
  const result = restartResult([{ session_id: "c6", session_name: "Codex 6", reason: "exited_after_restore",
    stop_reason: OOM, stop_oom_confirmed: true }]);
  assert.match(result.details[1], /Reason: out of memory\.$/);
});

test("not desired-open and an unreadable desired-open list have their own lines; a never-ready Session keeps P450's", () => {
  const result = restartResult([
    { session_id: "u", session_name: "User Stopped", reason: "not_desired_open" },
    { session_id: "d", session_name: "Unknown List", reason: "desired_open_unavailable" },
    { session_id: "n", session_name: "Never Ready", reason: "provider_runtime_exited" },
  ]);
  assert.equal(result.details[0], "3 Sessions are not running after the restart: User Stopped, Unknown List, Never Ready.");
  assert.equal(result.details[1], "User Stopped was stopped, so Oysterun did not start it again.");
  assert.equal(result.details[2], "Oysterun could not read which Sessions to keep open, so it did not start Unknown List again.");
  assert.equal(result.details[3],
    "Oysterun tried once more to reconnect Never Ready; it is still not running. Reason: the provider could not resume this Session.");
});

test("the stop reason text: OOM confirmed or suspected; other codes stay readable", () => {
  assert.equal(sessionStopReasonText(OOM, true), "out of memory");
  assert.equal(sessionStopReasonText(OOM, false), "suspected out of memory");
  assert.equal(sessionStopReasonText(OOM), "suspected out of memory");
  assert.equal(sessionStopReasonText("provider_sign_in_required"), "the provider needs you to sign in again");
  assert.equal(sessionStopReasonText(null), "its provider process ended");
});

// The OOM evidence: cgroup v2 memory.events oom_kill of the Host's group.
const cgroupFiles = (count) => (path) => {
  if (path === "/proc/self/cgroup") return "0::/user.slice/user-1000.slice/user@1000.service/app.slice/oysterun-host.service\n";
  if (path === "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/oysterun-host.service/memory.events") {
    return `low 0\nhigh 0\nmax 0\noom 1\noom_kill ${count()}\noom_group_kill 0\n`;
  }
  throw Object.assign(new Error(`ENOENT ${path}`), { code: "ENOENT" });
};

test("reads oom_kill from the Host's cgroup v2 group; unreadable or not Linux -> null", () => {
  assert.equal(readCgroupOomKillCount({ platform: "linux", readText: cgroupFiles(() => 3) }), 3);
  assert.equal(readCgroupOomKillCount({ platform: "darwin", readText: cgroupFiles(() => 3) }), null);
  assert.equal(readCgroupOomKillCount({ platform: "linux", readText: () => { throw new Error("EACCES"); } }), null);
  assert.equal(readCgroupOomKillCount({ platform: "linux", readText: (p) => (p === "/proc/self/cgroup" ? "1:name=systemd:/x\n" : "") }), null,
    "cgroup v1 only: no v2 line");
});

const attributor = (platform, counter) =>
  createOomKillAttributor({ platform, readCount: () => counter.value, refreshMs: 0 });

test("Linux: a SIGKILL with a new oom_kill since the last reading is confirmed", () => {
  const counter = { value: 0 };
  const oom = attributor("linux", counter);
  counter.value = 1; // the kernel OOM killer killed the provider
  assert.equal(oom.confirmSignalExit("SIGKILL"), true);
});

test("Linux: a manual kill -9 (counter unchanged) is never confirmed", () => {
  const counter = { value: 4 };
  const oom = attributor("linux", counter);
  assert.equal(oom.confirmSignalExit("SIGKILL"), false);
});

test("Linux: one OOM kill is claimed by one exit only; a later manual kill stays suspected", () => {
  const counter = { value: 0 };
  const oom = attributor("linux", counter);
  counter.value = 1;
  assert.equal(oom.confirmSignalExit("SIGKILL"), true);
  assert.equal(oom.confirmSignalExit("SIGKILL"), false, "the same counted kill is not claimed twice");
});

test("Linux: an older OOM kill seen by the refresh is not claimed by a later manual kill", () => {
  const counter = { value: 0 };
  let refresh;
  const oom = createOomKillAttributor({ platform: "linux", readCount: () => counter.value, refreshMs: 5_000,
    setIntervalFn: (fn) => { refresh = fn; return { unref() {} }; } });
  counter.value = 1; // an OOM kill of some other process in the group
  refresh();
  assert.equal(oom.confirmSignalExit("SIGKILL"), false);
});

test("Linux: other signals, or an unreadable counter, stay suspected", () => {
  const counter = { value: 0 };
  const oom = attributor("linux", counter);
  counter.value = 1;
  assert.equal(oom.confirmSignalExit("SIGTERM"), false, "the OOM killer always sends SIGKILL");
  const unreadable = createOomKillAttributor({ platform: "linux", readCount: () => null, refreshMs: 0 });
  assert.equal(unreadable.confirmSignalExit("SIGKILL"), false);
});

test("macOS: always suspected", () => {
  const counter = { value: 0 };
  const oom = attributor("darwin", counter);
  counter.value = 9;
  assert.equal(oom.confirmSignalExit("SIGKILL"), false);
});

test("the Host records the confirmation with the existing reason code (P507/P524 rules unchanged)", () => {
  const manager = readFileSync(new URL("./session-manager.mjs", import.meta.url), "utf8");
  assert.equal((manager.match(/session\.restoreFailedOomConfirmed = this\.attributeSignalExitOnce\(session, signal\);/g) || []).length, 2,
    "both signal-exit paths (early Codex exit and runtime exit), attributed once per exit");
  assert.match(manager, /restore_failed_oom_confirmed: session\.restoreFailedOomConfirmed === true,/);
  assert.match(manager, /restore_failed_oom_confirmed: outcome\.oom_confirmed === true,/);
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const reattach = readFileSync(new URL("./restart-reattach-candidates.mjs", import.meta.url), "utf8");
  assert.match(reattach, /stop_reason: stopRecord\?\.restore_failed_reason \|\| null,/);
  assert.match(server, /restore_failed_oom_confirmed: restoreFailure\?\.oom_confirmed === true,/);
});
