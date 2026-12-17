// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// P330: runs the web-chat anchor/paginator/SDK-page test and checks the removed open-position and calibration
// mechanisms stay removed.
const repoRoot = resolve(import.meta.dirname, "..");
const webRoot = resolve(repoRoot, "dev/client/web-chat");
const viteNode = resolve(webRoot, "node_modules/.bin/vite-node");
const testScript = resolve(webRoot, "scripts/test-p330-timeline-anchor-pagination.tsx");
const read = (path) => readFileSync(resolve(webRoot, "src", path), "utf8");
const roomTimeline = read("app/features/room/RoomTimeline.tsx");
const renderMessageContent = read("app/components/RenderMessageContent.tsx");

// R1: open starts at the latest page (P358: the foreground and a Session switch keep a reader who was away from the
// bottom, test-p358-reading-position.mjs); no retained scroll position, last-read jump or Jump to Unread.
for (const removed of [
  "OysterunRoomViewportRetention",
  "readOysterunRoomViewport",
  "Scroll to last read message",
  "Jump to Unread",
  "handleJumpToUnread",
]) {
  assert.equal(roomTimeline.includes(removed), false, `RoomTimeline must not retain ${removed}`);
}
assert.equal(existsSync(resolve(webRoot, "src/oysterun/OysterunRoomViewportRetention.ts")), false);
assert(roomTimeline.includes("document.addEventListener('visibilitychange', handleVisibility)"));
assert(roomTimeline.includes("window.addEventListener('pageshow', handlePageShow)"));
assert(roomTimeline.includes("App.addListener('appStateChange'"));
// R2: one anchor owner; the 80 ms verify loop and touch/wheel rebase are gone.
assert.equal(existsSync(resolve(webRoot, "src/oysterun/useOysterunIOSRemotePaginationTransaction.ts")), false);
assert.equal(roomTimeline.includes("onTouchEnd="), false);
assert.equal(roomTimeline.includes("onWheel="), false);
// R2-5: a pagination commit (remote page or local range change) waits while a touch or its momentum is active.
assert(roomTimeline.includes("await touchGate.whenIdle();"));
assert(roomTimeline.includes("gestureGate: touchGate"));
// S-15: the history-start spacer is trimmed inside the single restore of the commit that ends history.
assert(roomTimeline.includes("historyStartSpacerRef"));
assert(read("app/hooks/useVirtualPaginator.ts").includes("gestureGate.whenIdle()"));
// P410 (Owner 1A + B): 160 px follow distance for the decisions and the bottom anchor; only an upward scroll leaves
// the bottom; the Chat area itself is watched so a reader at the bottom stays there when it gets shorter.
assert(roomTimeline.includes("const OYSTERUN_ROUTE_C_FOLLOW_BOTTOM_PX = 160;"));
assert(roomTimeline.includes("rootMargin: `${OYSTERUN_ROUTE_C_FOLLOW_BOTTOM_PX}px`,"));
assert.equal(/rootMargin: '\d+px'/.test(roomTimeline), false, "no literal rootMargin");
assert(roomTimeline.includes("oysterunScrollLeavesBottom({"));
assert(roomTimeline.includes("useCallback(() => scrollRef.current, [])"));
// R4: no URL preview request or card.
assert.equal(renderMessageContent.includes("UrlPreviewCard"), false);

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
  timeout: 60_000,
  killSignal: "SIGKILL",
});
if (result.stdout) process.stdout.write(result.stdout.split("\n").filter((line) => !line.startsWith("FetchHttpApi")).join("\n"));
if (result.stderr) process.stderr.write(result.stderr);
assert.equal(result.error, undefined, result.error?.message);
assert.equal(result.signal, null, `P330 web test signal ${result.signal}`);
assert.equal(result.status, 0, `P330 web test exited ${result.status}`);
console.log("PASS P330 timeline anchor pagination wrapper");
