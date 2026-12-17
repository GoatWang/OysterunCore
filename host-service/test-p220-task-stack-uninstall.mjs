// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const root = mkdtempSync(join(tmpdir(), "oysterun-p220-uninstall-"));
try {
  const common = readFileSync(new URL("../tool_scripts/oysterun_service_common.sh", import.meta.url), "utf8");
  const validation = common.slice(common.indexOf("is_predefined_stack() {"), common.indexOf("quarantine_legacy_routec_runtime_env_files_if_present() {"));
  writeFileSync(join(root, "uninstall.sh"), readFileSync(new URL("../tool_scripts/uninstall_oysterun_launch_agents.sh", import.meta.url)));
  writeFileSync(join(root, "oysterun_service_common.sh"), validation + `
configure_stack_runtime() { validate_stack; HOST_PID_FILE="${root}/private.pid"; CONFIG_DIR="${root}/$STACK_NAME"; echo "configured:$STACK_NAME"; }
is_macos() { return 1; }
stop_stale_stack_host_state_holders() { echo "stopped:$STACK_NAME"; }
clear_host_origin_file() { echo "cleared:$STACK_NAME"; }
# P494: production also removes the Linux start-at-boot item; a no-op here.
ROOT_DIR="${root}"; require_node_runtime() { echo /usr/bin/true; }
# P555: uninstall also ends the Host's own Terminal tmux servers; a no-op here.
resolve_command_path() { :; }
`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_")));
  for (const stack of ["p220-gap-20261008", "production", "staging", "test1"]) {
    const result = spawnSync("/bin/bash", [join(root, "uninstall.sh"), "--stack", stack], { env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`configured:${stack}\\n`));
    assert.equal((result.stdout.match(/configured:/g) || []).length, 1);
  }
  for (const stack of ["../production", "", "local", "P220", "x/y"]) {
    const result = spawnSync("/bin/bash", [join(root, "uninstall.sh"), "--stack", stack], { env, encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stdout, /configured:|stopped:|cleared:/);
  }
  const all = spawnSync("/bin/bash", [join(root, "uninstall.sh"), "--stack", "all"], { env, encoding: "utf8" });
  assert.equal(all.status, 0);
  assert.deepEqual([...all.stdout.matchAll(/configured:(\w+)/g)].map((m) => m[1]), ["production"]);
  console.log("PASS explicit custom/preset/all selection; invalid/reserved names fail before cleanup (private shell fixtures only)");
} finally { rmSync(root, { recursive: true, force: true }); }
