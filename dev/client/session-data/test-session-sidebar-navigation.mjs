// P459: the Chat sidebar keyboard table (側欄鍵盤規則定稿).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createSessionSidebarFocusOrigin,
  holdSessionSidebarOrder,
  sessionSidebarFocusHoldsOrder,
  SESSION_SIDEBAR_STOPPED_GROUP_KEY as STOPPED,
  sessionSidebarEntryKey,
  sessionSidebarFocusAfterChange,
  sessionSidebarKeyDecision,
} from "./session-sidebar-navigation.mjs";
import {
  getSessionTagExpansionStateOwner,
  isSessionTagGroupExpanded,
  isStoppedSessionsGroupExpanded,
  normalizeSessionTagIdentity,
  STOPPED_SESSIONS_GROUP_IDENTITY,
} from "./session-tag-groups.mjs";

const session = (key, groupKey, stopped = false) => ({ key, type: "session", groupKey, stopped });
const group = (key, expanded, stoppedGroup = false) => ({ key, type: "group", expanded, stoppedGroup });
// P421: the OYSTERUN block replaces the All Sessions row: its header, then
// nine tiles in rows of three while it is open.
const header = (expanded = true) => ({ key: "block:header", type: "blockHeader", expanded });
const TILE_IDS = ["t0", "t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8"];
const tiles = () =>
  TILE_IDS.map((id, index) => ({ key: `block:${id}`, type: "tile", row: Math.floor(index / 3), column: index % 3 }));
const block = (expanded = true) => [header(expanded), ...(expanded ? tiles() : [])];
const items = (stoppedOpen = false, blockOpen = true) => [
  ...block(blockOpen),
  session("a"),
  group("tag:w", true),
  session("b", "tag:w"),
  session("c", "tag:w"),
  group("tag:x", false),
  group(STOPPED, stoppedOpen, true),
  ...(stoppedOpen ? [session("s1", STOPPED, true), session("s2", STOPPED, true)] : []),
];
const press = (list, focusedKey, key, meta = false) =>
  sessionSidebarKeyDecision({ items: list, focusedKey, key, meta });

test("arrows follow the screen and stop at the ends, over every selectable row", () => {
  assert.deepEqual(press(items(), "a", "ArrowDown"), { focus: "tag:w" });
  assert.deepEqual(press(items(), "c", "ArrowDown"), { focus: "tag:x" });
  assert.deepEqual(press(items(), STOPPED, "ArrowDown"), { focus: STOPPED });
});

test("Enter and Space: open a row, toggle a header", () => {
  for (const key of ["Enter", " "]) {
    assert.deepEqual(press(items(), "b", key), { activate: "b" });
    assert.deepEqual(press(items(), "block:t4", key), { activate: "block:t4" });
    assert.deepEqual(press(items(), "block:header", key), { toggle: "block:header" });
    assert.deepEqual(press(items(), "tag:w", key), { toggle: "tag:w" });
    assert.deepEqual(press(items(), STOPPED, key), { toggle: STOPPED });
  }
});

test("right opens a closed header, then enters it; nothing on rows", () => {
  assert.deepEqual(press(items(), "tag:x", "ArrowRight"), { toggle: "tag:x" });
  assert.deepEqual(press(items(), "tag:w", "ArrowRight"), { focus: "b" });
  assert.deepEqual(press(items(), "b", "ArrowRight"), { focus: "b" });
});

test("left goes to the header, closes an open header, nothing on a closed one", () => {
  assert.deepEqual(press(items(), "c", "ArrowLeft"), { focus: "tag:w" });
  assert.deepEqual(press(items(true), "s2", "ArrowLeft"), { focus: STOPPED });
  assert.deepEqual(press(items(), "tag:w", "ArrowLeft"), { toggle: "tag:w" });
  assert.deepEqual(press(items(), "tag:x", "ArrowLeft"), { focus: "tag:x" });
});

test("Escape leaves the list with no focus", () => {
  assert.deepEqual(press(items(), "b", "Escape"), { blur: true });
  assert.deepEqual(press(items(), STOPPED, "Escape"), { blur: true });
});

test("Cmd+Up: first Session of the first open group, skipping the block and headers", () => {
  assert.deepEqual(press(items(true), "s2", "ArrowUp", true), { focus: "a" });
  const noUntagged = items().filter((item) => item.key !== "a");
  assert.deepEqual(press(noUntagged, "c", "ArrowUp", true), { focus: "b" });
});

test("Cmd+Down goes by position: last running Session, then the bottom of Stopped", () => {
  assert.deepEqual(press(items(), "a", "ArrowDown", true), { focus: "c" });
  assert.deepEqual(press(items(), "block:t0", "ArrowDown", true), { focus: "c" });
  assert.deepEqual(press(items(), "c", "ArrowDown", true), { expandStopped: true });
  assert.deepEqual(press(items(), STOPPED, "ArrowDown", true), { expandStopped: true });
  assert.deepEqual(press(items(true), "c", "ArrowDown", true), { focus: "s2" });
  assert.deepEqual(press(items(true), "s1", "ArrowDown", true), { focus: "s2" });
});

