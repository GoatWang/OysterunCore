import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  chatHarness,
  pointer,
  typeInto,
} from "./p401-tag-picker-harness.mjs";

// P401 v2 (Owner R1-R5 A): grey hint by state, typed text added on leaving the field, Start
// Session / Save take the typed text in one press and stop on a rule, drag by the three-line handle
// (mouse and touch, Esc cancels), Alt+Left/Right, Profile wording. The same scenarios run on both
// editors: the template editor (Session Setup and the React Sessions-page Profile) and the Chat
// Profile SessionTagPicker.
// P401 v3: case now matters, so the duplicate cases below use full-width forms (still the same tag).

async function scenarios(h) {
  const selected = () =>
    [...h.editor().querySelectorAll("[data-session-tag-remove]")].map((b) =>
      b.textContent.replace("×", "").trim()
    );
  const handle = (i) =>
    h.editor().querySelectorAll("[data-session-tag-handle]")[i];

  // R1 A: the grey hint follows the state.
  await h.setTags([]);
  assert.equal(
    h.input().placeholder,
    "Tap a tag below or type one",
    `${h.name}: none, recent below`
  );
  await h.setTags([], []);
  assert.equal(
    h.input().placeholder,
    "Type a tag",
    `${h.name}: none, nothing recent`
  );
  await h.setTags(["Tunnel"]);
  assert.equal(h.input().placeholder, "Type another tag");
  await h.setTags(["Tunnel", "Review"]);
  assert.equal(h.input().placeholder, "Type a tag, or drag to reorder");
  await h.setTags(Array.from({ length: 10 }, (_, i) => `t${i}`));
  assert.equal(h.input().placeholder, "", "full: no hint");
  assert(h.input().disabled);
  assert.equal(
    h.editor().querySelectorAll("[data-session-tag-handle]").length,
    10,
    "every selected tag has the handle"
  );

  // Requirement 2: leaving the field adds the typed text (same rules).
  await h.setTags(["Tunnel"]);
  h.input().focus();
  typeInto(h, "Release v2");
  h.outside().focus();
  await h.flush();
  assert.deepEqual(
    h.tags(),
    ["Tunnel", "Release v2"],
    `${h.name}: added on leaving`
  );
  assert.equal(h.input().value, "");
  // A press elsewhere (for example on Start Session) adds it only when the press ends.
  h.input().focus();
  typeInto(h, "Pressed");
  pointer(h.w, h.w.document.body, "pointerdown");
  h.outside().focus();
  await h.flush();
  assert.deepEqual(
    h.tags(),
    ["Tunnel", "Release v2"],
    "not while the press is held"
  );
  pointer(h.w, h.w.document.body, "pointerup");
  await h.flush();
  assert.deepEqual(
    h.tags(),
    ["Tunnel", "Release v2", "Pressed"],
    "added when the press ends"
  );
  // A rule break keeps the text and the red reason; the focus stays where the user went.
  h.input().focus();
  typeInto(h, "Ｒｅｌｅａｓｅ v2");
  h.outside().focus();
  await h.flush();
  assert.deepEqual(h.tags(), ["Tunnel", "Release v2", "Pressed"]);
  assert.equal(h.input().value, "Ｒｅｌｅａｓｅ v2");
  assert.equal(h.error(), "Session tag 4 duplicates an earlier tag.");
  assert.equal(
    h.w.document.activeElement,
    h.outside(),
    `${h.name}: focus not pulled back`
  );

  // Requirements 2-3: Start Session / Save take the typed text in one press; a rule break stops them.
  await h.setTags(["Tunnel"]);
  typeInto(h, "Leave check");
  const saved = h.commitForSave();
  assert.deepEqual(
    Array.from(saved),
    ["Tunnel", "Leave check"],
    `${h.name}: one press includes the typed text`
  );
  await h.flush();
  assert.equal(h.input().value, "");
  typeInto(h, "Ｔｕｎｎｅｌ");
  if (h.name === "Chat Profile") {
    assert.equal(h.commitForSave(), null, "Save stops on the rule");
  } else {
    let thrown = null;
    try {
      h.commitForSave();
    } catch (error) {
      thrown = error;
    }
    assert(
      thrown?.sessionTagInput === true,
      "Start / Save stop on the rule, flagged as the shown tag reason"
    );
  }
  await h.flush();
  assert.equal(h.input().value, "Ｔｕｎｎｅｌ");
  assert.equal(h.error(), "Session tag 3 duplicates an earlier tag.");

  // R3 A: drag by the handle; the lifted tag follows, the origin fades, the orange bar shows the slot.
  for (const pointerType of ["mouse", "touch"]) {
    await h.setTags(["A", "B", "C"]);
    const press = pointer(h.w, handle(2), "pointerdown", {
      x: 225,
      pointerType,
    });
    assert(
      press.defaultPrevented,
      `${pointerType}: no text selection or page scroll from the press`
    );
    pointer(h.w, handle(2), "pointermove", { x: 200, pointerType });
    pointer(h.w, handle(2), "pointermove", { x: 5, pointerType });
    const ghost = h.editor().querySelector(".session-tag-drag-ghost");
    const bar = h.editor().querySelector(".session-tag-drop-indicator");
    assert(ghost, `${h.name} ${pointerType}: lifted tag`);
    assert.equal(ghost.textContent.replace("×", "").trim(), "C");
    assert(!bar.hidden, "drop bar shown");
    assert.equal(bar.style.left, "-4.5px", "drop bar before A");
    assert(
      h
        .editor()
        .querySelector('[data-session-tag-item="2"]')
        .classList.contains("is-drag-source"),
      "origin faded"
    );
    pointer(h.w, handle(2), "pointerup", { x: 5, pointerType });
    await h.flush();
    assert.deepEqual(
      h.tags(),
      ["C", "A", "B"],
      `${h.name} ${pointerType}: dropped first`
    );
    assert.equal(
      h.editor().querySelector(".session-tag-drag-ghost"),
      null,
      "ghost removed"
    );
    assert.match(h.live(), /Moved C to position 1 of 3\. Primary category\./);
  }
  // Esc cancels.
  await h.setTags(["A", "B", "C"]);
  pointer(h.w, handle(0), "pointerdown", { x: 5 });
  pointer(h.w, handle(0), "pointermove", { x: 300 });
  const esc = new h.w.KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  h.w.document.dispatchEvent(esc);
  pointer(h.w, handle(0), "pointerup", { x: 300 });
  await h.flush();
  assert.deepEqual(h.tags(), ["A", "B", "C"], `${h.name}: Esc cancels`);
  assert.equal(h.editor().querySelector(".session-tag-drag-ghost"), null);
  // Pressing the handle without moving does nothing; a tap on the tag text still removes it.
  pointer(h.w, handle(1), "pointerdown", { x: 115 });
  pointer(h.w, handle(1), "pointerup", { x: 115 });
  await h.flush();
  assert.deepEqual(
    h.tags(),
    ["A", "B", "C"],
    "handle press alone neither moves nor removes"
  );
  h.editor()
    .querySelectorAll("[data-session-tag-remove]")[1]
    .querySelector(".session-tag-chip-text")
    .click();
  await h.flush();
  assert.deepEqual(h.tags(), ["A", "C"], "tapping the text still removes");

  // R4 A: Alt+Left / Alt+Right move the focused tag and announce it; the focus stays on it.
  await h.setTags(["A", "B", "C"]);
  const chip = () => h.editor().querySelectorAll("[data-session-tag-remove]");
  chip()[2].focus();
  chip()[2].dispatchEvent(
    new h.w.KeyboardEvent("keydown", {
      key: "ArrowLeft",
      altKey: true,
      bubbles: true,
      cancelable: true,
    })
  );
  await h.flush();
  assert.deepEqual(h.tags(), ["A", "C", "B"]);
  assert.equal(
    h.w.document.activeElement.textContent.replace("×", "").trim(),
    "C",
    "focus follows"
  );
  assert.match(h.live(), /Moved C to position 2 of 3\./);
  h.w.document.activeElement.dispatchEvent(
    new h.w.KeyboardEvent("keydown", {
      key: "ArrowRight",
      altKey: true,
      bubbles: true,
      cancelable: true,
    })
  );
  await h.flush();
  assert.deepEqual(h.tags(), ["A", "B", "C"]);
  assert.equal(
    chip()[0].getAttribute("aria-keyshortcuts"),
    "Alt+ArrowLeft Alt+ArrowRight"
  );
  assert.deepEqual(selected(), ["A", "B", "C"]);
}

