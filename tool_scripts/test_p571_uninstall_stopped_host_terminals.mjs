// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
// P571: service:uninstall removes the Host's own ~/.otx/hosts/<id> whether the Host is
// running or stopped. A stopped Host has no tmux session: the folder still goes, with no
// error even when tmux is not installed. Every uninstall path (LaunchAgent loaded or
// already absent; Linux) runs the cleanup. Another Host's folder is never touched.
// P555's test covers the running case (live tmux servers); this covers the stopped one.
// (The leftover that raised P571 came from an uninstall run with a pre-P555 package.)
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeHostTerminals } from "../host-service/host-terminal-cleanup.mjs";
import { hostSocketKey } from "../host-service/terminal-session-manager.mjs";

function hostFolders(t) {
  const home = mkdtempSync("/tmp/p571-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const configDir = join(home, "stacks", "task", "host");
  const otherConfigDir = join(home, "stacks", "other", "host");
  const ownRoot = join(home, ".otx", "hosts", hostSocketKey(configDir));
  const otherRoot = join(home, ".otx", "hosts", hostSocketKey(otherConfigDir));
  mkdirSync(ownRoot, { recursive: true });
  mkdirSync(otherRoot, { recursive: true });
  return { home, configDir, ownRoot, otherRoot };
}

test("P571 a stopped Host (no tmux session, tmux not installed) still loses its own folder, without an error", (t) => {
  const { home, configDir, ownRoot, otherRoot } = hostFolders(t);
  writeFileSync(join(ownRoot, "terminal.json"), "{}");
  const result = removeHostTerminals({ configDir, homePath: home, tmuxCommand: "" });
  assert.deepEqual(result, { host_root: ownRoot, removed: true, ended_servers: 0, already_ended: 0 });
  assert.equal(existsSync(ownRoot), false);
  assert.equal(existsSync(otherRoot), true, "another Host's folder stays");
});

test("P571 a stopped Host with an empty folder: removed, and a second uninstall has nothing to do", (t) => {
  const { home, configDir, ownRoot, otherRoot } = hostFolders(t);
  assert.equal(removeHostTerminals({ configDir, homePath: home, tmuxCommand: "" }).removed, true);
  assert.equal(existsSync(ownRoot), false);
  assert.equal(removeHostTerminals({ configDir, homePath: home, tmuxCommand: "" }).removed, false);
  assert.equal(existsSync(otherRoot), true, "another Host's folder stays");
});

test("P571 every uninstall path runs the Terminal cleanup (running or stopped, macOS and Linux)", () => {
  const script = readFileSync(new URL("./uninstall_oysterun_launch_agents.sh", import.meta.url), "utf8");
  const linuxStart = script.indexOf("if ! is_macos; then");
  const linux = script.slice(linuxStart, script.indexOf("continue", linuxStart));
  assert.match(linux, /\n\s*remove_stack_host_terminals\n/, "the Linux path cleans up");
  const mac = script.slice(script.indexOf('local_plist_path="$(launch_agent_plist_path_for_label'));
  // The cleanup runs after the loaded/absent branch, so for a running and a stopped Host.
  assert.match(
    mac,
    /if launch_service_is_loaded "\$\{HOST_LABEL\}"; then[\s\S]*?else[\s\S]*?LaunchAgent already absent[\s\S]*?fi\n\s*stop_stale_stack_host_state_holders[^\n]*\n\s*remove_stack_host_terminals\n/,
    "the macOS path cleans up after both the loaded and the already-absent branch"
  );
});
