import assert from "node:assert/strict";
import { test } from "node:test";
import { chatHarness, pointer } from "./p401-tag-picker-harness.mjs";

// P401 v3.2 (Owner A, ROUND_20261025): on a phone, a finger tap on a tag's x or on a Recent tag never puts the cursor
// in the typing field or opens the keyboard, also when the tags move under the finger after the tag is removed or
// added. Real touch on the iPhone App showed iOS completing such a tap after the page had changed and focusing the
// typing field that had slid under the finger (1 of 20 x taps). The page must act on touchend and cancel the browser's
// own tap. This test sends the touch events and then plays the browser's part: when touchend is not cancelled, the
// browser completes the tap (a click on the original target) and focuses what is now under the finger, which in the
// observed layout is the typing field.
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function touch(w, target, type, { x = 20, y = 10 } = {}) {
  const event = new w.Event(type, { bubbles: true, cancelable: true });
  const point = { clientX: x, clientY: y, identifier: 1, target };
  Object.defineProperty(event, "touches", { value: type === "touchend" || type === "touchcancel" ? [] : [point] });
  Object.defineProperty(event, "changedTouches", { value: [point] });
  Object.defineProperty(event, "targetTouches", { value: type === "touchend" ? [] : [point] });
  target.dispatchEvent(event);
  return event;
}

// One finger tap as WebKit dispatches it: pointer events, touch events, then (only if touchend was not cancelled)
// the compatibility click and iOS's focus of the element now under the finger.
async function fingerTap(h, target, { x = 20, underFingerAfter = () => h.input() } = {}) {
  pointer(h.w, target, "pointerdown", { x, pointerType: "touch" });
  touch(h.w, target, "touchstart", { x });
  pointer(h.w, target, "pointerup", { x, pointerType: "touch" });
  const end = touch(h.w, target, "touchend", { x });
  if (!end.defaultPrevented) {
    target.dispatchEvent(new h.w.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    await h.flush();
    underFingerAfter()?.focus();
  }
  await h.flush();
  return end;
}

const removeButton = (h, tag) =>
  [...h.editor().querySelectorAll("[data-session-tag-remove]")].find((b) => b.textContent.replace("×", "").trim() === tag);
const candidate = (h, tag) => h.editor().querySelector(`[data-session-tag-candidate="${tag}"]`);

async function cases(h) {
  // x on the last tag in a row, keyboard closed: removed once, no cursor in the typing field.
  for (const tags of [["A", "B"], ["A", "B", "C", "D"], ["A", "B", "C", "D", "E", "F", "G"]]) {
    await h.setTags(tags, ["Tunnel"]);
    h.w.document.activeElement?.blur?.();
    const last = tags[tags.length - 1];
    const end = await fingerTap(h, removeButton(h, last).querySelector(".session-tag-chip-x"));
    assert.notEqual(h.w.document.activeElement, h.input(), `${h.name}: no cursor after x on the last tag (${tags.length} tags)`);
    assert.deepEqual(h.tags(), tags.slice(0, -1), `${h.name}: the tag is removed once (${tags.length} tags)`);
    assert(end.defaultPrevented, `${h.name}: the page takes the tap at touchend (${tags.length} tags)`);
  }
  // The first and a middle tag too.
  await h.setTags(["A", "B", "C"], ["Tunnel"]);
  h.w.document.activeElement?.blur?.();
  await fingerTap(h, removeButton(h, "A"));
  await fingerTap(h, removeButton(h, "C"));
  assert.deepEqual(h.tags(), ["B"]);
  assert.notEqual(h.w.document.activeElement, h.input(), `${h.name}: no cursor after x on the first and the last`);

  // A Recent tag (the last one in the row, the box growing), keyboard closed: added once, no cursor.
  await h.setTags(["A", "B", "C", "D", "E", "F"], ["Tunnel", "Pilot"]);
  h.w.document.activeElement?.blur?.();
  await fingerTap(h, candidate(h, "Pilot"));
  assert.deepEqual(h.tags(), ["A", "B", "C", "D", "E", "F", "Pilot"], `${h.name}: the Recent tag is added once`);
  assert.notEqual(h.w.document.activeElement, h.input(), `${h.name}: no cursor after a Recent tag`);

  // Keyboard open: it stays open in the typing field.
  await h.setTags(["A", "B"], ["Tunnel"]);
  h.input().focus();
  await fingerTap(h, removeButton(h, "B"), { underFingerAfter: () => null });
  assert.deepEqual(h.tags(), ["A"]);
  assert.equal(h.w.document.activeElement, h.input(), `${h.name}: the open keyboard stays in the typing field`);

  // A finger that moves (a scroll starting on a tag) does nothing and leaves the touch to the browser.
  await h.setTags(["A", "B"], ["Tunnel"]);
  const chip = removeButton(h, "B");
  touch(h.w, chip, "touchstart", { x: 20, y: 10 });
  touch(h.w, chip, "touchmove", { x: 20, y: 60 });
  const scrollEnd = touch(h.w, chip, "touchend", { x: 20, y: 60 });
  await h.flush();
  assert.equal(scrollEnd.defaultPrevented, false, `${h.name}: a scroll is not taken`);
  assert.deepEqual(h.tags(), ["A", "B"], `${h.name}: a scroll removes nothing`);

  // A long press lifts the tag; its touchend does not remove it.
  await h.setTags(["A", "B", "C"], ["Tunnel"]);
  const held = removeButton(h, "C");
  pointer(h.w, held, "pointerdown", { x: 225, pointerType: "touch" });
  touch(h.w, held, "touchstart", { x: 225 });
  await wait(600);
  pointer(h.w, held, "pointerup", { x: 225, pointerType: "touch" });
  const heldEnd = touch(h.w, held, "touchend", { x: 225 });
  await h.flush();
  assert(heldEnd.defaultPrevented);
  assert.deepEqual(h.tags(), ["A", "B", "C"], `${h.name}: a long press without moving removes nothing`);

  // A mouse click keeps v1: x moves the focus to the next tag.
  await h.setTags(["A", "B", "C"], ["Tunnel"]);
  pointer(h.w, removeButton(h, "A"), "pointerdown", { x: 20 });
  pointer(h.w, removeButton(h, "A"), "pointerup", { x: 20 });
  removeButton(h, "A").dispatchEvent(new h.w.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  await h.flush();
  assert.deepEqual(h.tags(), ["B", "C"]);
  assert.equal(h.w.document.activeElement.textContent.replace("×", "").trim(), "B", `${h.name}: mouse x focuses the next tag (v1)`);
}

test("P401 v3.2 React SessionTagPicker: finger taps on x and Recent act on touchend; no cursor when the layout moves", async () => {
  const h = await chatHarness();
  try {
    await cases(h);
  } finally {
    h.dom.window.close();
  }
});
