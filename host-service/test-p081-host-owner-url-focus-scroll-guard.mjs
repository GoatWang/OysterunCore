// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "..");
const webRoot = resolve(repoRoot, "dev/client/web-chat");
const viteNode = resolve(webRoot, "node_modules/.bin/vite-node");
const testScript = resolve(
  webRoot,
  "scripts/test-p081-host-owner-url-focus-scroll-guard.ts"
);
const roomTimelineSource = readFileSync(
  resolve(webRoot, "src/app/features/room/RoomTimeline.tsx"),
  "utf8"
);
assert(
  roomTimelineSource.includes(
    "beginRouteCHostOwnerUserFocus(routeCHostOwnerNeighborFocusEventIdFromUrl)"
  ) &&
    !roomTimelineSource.includes(
      "setRouteCHostOwnerFocusedAnchorEventId(routeCHostOwnerNeighborFocusEventIdFromUrl)"
    ),
  "P081 URL focus must activate the same guarded focus path as Owner Up/Down"
);
assert(
  roomTimelineSource.includes("getOysterunHostOwnerPrimaryAnchor({") &&
    roomTimelineSource.includes("shouldPreserveOysterunHostOwnerFocusOnScroll({") &&
    roomTimelineSource.includes("getOysterunHostOwnerNeighborTargetEventId({"),
  "P081 RoomTimeline must use the tested focus, scroll, anchor, and neighbor helpers"
);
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
const result = spawnSync(process.execPath, [viteNode, "--script", testScript], {
  cwd: webRoot,
  env,
  encoding: "utf8",
  timeout: 30_000,
  killSignal: "SIGKILL",
});
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
assert.equal(result.error, undefined, result.error?.message);
assert.equal(result.signal, null, `P081 URL focus guard test signal ${result.signal}`);
assert.equal(result.status, 0, `P081 URL focus guard test exited ${result.status}`);

console.log("PASS P081 URL focus guard wrapper");
