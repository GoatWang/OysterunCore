import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { isPhoneBrowserEdgeSwipeStart, phoneChatSwipeAction } = await import(
  pathToFileURL(join(root, "dev/client/connectivity/phone-chat-swipe.mjs")).href
);

assert.equal(phoneChatSwipeAction({ deltaX: 81, deltaY: 2, sidebarOpen: false, wide: false }), "open");
assert.equal(phoneChatSwipeAction({ deltaX: 81, deltaY: 2, sidebarOpen: true, wide: false }), "back");
assert.equal(phoneChatSwipeAction({ deltaX: -81, deltaY: 2, sidebarOpen: true, wide: false }), "close");
assert.equal(phoneChatSwipeAction({ deltaX: -81, deltaY: 2, sidebarOpen: false, wide: false }), "none");
assert.equal(phoneChatSwipeAction({ deltaX: 81, deltaY: 2, sidebarOpen: true, wide: true }), "back");
assert.equal(phoneChatSwipeAction({ deltaX: -81, deltaY: 2, sidebarOpen: true, wide: true }), "none");
assert.equal(phoneChatSwipeAction({ deltaX: 80, deltaY: 0, sidebarOpen: false, wide: false }), "none");
assert.equal(phoneChatSwipeAction({ deltaX: 100, deltaY: 80, sidebarOpen: false, wide: false }), "none");
assert.equal(isPhoneBrowserEdgeSwipeStart(20, false), true);
assert.equal(isPhoneBrowserEdgeSwipeStart(20, true), false);

const hook = await readFile(
  join(root, "dev/client/web-chat/src/oysterun/useOysterunCapacitorSwipeBack.ts"),
  "utf8"
);
assert.match(hook, /evt\.pointerType !== 'touch'/, "mouse and trackpad input must stay unaffected");
assert.match(hook, /node\.scrollWidth > node\.clientWidth/, "horizontal scrollers must keep their swipe");
assert.match(hook, /shouldSuppressForSelection\(\)/, "selection drags must stay excluded");
assert.match(hook, /SELECTION_COLLAPSE_DEBOUNCE_MS = 350/, "recent selections must stay excluded");
assert.doesNotMatch(hook, /data-oysterun-swipe-back-ignore/, "only actual horizontal scrollers opt out");
assert.doesNotMatch(hook, /'button'/, "a swipe may start on a button");
assert.doesNotMatch(hook, /'a'/, "a swipe may start on a link");
assert.doesNotMatch(hook, /aria-modal/, "a swipe may start in a dialog or menu");
assert.match(hook, /SWIPE_CLICK_SUPPRESSION_MS = 500/, "completed swipes suppress their click");
assert.match(hook, /evt\.preventDefault\(\)/, "a completed swipe must not activate its target");
assert.match(hook, /evt\.stopImmediatePropagation\(\)/, "swipe click suppression must precede controls");
assert.match(hook, /window\.addEventListener\('click', handleClick, \{ capture: true \}\)/);

console.log("PASS P488 phone Chat swipe opens, closes, and returns without stealing excluded gestures");
