// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// P358: runs the web-chat reading-position test and checks how the Chat uses it: a Session left away from the
// bottom reopens at the remembered message through P330's single anchor owner, the foreground return decides by
// the position at leave time, and explicit jumps, first opens and live-event following are unchanged.
const repoRoot = resolve(import.meta.dirname, "..");
const webRoot = resolve(repoRoot, "dev/client/web-chat");
const viteNode = resolve(webRoot, "node_modules/.bin/vite-node");
const testScript = resolve(webRoot, "scripts/test-p358-reading-position.tsx");
const roomTimeline = readFileSync(resolve(webRoot, "src/app/features/room/RoomTimeline.tsx"), "utf8");

const between = (start, end) => {
  const from = roomTimeline.indexOf(start);
  const to = roomTimeline.indexOf(end, from + start.length);
  assert(from >= 0 && to > from, `RoomTimeline must contain ${start} … ${end}`);
  return roomTimeline.slice(from, to);
};

// Remembered only without a focus link; a focus link (search, reference, notification) opens its target.
assert(roomTimeline.includes("eventId ? undefined : readOysterunReadingPosition(room.roomId)"));
// The remembered message goes back through the single anchor owner (pendingAnchorRef), never a scrollTop number.
assert(roomTimeline.includes("restoredTimeline ? readingPositionRestore : undefined"));
assert(roomTimeline.includes("pendingAnchorRef.current = readingPositionRestore;"));
assert.equal(/scrollTop\s*=\s*readingPositionRestore/.test(roomTimeline), false);
// The mount-time scroll to the bottom is skipped only for a remembered position.
assert(roomTimeline.includes("if (scrollEl && !readingPositionRestore) {"));
// Leaving remembers the message unless the reader is at the bottom.
assert(roomTimeline.includes("rememberOysterunReadingPositionOnLeave(room.roomId, {"));
assert(roomTimeline.includes("anchor: atBottomOnLeave ? undefined : captureOysterunTimelineAnchor(scrollRef.current),"));
// Foreground: tab switch, bfcache and App background all go through the same leave/back rule.
const foreground = between("P358 (replaces the \"always latest\" part of P330 R1-1)", "const handleOpenReply");
for (const marker of [
  "createOysterunForegroundReturn({",
  "leftAwayFromBottom: Boolean(readingPositionRestore)",
  "document.addEventListener('visibilitychange', handleVisibility)",
  "window.addEventListener('pagehide', leave)",
  "window.addEventListener('pageshow', handlePageShow)",
  "App.addListener('appStateChange'",
  "if (isActive) back();",
  "else leave();",
]) {
  assert(foreground.includes(marker), `foreground return must contain ${marker}`);
}
// Live events still follow only a reader at the bottom (own sends included); P330 R2-3 is unchanged.
assert(roomTimeline.includes("if (atBottomRef.current && !readerLeftBottom) {"));
// Row 6 (P410 requirement 2, P456 requirement 1): away from the bottom, a live arrival keeps the reader's position (no
// follow, no scroll to the bottom) but is drawn at the end of the shown range through the single anchor owner, in one
// synchronous commit that does not wait for the touch gate.
const awayBranch = between("P456 (requirement 1, widens P410)", "if (!unreadInfo) {");
for (const marker of [
  "oysterunLiveArrivalRangeEnd({",
  "pageLimit: PAGINATION_LIMIT,",
  "holdTimelineAnchor();",
  "flushSync(() =>",
  "range: { start: ct.range.start, end: getTimelinesEventsCount(ct.linkedTimelines) },",
]) {
  assert(awayBranch.includes(marker), `live arrival away from the bottom must contain ${marker}`);
}
for (const forbidden of [
  "scrollToBottom(",
  "setAtBottom(true)",
  "routeCLiveBottomTransactionRef.current = ",
  "touchGate",
  "start: ct.range.start + 1",
]) {
  assert.equal(awayBranch.includes(forbidden), false, `live arrival away from the bottom must not ${forbidden}`);
}

// P456: the placeholders above the reader have random heights; a row drawn below must not remount them.
const backPlaceholders = between("const renderBackPlaceholders", "const measureBackPlaceholders");
assert.equal(backPlaceholders.includes("key={visibleEventIndexes.length}"), false);
assert(backPlaceholders.includes("key={timeline.range.start}"));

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
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
assert.equal(result.error, undefined, result.error?.message);
assert.equal(result.signal, null, `P358 web test signal ${result.signal}`);
assert.equal(result.status, 0, `P358 web test exited ${result.status}`);
console.log("PASS P358 reading position wrapper");
