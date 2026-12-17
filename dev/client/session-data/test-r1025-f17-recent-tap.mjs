import assert from "node:assert/strict";
import { test } from "node:test";
import { chatHarness, pointer } from "./p401-tag-picker-harness.mjs";

// R1025-F17 (Owner A, P401 v3.1): "點 Recent 的 tag 也跟點 × 一樣，鍵盤原本關著就保持關著、不出現游標。" On a phone, a
// finger tap on any Recent tag adds it without moving the focus, as P401 v3 item 1 does for the x: with the keyboard
// closed, the cursor does not go into the Tags box and the keyboard does not open, also when the tapped tag is the last
// one in the Recent row and the box already holds many tags (past three lines on a phone); with the keyboard open, it
// stays open. A mouse click keeps the v1 focus rule (next Recent tag, or the typing field after the last one).
// Runs on the shared React SessionTagPicker used by Session Setup and Profile.
const finger = { pointerType: "touch" };
function tapClick(w, target) {
  const click = new w.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
  target.dispatchEvent(click);
}
const candidate = (h, tag) => h.editor().querySelector(`[data-session-tag-candidate="${tag}"]`);

async function lastRecentByFinger(h) {
  // Keyboard closed; the last Recent tag is tapped with a finger.
  await h.setTags(["A", "B", "C"], ["Tunnel"]);
  h.w.document.activeElement?.blur?.();
  pointer(h.w, candidate(h, "Tunnel"), "pointerdown", { x: 20, ...finger });
  pointer(h.w, candidate(h, "Tunnel"), "pointerup", { x: 20, ...finger });
  tapClick(h.w, candidate(h, "Tunnel"));
  await h.flush();
  assert.deepEqual(h.tags(), ["A", "B", "C", "Tunnel"], `${h.name}: the Recent tag was added`);
  assert.notEqual(h.w.document.activeElement, h.input(), `${h.name}: no cursor in the Tags box after the last Recent tag`);

  // Many tags already (past three lines on a phone): the last Recent tag in the row while others are still offered.
  await h.setTags(["A", "B", "C", "D", "E", "F", "G"], ["Tunnel", "Review", "Pilot"]);
  h.w.document.activeElement?.blur?.();
  pointer(h.w, candidate(h, "Pilot"), "pointerdown", { x: 20, ...finger });
  pointer(h.w, candidate(h, "Pilot"), "pointerup", { x: 20, ...finger });
  tapClick(h.w, candidate(h, "Pilot"));
  await h.flush();
  assert.deepEqual(h.tags(), ["A", "B", "C", "D", "E", "F", "G", "Pilot"]);
  assert.notEqual(h.w.document.activeElement, h.input(), `${h.name}: no cursor after the last Recent tag in the row with 8 tags`);

  // A Recent tag that is not the last one: also no cursor.
  await h.setTags(["A"], ["Tunnel", "Review"]);
  h.w.document.activeElement?.blur?.();
  pointer(h.w, candidate(h, "Tunnel"), "pointerdown", { x: 20, ...finger });
  pointer(h.w, candidate(h, "Tunnel"), "pointerup", { x: 20, ...finger });
  tapClick(h.w, candidate(h, "Tunnel"));
  await h.flush();
  assert.notEqual(h.w.document.activeElement, h.input(), `${h.name}: no cursor after a Recent tag that is not the last`);

  // Keyboard open: it stays open in the typing field.
  await h.setTags(["A"], ["Tunnel"]);
  h.input().focus();
  pointer(h.w, candidate(h, "Tunnel"), "pointerdown", { x: 20, ...finger });
  pointer(h.w, candidate(h, "Tunnel"), "pointerup", { x: 20, ...finger });
  tapClick(h.w, candidate(h, "Tunnel"));
  await h.flush();
  assert.equal(h.w.document.activeElement, h.input(), `${h.name}: the open keyboard stays in the typing field`);
}

async function mouseKeepsV1(h) {
  await h.setTags(["A"], ["Tunnel"]);
  h.w.document.activeElement?.blur?.();
  pointer(h.w, candidate(h, "Tunnel"), "pointerdown", { x: 20 });
  pointer(h.w, candidate(h, "Tunnel"), "pointerup", { x: 20 });
  tapClick(h.w, candidate(h, "Tunnel"));
  await h.flush();
  assert.equal(h.w.document.activeElement, h.input(), `${h.name}: a mouse click on the last Recent tag focuses the typing field (v1)`);
}

test("R1025-F17 React SessionTagPicker: a finger tap on a Recent tag keeps the focus", async () => {
  const h = await chatHarness();
  try {
    await lastRecentByFinger(h);
    await mouseKeepsV1(h);
  } finally {
    h.dom.window.close();
  }
});