test("no stopped Sessions: Cmd+Down rests on the last visible Session", () => {
  const list = items().filter((item) => item.key !== STOPPED);
  assert.deepEqual(press(list, "c", "ArrowDown", true), { focus: "c" });
});

test("all groups closed: Cmd+Up first header, Cmd+Down last header", () => {
  const list = [...block(), group("tag:w", false), group("tag:x", false)];
  assert.deepEqual(press(list, "block:header", "ArrowUp", true), { focus: "tag:w" });
  assert.deepEqual(press(list, "block:t8", "ArrowDown", true), { focus: "tag:x" });
});

test("entry: the current Session, else its header unopened, else the first row after the block", () => {
  assert.equal(sessionSidebarEntryKey({ items: items(), currentKey: "b" }), "b");
  assert.equal(sessionSidebarEntryKey({ items: items(), currentKey: "z", currentGroupKey: "tag:x" }), "tag:x");
  assert.equal(sessionSidebarEntryKey({ items: items(), currentKey: "s1", currentGroupKey: STOPPED }), STOPPED);
  assert.equal(sessionSidebarEntryKey({ items: items() }), "a");
});

// P421 (design §5): ↑ on the first list row enters the block's last row,
// the arrows move between the tiles, ↓ on the last row returns to the list;
// with the block folded ↑ stops on its header and Enter unfolds it.
test("block: the first list row's Up enters the last tile row at its left", () => {
  assert.deepEqual(press(items(), "a", "ArrowUp"), { focus: "block:t6" });
});

test("block: arrows move between the tiles and stop at the edges", () => {
  assert.deepEqual(press(items(), "block:t4", "ArrowLeft"), { focus: "block:t3" });
  assert.deepEqual(press(items(), "block:t3", "ArrowLeft"), { focus: "block:t3" });
  assert.deepEqual(press(items(), "block:t4", "ArrowRight"), { focus: "block:t5" });
  assert.deepEqual(press(items(), "block:t5", "ArrowRight"), { focus: "block:t5" });
  assert.deepEqual(press(items(), "block:t4", "ArrowUp"), { focus: "block:t1" });
  assert.deepEqual(press(items(), "block:t1", "ArrowUp"), { focus: "block:header" });
  assert.deepEqual(press(items(), "block:t4", "ArrowDown"), { focus: "block:t7" });
  assert.deepEqual(press(items(), "block:t8", "ArrowDown"), { focus: "a" });
  assert.deepEqual(press(items(), "block:t4", "Escape"), { blur: true });
});

test("block header: Down enters the tiles, Up stays, left and right fold", () => {
  assert.deepEqual(press(items(), "block:header", "ArrowDown"), { focus: "block:t0" });
  assert.deepEqual(press(items(), "block:header", "ArrowUp"), { focus: "block:header" });
  assert.deepEqual(press(items(), "block:header", "ArrowLeft"), { toggle: "block:header" });
  assert.deepEqual(press(items(), "block:header", "ArrowRight"), { focus: "block:t0" });
});

test("folded block: Up from the list stops on the header; Enter or right unfolds it", () => {
  const folded = items(false, false);
  assert.deepEqual(press(folded, "a", "ArrowUp"), { focus: "block:header" });
  assert.deepEqual(press(folded, "block:header", "ArrowDown"), { focus: "a" });
  assert.deepEqual(press(folded, "block:header", "Enter"), { toggle: "block:header" });
  assert.deepEqual(press(folded, "block:header", "ArrowRight"), { toggle: "block:header" });
  assert.equal(sessionSidebarEntryKey({ items: folded }), "a");
});

test("focus after a change: closed group to its header; a gone row to next, then previous", () => {
  const before = items();
  const closed = before.filter((item) => item.groupKey !== "tag:w").map((item) => (item.key === "tag:w" ? { ...item, expanded: false } : item));
  assert.equal(sessionSidebarFocusAfterChange({ previousItems: before, items: closed, focusedKey: "c" }), "tag:w");
  const gone = before.filter((item) => item.key !== "b");
  assert.equal(sessionSidebarFocusAfterChange({ previousItems: before, items: gone, focusedKey: "b" }), "c");
  const lastGone = before.filter((item) => item.key !== STOPPED);
  assert.equal(sessionSidebarFocusAfterChange({ previousItems: before, items: lastGone, focusedKey: STOPPED }), "tag:x");
  assert.equal(sessionSidebarFocusAfterChange({ previousItems: before, items: before, focusedKey: "b" }), "b");
});

test("a stopped Session keeps its key, so focus follows it when Stopped is open", () => {
  const before = items(true);
  const after = items(true).filter((item) => item.key !== "b").concat(session("b", STOPPED, true));
  assert.equal(sessionSidebarFocusAfterChange({ previousItems: before, items: after, focusedKey: "b" }), "b");
});