test("P401 v2 Chat Profile picker: hints, leave-add, one press, rule stop, drag mouse/touch/Esc, Alt+arrows", async () => {
  const h = await chatHarness();
  try {
    await scenarios(h);
  } finally {
    h.dom.window.close();
  }
});

test("P401 v2 wording and drag styling on both Profile screens", () => {
  const setup = readFileSync(
    new URL(
      "../web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx",
      import.meta.url
    ),
    "utf8"
  );
  const profile = readFileSync(
    new URL(
      "../web-chat/src/oysterun/surfaces/profile/ProfileSurface.tsx",
      import.meta.url
    ),
    "utf8"
  );
  const hint = "Drag the lines at a tag's start to change the order.";
  assert.match(
    setup.replace(/\s+/g, " "),
    /<div className="kv-label">Tags<\/div>/
  );
  assert.match(setup, /<SessionTagPicker/);
  // P401 R5 puts the drag explanation on Session Profile only; v1.6.0-beta.32 Setup has none.
  assert(!setup.includes(hint), "Session Setup keeps the beta.32 tag hints");
  assert(!setup.includes("Ordered tags"));
  assert(
    profile.includes(
      '<strong className="oysterun-profile-tags-label">Tags</strong>'
    )
  );
  assert(profile.includes(`${hint} Saving does not restart this Session.`));
  const styles = readFileSync(
    new URL("../web/src/styles.css", import.meta.url),
    "utf8"
  );
  const chatCss = readFileSync(
    new URL(
      "../web-chat/src/oysterun/surfaces/profile/ProfileSurface.css",
      import.meta.url
    ),
    "utf8"
  );
  for (const css of [styles, chatCss]) {
    assert.match(
      css,
      /\.session-tag-handle\{[^}]*touch-action:none/,
      "a finger on the handle drags instead of scrolling"
    );
    assert.match(css, /\.session-tag-item\.is-drag-source\{opacity:\.35\}/);
    assert.match(css, /\.session-tag-drop-indicator\{[^}]*width:3px/);
  }
});
