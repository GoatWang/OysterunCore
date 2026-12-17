import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { WeeklyProviderUpdates } from "./weekly-provider-updates.mjs";
import { SessionManager } from "./session-manager.mjs";
import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";

function makeFixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "p807-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const local = { claude: "2.1.296", xai: "1.0.70" };
  const latest = { claude: "2.1.337", xai: "1.0.105" };
  const installs = [];
  const ops = {
    inspect: async (id) => ({
      id,
      name: id === "xai" ? "Grok" : "Claude Code",
      status: "available",
      installed: local[id],
      latest: latest[id],
      binding: { command: id },
      target: { version: latest[id] },
      previous: { version: local[id] },
    }),
    readInstalled: async (row) => local[row.id],
    download: async (spec, out) => writeFileSync(out, spec.version),
    install: async (row, tar) => {
      local[row.id] = readFileSync(tar, "utf8");
      installs.push([row.id, local[row.id]]);
    },
  };
  const date = new Date(2026, 11, 14, 8, 1);
  // P807 Q2: default WeeklyProviderUpdates (no withIdleSessions) runs without cross-session busy blocking.
  const service = new WeeklyProviderUpdates({
    directory,
    channel: ops,
    ids: ["claude", "xai"],
    now: () => date,
  });
  return { service, ops, installs, local };
}

test("P807 Q2: provider update succeeds while another Session and background Scheduler run are busy", async (t) => {
  const { service, installs } = makeFixture(t);
  await service.tick();

  // Simulate an active Session and an active background Scheduler run on the Host.
  const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath() });
  const schedulerEntered = Promise.withResolvers();
  const schedulerRelease = Promise.withResolvers();
  const schedulerRun = manager.withSchedulerProviderRun(async () => {
    schedulerEntered.resolve();
    await schedulerRelease.promise;
  });
  await schedulerEntered.promise;
  assert.equal(manager.activeSchedulerProviderRuns, 1);

  try {
    const batch = service.view().batch;
    const reply = service.decide({ batch, action: "update", id: "claude" });
    assert.equal(reply.rows.find((r) => r.id === "claude").status, "updating");
    await service.tail;
    assert.equal(service.view().rows.find((r) => r.id === "claude").status, "updated");
    assert.deepEqual(installs, [["claude", "2.1.337"]]);
  } finally {
    schedulerRelease.resolve();
    await schedulerRun;
  }
});

test("P807 Q2: per-provider re-entrancy lock prevents duplicate concurrent installs of the same provider", async (t) => {
  const { service, ops, installs } = makeFixture(t);
  await service.tick();

  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const baseInstall = ops.install;
  let claudeInstallCalls = 0;
  ops.install = async (row, tar) => {
    if (row.id === "claude") {
      claudeInstallCalls += 1;
      entered.resolve();
      await release.promise;
    }
    await baseInstall(row, tar);
  };

  const batch = service.view().batch;
  service.decide({ batch, action: "update", id: "claude" });
  await entered.promise;

  // Second click for the same provider while already updating must be ignored (no duplicate install).
  const duplicateReply = service.decide({ batch, action: "update", id: "claude" });
  assert.equal(duplicateReply.rows.find((r) => r.id === "claude").status, "updating");

  // Meanwhile, a different provider (Grok) can still be queued and updated cleanly.
  const grokReply = service.decide({ batch, action: "update", id: "xai" });
  assert.equal(grokReply.rows.find((r) => r.id === "xai").status, "updating");

  release.resolve();
  await service.tail;
  assert.equal(claudeInstallCalls, 1, "same provider must install only once");
  assert.deepEqual(installs, [
    ["claude", "2.1.337"],
    ["xai", "1.0.105"],
  ]);
  assert.deepEqual(
    service.view().rows.map((r) => [r.id, r.status]),
    [
      ["claude", "updated"],
      ["xai", "updated"],
    ]
  );
});

test("P807 Q3: dismissing the weekly notice (skipped) still allows manual update from Host Preferences", async (t) => {
  const { service, installs } = makeFixture(t);
  await service.tick();
  const batch = service.view().batch;

  // User clicks × on the unified notice -> marks pending rows skipped for this week's banner.
  const closed = service.decide({ batch, action: "close" });
  assert.deepEqual(
    closed.rows.map((r) => [r.id, r.status]),
    [
      ["claude", "skipped"],
      ["xai", "skipped"],
    ]
  );

  // User later enters Host Preferences and manually clicks Update on Claude Code.
  const triggered = service.decide({ batch, action: "update", id: "claude" });
  assert.equal(triggered.rows.find((r) => r.id === "claude").status, "updating");
  await service.tail;
  assert.equal(service.view().rows.find((r) => r.id === "claude").status, "updated");
  assert.equal(service.view().rows.find((r) => r.id === "xai").status, "skipped");
  assert.deepEqual(installs, [["claude", "2.1.337"]]);
});

test("P807 Q2: host-service/server.mjs does not wire withIdleProviderSessions into WeeklyProviderUpdates", () => {
  const serverPath = fileURLToPath(new URL("./server.mjs", import.meta.url));
  const source = readFileSync(serverPath, "utf8");
  const start = source.indexOf("const weeklyProviderUpdates = new WeeklyProviderUpdates(");
  assert.ok(start >= 0, "WeeklyProviderUpdates instantiation must exist in server.mjs");
  const block = source.slice(start, start + 1200);
  assert.equal(
    block.includes("withIdleProviderSessions"),
    false,
    "server.mjs must not block weeklyProviderUpdates on withIdleProviderSessions"
  );
});