test("held order: rows keep their place and new rows wait at the bottom", () => {
  const rows = ["n", "b", "a"].map((session_id) => ({ session_id }));
  assert.deepEqual(holdSessionSidebarOrder(rows, ["a", "b"]).map((row) => row.session_id), ["a", "b", "n"]);
  assert.equal(holdSessionSidebarOrder(rows, undefined), rows);
});

test("Stopped starts closed, is remembered, and never collides with a tag called Stopped", () => {
  assert.equal(isStoppedSessionsGroupExpanded({}), false);
  assert.notEqual(STOPPED_SESSIONS_GROUP_IDENTITY, normalizeSessionTagIdentity("Stopped"));
  const store = new Map();
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  const owner = getSessionTagExpansionStateOwner(storage, "p459", null);
  owner.setExpanded(STOPPED_SESSIONS_GROUP_IDENTITY, true);
  assert.equal(isStoppedSessionsGroupExpanded(owner.getState()), true);
  assert.equal(isSessionTagGroupExpanded(owner.getState(), "Stopped"), true, "the user tag keeps its own default");
  assert.equal(JSON.parse([...store.values()][0])[STOPPED_SESSIONS_GROUP_IDENTITY], true);
});


// P528 (Owner walk 2026-11-14): only keyboard focus holds the sidebar order.
// The drawer runs this on every focus inside the list (onFocusCapture).
function heldOrderAfterFocus(previousHeld, focus, currentOrder) {
  return sessionSidebarFocusHoldsOrder(focus) ? previousHeld ?? currentOrder : previousHeld;
}
const element = (keyboard) => ({ fromPointer: !keyboard });

test("P528 a row focused by mouse does not hold the order: the newly active Session moves up", () => {
  const before = [
    { session_id: "focus", last_active_at: "2026-11-14T07:59:00Z" },
    { session_id: "switch", last_active_at: "2026-11-14T07:58:00Z" },
  ];
  // The Owner clicks the "switch" row with the mouse, then its reply arrives.
  const held = heldOrderAfterFocus(undefined, element(false), before.map((row) => row.session_id));
  assert.equal(held, undefined);
  const afterReply = [
    { session_id: "switch", last_active_at: "2026-11-14T08:06:00Z" },
    { session_id: "focus", last_active_at: "2026-11-14T07:59:00Z" },
  ];
  assert.deepEqual(holdSessionSidebarOrder(afterReply, held).map((row) => row.session_id), ["switch", "focus"]);
});

test("P528 keyboard focus still holds the order (P459 unchanged)", () => {
  const held = heldOrderAfterFocus(undefined, element(true), ["focus", "switch"]);
  assert.deepEqual(held, ["focus", "switch"]);
  const afterReply = [
    { session_id: "switch", last_active_at: "2026-11-14T08:06:00Z" },
    { session_id: "focus", last_active_at: "2026-11-14T07:59:00Z" },
  ];
  assert.deepEqual(holdSessionSidebarOrder(afterReply, held).map((row) => row.session_id), ["focus", "switch"]);
  // A later mouse focus keeps an existing keyboard hold until focus leaves the list.
  assert.deepEqual(heldOrderAfterFocus(held, element(false), ["switch", "focus"]), ["focus", "switch"]);
  // Cmd+Shift+E focuses the list without :focus-visible; it is still keyboard focus.
  assert.equal(sessionSidebarFocusHoldsOrder({ fromPointer: false }), true);
});

test("P546 Cmd+Shift+E overrides a preceding pointer focus marker", () => {
  const origin = createSessionSidebarFocusOrigin();
  origin.pointer(1000);
  origin.keyboard();
  assert.equal(origin.consume(1001), false);
  assert.equal(sessionSidebarFocusHoldsOrder({ fromPointer: false }), true);

  origin.pointer(2000);
  assert.equal(origin.consume(2001), true, "an ordinary click remains pointer focus (P528)");
  origin.pointer(3000);
  assert.equal(origin.consume(4000), false, "the one-second slow-device boundary expires");
});

test("P528 the Chat sidebar sets the hold only through the keyboard-focus check", () => {
  const source = readFileSync(
    new URL("../web-chat/src/oysterun/OysterunSessionSwitcher.tsx", import.meta.url),
    "utf8"
  );
  const handler = source.slice(source.indexOf("onFocusCapture={(event) => {"), source.indexOf("onBlurCapture="));
  assert.match(handler, /if \(!sessionSidebarFocusHoldsOrder\(\{ fromPointer \}\)\) return;\s*setHeldOrder\(/);
  assert.match(source, /onPointerDownCapture=\{\(\) => \{\s*sidebarFocusOrigin\.pointer\(\);/);
  assert.match(source, /onKeyDownCapture=\{\(\) => \{\s*sidebarFocusOrigin\.keyboard\(\);/);
});
