// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
// P555 (B29/B43): complete uninstall removes the installer's launchers for this
// CLI and the stacks folder no other stack uses; uninstall ends the Host's own
// Terminal tmux servers and removes its own ~/.otx/hosts/<id>. Nothing else.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { findInstallerLaunchers, INSTALLER_LAUNCHER_MARKER, removeInstallerLeftovers } from "../host-service/complete-cli-uninstall.mjs";
import { removeHostTerminals } from "../host-service/host-terminal-cleanup.mjs";
import { hostSocketKey } from "../host-service/terminal-session-manager.mjs";

function tempRoot(t, name) {
  const root = mkdtempSync(join(tmpdir(), `p555-${name}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

// The exact text the website installer writes (static/site_source/downloads/install.sh).
function launcherText(node, cliModule) {
  return `#!/bin/sh\n${INSTALLER_LAUNCHER_MARKER}\nexec "${node}" "${cliModule}" "$@"\n`;
}

test("P555 only the installer's launchers for this exact CLI are selected", (t) => {
  const root = tempRoot(t, "launchers");
  const node = join(root, "runtime/bin/node");
  const cli = join(root, "npm/lib/node_modules/oysterun/bin/oysterun.mjs");
  const uid = process.getuid();
  const own = join(root, "own/oysterun");
  const otherCli = join(root, "other-cli/oysterun");
  const foreign = join(root, "foreign/oysterun");
  const link = join(root, "link/oysterun");
  const folder = join(root, "folder/oysterun");
  for (const path of [own, otherCli, foreign, link, folder]) mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(own, launcherText(node, cli));
  writeFileSync(otherCli, launcherText(node, join(root, "elsewhere/bin/oysterun.mjs")));
  writeFileSync(foreign, `#!/bin/sh\nexec "${node}" "${cli}" "$@"\n`);
  symlinkSync(own, link);
  mkdirSync(folder);
  const candidates = [own, otherCli, foreign, link, folder, join(root, "absent/oysterun")];

  assert.deepEqual(findInstallerLaunchers({ cliModulePaths: [cli], uid, candidates }), [{ path: own, removable: true }]);
  // Owned by someone else (the installer used sudo): found, but never removed.
  assert.deepEqual(findInstallerLaunchers({ cliModulePaths: [cli], uid: uid + 1, candidates }), [{ path: own, removable: false }]);
});

test("P555 leftovers: own launchers removed, administrator launchers reported, stacks folder only when unused", (t) => {
  const root = tempRoot(t, "leftovers");
  const mine = join(root, "bin/oysterun");
  const adminOwned = join(root, "usr-local-bin/oysterun");
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "usr-local-bin"));
  writeFileSync(mine, "launcher");
  writeFileSync(adminOwned, "launcher");
  const stacks = join(root, ".oysterun-stacks");
  mkdirSync(join(stacks, "shared", "backend"), { recursive: true });
  mkdirSync(join(stacks, "task-stack", "host"), { recursive: true });
  const plan = { launchers: [{ path: mine, removable: true }, { path: adminOwned, removable: false }], stacksDir: stacks };

  assert.deepEqual(removeInstallerLeftovers(plan), { removed: [mine], needsAdmin: [adminOwned] });
  assert.equal(existsSync(mine), false);
  assert.equal(existsSync(adminOwned), true);
  // Another stack still exists: shared/ is kept.
  assert.equal(existsSync(join(stacks, "shared", "backend")), true);

  rmSync(join(stacks, "task-stack"), { recursive: true });
  writeFileSync(join(stacks, "shared", "backend", "oysterun.db"), "data");
  removeInstallerLeftovers({ launchers: [], stacksDir: stacks });
  // Content is never deleted: a non-empty backend folder stays.
  assert.equal(readFileSync(join(stacks, "shared", "backend", "oysterun.db"), "utf8"), "data");

  rmSync(join(stacks, "shared", "backend", "oysterun.db"));
  removeInstallerLeftovers({ launchers: [], stacksDir: stacks });
  assert.equal(existsSync(stacks), false);
});

const TMUX = (() => {
  const found = spawnSync("/bin/sh", ["-c", "command -v tmux"], {
    encoding: "utf8",
    env: { PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" },
  });
  return found.status === 0 ? found.stdout.trim() : "";
})();

function startTmux(socket) {
  mkdirSync(join(socket, ".."), { recursive: true });
  const result = spawnSync(TMUX, ["-f", "/dev/null", "-S", socket, "new-session", "-d", "-s", "oysterm-p5550000", "sleep 600"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

function tmuxAlive(socket) {
  return spawnSync(TMUX, ["-f", "/dev/null", "-S", socket, "has-session"], { encoding: "utf8" }).status === 0;
}

test("P555 uninstall ends only this Host's Terminal tmux servers and removes only its folder", (t) => {
  assert.ok(TMUX, "tmux is required for this test");
  // tmux socket paths are limited to about 100 bytes; keep the root short.
  const home = mkdtempSync("/tmp/p555h-");
  const configDir = join(home, "stacks", "task", "host");
  const otherConfigDir = join(home, "stacks", "other", "host");
  const ownRoot = join(home, ".otx", "hosts", hostSocketKey(configDir));
  const otherRoot = join(home, ".otx", "hosts", hostSocketKey(otherConfigDir));
  const own = join(ownRoot, "a.sock");
  const ownStale = join(ownRoot, "b.sock");
  const other = join(otherRoot, "a.sock");
  const users = join(home, "user-tmux.sock");
  t.after(() => {
    for (const socket of [own, ownStale, other, users]) spawnSync(TMUX, ["-f", "/dev/null", "-S", socket, "kill-server"]);
    rmSync(home, { recursive: true, force: true });
  });
  for (const socket of [own, ownStale, other, users]) startTmux(socket);
  // A stale socket whose server already exited counts as already ended.
  spawnSync(TMUX, ["-f", "/dev/null", "-S", ownStale, "kill-server"]);
  writeFileSync(join(ownRoot, "terminal.json"), "{}");

  const result = removeHostTerminals({ configDir, homePath: home, tmuxCommand: TMUX });
  assert.equal(result.removed, true);
  assert.equal(result.ended_servers, 1);
  assert.equal(result.host_root, ownRoot);
  assert.equal(tmuxAlive(own), false);
  assert.equal(existsSync(ownRoot), false);
  assert.equal(tmuxAlive(other), true, "another Host's Terminal must keep running");
  assert.equal(tmuxAlive(users), true, "the user's own tmux must keep running");
  assert.equal(existsSync(otherRoot), true);

  // Nothing left to do on a second run; with the other Host gone, ~/.otx goes too.
  assert.equal(removeHostTerminals({ configDir, homePath: home, tmuxCommand: TMUX }).removed, false);
  removeHostTerminals({ configDir: otherConfigDir, homePath: home, tmuxCommand: TMUX });
  assert.equal(existsSync(join(home, ".otx")), false);
});

test("P555 sockets without tmux fail loudly instead of being skipped", (t) => {
  assert.ok(TMUX, "tmux is required for this test");
  const home = mkdtempSync("/tmp/p555n-");
  const configDir = join(home, "host");
  const socket = join(home, ".otx", "hosts", hostSocketKey(configDir), "a.sock");
  t.after(() => {
    spawnSync(TMUX, ["-f", "/dev/null", "-S", socket, "kill-server"]);
    rmSync(home, { recursive: true, force: true });
  });
  startTmux(socket);
  assert.throws(() => removeHostTerminals({ configDir, homePath: home, tmuxCommand: "" }), /tmux was not found/);
  assert.equal(tmuxAlive(socket), true);
});
