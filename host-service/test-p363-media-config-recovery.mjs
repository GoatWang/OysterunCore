// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

// P363: runs the web-chat test for the upload button recovering after the media configuration failed to load
// (tap on "+", back to the foreground, Host reachable again; one read at a time; none after success).
const webRoot = resolve(import.meta.dirname, "../dev/client/web-chat");
const env = { ...process.env };
for (const inherited of [
  "OYSTERUN_HOST_ORIGIN",
  "OYSTERUN_CAPABILITY_TOKEN",
  "OYSTERUN_SESSION_ID",
  "OYSTERUN_AGENT_ID",
  "OYSTERUN_PORT",
  "OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH",
  "OYSTERUN_CONFIG_DIR",
]) {
  delete env[inherited];
}
const result = spawnSync(
  process.execPath,
  [resolve(webRoot, "node_modules/.bin/vite-node"), "--script", resolve(webRoot, "scripts/test-p363-media-config-recovery.tsx")],
  { cwd: webRoot, env, encoding: "utf8", timeout: 120_000, killSignal: "SIGKILL" }
);
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
assert.equal(result.error, undefined, result.error?.message);
assert.equal(result.signal, null, `P363 web test signal ${result.signal}`);
assert.equal(result.status, 0, `P363 web test exited ${result.status}`);
console.log("PASS P363 media config recovery wrapper");
