import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  chatHarness,
  pointer,
  typeInto,
} from "./p401-tag-picker-harness.mjs";
import {
  RecentSessionTagsStore,
  SessionTagLabelsStore,
  commitSessionTagSave,
  groupRunningSessionsByPrimaryTag,
  normalizePrimarySessionTagLabel,
  normalizeSessionTags,
  sessionTagIdentity,
} from "../../../host-service/session-tags.mjs";
import { buildSessionSwitcherRows } from "../../../host-service/session-switcher-projection.mjs";
import {
  groupRunningSessionsByPrimaryTag as groupClientRows,
  isSessionTagGroupExpanded,
} from "./session-tag-groups.mjs";
import { assertSessionCollectionSnapshot } from "./session-data-controller.mjs";

// P401 v3 (Owner 2026-10-26, proposal 20261025_3 "2026-10-26 v3"):
// 1. a finger tap on a selected tag's x removes it without putting the cursor in the typing field or
//    opening the keyboard: the focus stays where it was;
// 2. a long press on a selected tag lifts it for dragging (same visuals as the v2 handle drag); moving
//    before the long-press time is a scroll, and a short tap still removes;
// 3. text that differs only in case is a different tag; full-width / half-width forms are one tag.
// Items 1-2 run on the shared React SessionTagPicker used by Session Setup and Profile.

const LONG_PRESS_WAIT = 600;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A finger tap ends with a click whose detail is 1; a keyboard activation has detail 0.
function tapClick(w, target) {
  const click = new w.MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    detail: 1,
  });
  target.dispatchEvent(click);
  return click;
}

// The page's touchmove while a finger is down; preventDefault means the page does not scroll.
function touchMove(w, target) {
  const move = new w.Event("touchmove", { bubbles: true, cancelable: true });
  target.dispatchEvent(move);
  return move.defaultPrevented;
}

const finger = { pointerType: "touch" };
const chipsOf = (h) => h.editor().querySelectorAll("[data-session-tag-remove]");

async function itemOne(h) {
  const chips = () => chipsOf(h);
  const x = (i) => chips()[i].querySelector(".session-tag-chip-x");

  // Item 1: keyboard closed (nothing focused). A finger tap on x removes the tag; nothing takes
  // the focus, not even when the last tag goes (Beta moved the focus into the typing field).
  await h.setTags(["A", "B"]);
  h.w.document.activeElement?.blur?.();
  const press = pointer(h.w, x(1), "pointerdown", { x: 195, ...finger });
  assert(press.defaultPrevented, `${h.name}: the finger press does not move the focus`);
  pointer(h.w, x(1), "pointerup", { x: 195, ...finger });
  tapClick(h.w, x(1));
  await h.flush();
  assert.deepEqual(h.tags(), ["A"], `${h.name}: x removed B`);
  assert.equal(h.w.document.activeElement, h.w.document.body, `${h.name}: no focus after x`);
  pointer(h.w, x(0), "pointerdown", { x: 85, ...finger });
  pointer(h.w, x(0), "pointerup", { x: 85, ...finger });
  tapClick(h.w, x(0));
  await h.flush();
  assert.deepEqual(h.tags(), [], `${h.name}: x removed the last tag`);
  assert.notEqual(
    h.w.document.activeElement,
    h.input(),
    `${h.name}: removing the last tag does not put the cursor in the typing field`
  );
  assert.equal(h.w.document.activeElement, h.w.document.body);

  // Item 1: keyboard open (typing field focused). It stays open: the focus stays in the field.
  await h.setTags(["A", "B", "C"]);
  h.input().focus();
  pointer(h.w, x(0), "pointerdown", { x: 85, ...finger });
  pointer(h.w, x(0), "pointerup", { x: 85, ...finger });
  tapClick(h.w, x(0));
  await h.flush();
  assert.deepEqual(h.tags(), ["B", "C"]);
  assert.equal(h.w.document.activeElement, h.input(), `${h.name}: typing field keeps the focus`);
  assert.match(h.live(), /Removed A\. 2 of 10 tags\./);

  // v1/v2 unchanged: a mouse click on x and the Delete key still move the focus to the next tag.
  await h.setTags(["A", "B", "C"]);
  pointer(h.w, x(0), "pointerdown", { x: 85 });
  pointer(h.w, x(0), "pointerup", { x: 85 });
  tapClick(h.w, x(0));
  await h.flush();
  assert.deepEqual(h.tags(), ["B", "C"]);
  assert.equal(
    h.w.document.activeElement.textContent.replace("×", "").trim(),
    "B",
    `${h.name}: mouse removal moves the focus to the next tag (v1)`
  );
  chips()[1].focus();
  chips()[1].dispatchEvent(
    new h.w.KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true })
  );
  await h.flush();
  assert.deepEqual(h.tags(), ["B"]);
  assert.equal(h.w.document.activeElement, h.input(), `${h.name}: Delete on the last tag -> field (v1)`);
}

async function itemTwo(h) {
  const chips = () => chipsOf(h);
  const ghost = () => h.editor().querySelector(".session-tag-drag-ghost");
  const bar = () => h.editor().querySelector(".session-tag-drop-indicator");

  // Item 2: a long press lifts the tag at once (lifted copy, faded origin); the page does not
  // scroll while it is lifted; the orange line follows the finger; the drop reorders.
  await h.setTags(["A", "B", "C"]);
  h.w.document.activeElement?.blur?.();
  pointer(h.w, chips()[2], "pointerdown", { x: 260, ...finger });
  assert.equal(touchMove(h.w, chips()[2]), false, "before the long press the page may scroll");
  await wait(LONG_PRESS_WAIT);
  assert(ghost(), `${h.name}: long press lifted the tag`);
  assert.equal(ghost().textContent.replace("×", "").trim(), "C");
  assert(
    h.editor().querySelector('[data-session-tag-item="2"]').classList.contains("is-drag-source"),
    `${h.name}: origin faded`
  );
  assert(bar().hidden, "no drop line before the finger moves");
  assert.equal(touchMove(h.w, chips()[2]), true, `${h.name}: page does not scroll under a lifted tag`);
  pointer(h.w, chips()[2], "pointermove", { x: 5, ...finger });
  assert(!bar().hidden, "drop line shown");
  assert.equal(bar().style.left, "-4.5px", "drop line before A");
  const lifted = chips()[2];
  pointer(h.w, lifted, "pointerup", { x: 5, ...finger });
  // The click that ends the press lands on whatever is now under the finger; it must not remove.
  const endClick = tapClick(h.w, chips()[0]);
  await h.flush();
  assert(endClick.defaultPrevented, "the click that ends the long press is swallowed");
  assert.deepEqual(h.tags(), ["C", "A", "B"], `${h.name}: long-press drag reordered`);
  assert.equal(ghost(), null, "lifted copy removed");
  assert.match(h.live(), /Moved C to position 1 of 3\. Primary category\./);
  assert.equal(touchMove(h.w, h.w.document.body), false, "scrolling works again after the drop");

  // Item 2: a long press released without moving changes nothing and does not remove.
  await h.setTags(["A", "B", "C"]);
  pointer(h.w, chips()[1], "pointerdown", { x: 150, ...finger });
  await wait(LONG_PRESS_WAIT);
  assert(ghost(), "lifted");
  pointer(h.w, chips()[1], "pointerup", { x: 150, ...finger });
  tapClick(h.w, chips()[1]);
  await h.flush();
  assert.deepEqual(h.tags(), ["A", "B", "C"], `${h.name}: long press alone keeps the tags`);
  assert.equal(ghost(), null);

  // Item 2: Esc still cancels a long-press drag.
  pointer(h.w, chips()[0], "pointerdown", { x: 40, ...finger });
  await wait(LONG_PRESS_WAIT);
  pointer(h.w, chips()[0], "pointermove", { x: 300, ...finger });
  h.w.document.dispatchEvent(
    new h.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
  );
  pointer(h.w, chips()[0], "pointerup", { x: 300, ...finger });
  tapClick(h.w, chips()[0]);
  await h.flush();
  assert.deepEqual(h.tags(), ["A", "B", "C"], `${h.name}: Esc cancels the long-press drag`);

  // Item 2: a short tap keeps its behaviour (removes), with no lift.
  pointer(h.w, chips()[1], "pointerdown", { x: 150, ...finger });
  await wait(120);
  pointer(h.w, chips()[1], "pointerup", { x: 150, ...finger });
  tapClick(h.w, chips()[1]);
  await wait(LONG_PRESS_WAIT);
  assert.equal(ghost(), null, `${h.name}: short tap does not lift`);
  assert.deepEqual(h.tags(), ["A", "C"], `${h.name}: short tap removes`);

  // Item 2: moving before the long-press time is a scroll: no lift, nothing removed.
  await h.setTags(["A", "B", "C"]);
  pointer(h.w, chips()[1], "pointerdown", { x: 150, y: 10, ...finger });
  await wait(100);
  pointer(h.w, chips()[1], "pointermove", { x: 150, y: 40, ...finger });
  assert.equal(touchMove(h.w, chips()[1]), false, `${h.name}: the page scrolls`);
  pointer(h.w, chips()[1], "pointercancel", { x: 150, y: 40, ...finger });
  await wait(LONG_PRESS_WAIT);
  assert.equal(ghost(), null, `${h.name}: a scroll does not lift`);
  assert.deepEqual(h.tags(), ["A", "B", "C"], `${h.name}: a scroll does not remove`);
  // A small wobble (within 10 px) is still a long press.
  pointer(h.w, chips()[1], "pointerdown", { x: 150, y: 10, ...finger });
  pointer(h.w, chips()[1], "pointermove", { x: 154, y: 13, ...finger });
  await wait(LONG_PRESS_WAIT);
  assert(ghost(), `${h.name}: a small wobble still lifts`);
  pointer(h.w, chips()[1], "pointercancel", { x: 154, y: 13, ...finger });
  await h.flush();
  assert.equal(ghost(), null);

  // Desktop unchanged: holding the mouse on a tag does not lift it; the click removes (v1).
  await h.setTags(["A", "B", "C"]);
  pointer(h.w, chips()[1], "pointerdown", { x: 150 });
  await wait(LONG_PRESS_WAIT);
  assert.equal(ghost(), null, `${h.name}: no long press with a mouse`);
  pointer(h.w, chips()[1], "pointerup", { x: 150 });
  tapClick(h.w, chips()[1]);
  await h.flush();
  assert.deepEqual(h.tags(), ["A", "C"], `${h.name}: mouse click removes (also right after a cancelled long press)`);

  // The v2 handle drag is unchanged with a finger (no long press needed).
  await h.setTags(["A", "B", "C"]);
  const handle = () => h.editor().querySelectorAll("[data-session-tag-handle]")[2];
  pointer(h.w, handle(), "pointerdown", { x: 225, ...finger });
  pointer(h.w, handle(), "pointermove", { x: 200, ...finger });
  pointer(h.w, handle(), "pointermove", { x: 5, ...finger });
  assert(ghost(), `${h.name}: handle lifts without waiting`);
  pointer(h.w, handle(), "pointerup", { x: 5, ...finger });
  await h.flush();
  assert.deepEqual(h.tags(), ["C", "A", "B"]);
}

async function itemThree(h) {
  const candidates = () =>
    [...h.editor().querySelectorAll("[data-session-tag-candidate]")].map((b) =>
      b.textContent.trim()
    );
  // "Review" chosen does not hide "review" among the recent tags; both can be selected.
  await h.setTags(["Review"], ["review", "Tunnel"]);
  assert.deepEqual(candidates(), ["review", "Tunnel"], `${h.name}: review still offered`);
  h.editor().querySelector('[data-session-tag-candidate="review"]').click();
  await h.flush();
  assert.deepEqual(h.tags(), ["Review", "review"], `${h.name}: Review and review coexist`);
  // Typed text that differs only in case is a new tag, spelled as typed.
  h.input().focus();
  typeInto(h, "REVIEW");
  h.input().dispatchEvent(
    new h.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
  );
  await h.flush();
  assert.deepEqual(h.tags(), ["Review", "review", "REVIEW"]);
  await h.setTags([], ["Review"]);
  h.input().focus();
  typeInto(h, "review");
  h.input().dispatchEvent(
    new h.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
  );
  await h.flush();
  assert.deepEqual(h.tags(), ["review"], `${h.name}: typed case kept, not the recent spelling`);
  // Full-width and half-width forms are still the same tag.
  await h.setTags(["Review"], ["Tunnel"]);
  h.input().focus();
  typeInto(h, "Ｒｅｖｉｅｗ");
  h.input().dispatchEvent(
    new h.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
  );
  await h.flush();
  assert.deepEqual(h.tags(), ["Review"], `${h.name}: full-width Review is a duplicate`);
  assert.equal(h.error(), "Session tag 2 duplicates an earlier tag.");
  assert.equal(h.input().value, "Ｒｅｖｉｅｗ");
}

const ITEMS = [
  ["item 1: a finger tap on x keeps the focus (no cursor, no keyboard)", itemOne],
  ["item 2: long press lifts the tag for dragging; tap and scroll unchanged", itemTwo],
  ["item 3: case-different tags coexist; NFKC forms are one", itemThree],
];

for (const [label, run] of ITEMS) {
  test(`P401 v3 React SessionTagPicker ${label}`, async () => {
    const h = await chatHarness();
    try {
      await run(h);
    } finally {
      h.dom.window.close();
    }
  });
}

test("P401 v3 React SessionTagPicker commit accepts case-different tags", async () => {
  const h = await chatHarness();
  try {
    await h.setTags(["Review", "review"]);
    assert.deepEqual(Array.from(h.commitForSave()), ["Review", "review"]);
  } finally {
    h.dom.window.close();
  }
});

test("P401 v3 Session Setup and Profile mount the tested React SessionTagPicker", () => {
  for (const source of [
    "../web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx",
    "../web-chat/src/oysterun/surfaces/profile/ProfileSurface.tsx",
  ]) {
    const text = readFileSync(new URL(source, import.meta.url), "utf8");
    assert.match(text, /import \{ SessionTagPicker \}/);
    assert.match(text, /<SessionTagPicker/);
  }
});

test("P401 v3 Chat Profile Save rules accept case-different tags", () => {
  const profile = readFileSync(
    new URL("../web-chat/src/oysterun/surfaces/profile/ProfileSurface.tsx", import.meta.url),
    "utf8"
  );
  const rule = profile.slice(profile.indexOf("const normalizeProfileTags"));
  assert.match(rule, /const identity = tag\.normalize\('NFKC'\);/);
  assert(!/toLocaleLowerCase|toLowerCase/.test(rule.slice(0, rule.indexOf("function ProfileStreamState"))));
});

test("P401 v3 Host: case-different tags are separate; NFKC forms are one", () => {
  assert.equal(sessionTagIdentity("Ｒｅｖｉｅｗ"), "Review");
  assert.notEqual(sessionTagIdentity("Review"), sessionTagIdentity("review"));
  assert.deepEqual(normalizeSessionTags(["Review", "review", "REVIEW"]), ["Review", "review", "REVIEW"]);
  assert.throws(
    () => normalizeSessionTags(["Review", "Ｒｅｖｉｅｗ"]),
    (error) => error.code === "duplicate_session_tag"
  );

  // Recent tags keep both spellings; a full-width use replaces the same tag.
  const root = mkdtempSync(join(tmpdir(), "p401v3-tags-"));
  const recent = new RecentSessionTagsStore(root);
  recent.recordSuccessfulUse(["Review"]);
  assert.deepEqual(recent.recordSuccessfulUse(["review"]), ["review", "Review"]);
  assert.deepEqual(recent.recordSuccessfulUse(["Ｒｅｖｉｅｗ"]), ["Ｒｅｖｉｅｗ", "review"]);

  // Sessions-list groups: two groups on the Host and in both web clients.
  const rows = [
    { session_id: "s1", tags: ["Review", "x"] },
    { session_id: "s2", tags: ["review"] },
    { session_id: "s3", tags: ["Ｒｅｖｉｅｗ"] },
  ];
  const host = groupRunningSessionsByPrimaryTag(rows);
  assert.deepEqual(
    host.groups.map((g) => [g.identity, g.label, g.sessions.map((s) => s.session_id)]),
    [
      ["Review", "Review", ["s1", "s3"]],
      ["review", "review", ["s2"]],
    ]
  );
  const client = groupClientRows(rows);
  assert.deepEqual(
    client.groups.map((g) => [g.identity, g.rows.map((r) => r.session_id)]),
    [
      ["Review", ["s1", "s3"]],
      ["review", ["s2"]],
    ]
  );
  assert.equal(isSessionTagGroupExpanded({ review: false }, "Review"), true, "collapse state per group");
  assert.equal(isSessionTagGroupExpanded({ review: false }, "review"), false);
});

test("P401 v3 Host: category labels per case, a label store written before v3 still reads and saves", () => {
  const root = mkdtempSync(join(tmpdir(), "p401v3-labels-"));
  const store = new SessionTagLabelsStore(root);
  // Written by an earlier version: one label for "review", keyed in lower case.
  store.writeState({
    contract: "oysterun.session_tag_labels.v1",
    sequence: 1,
    labels: { review: { label: "Review", sequence: 1 } },
  });
  const owners = [
    { session_id: "a", tags: ["Review"] },
    { session_id: "b", tags: ["review"] },
  ];
  const labels = store.labelsFor(owners);
  assert.equal(labels.storeError, undefined, "the earlier store still reads");
  assert.equal(labels.get("Review"), "Review");
  assert.equal(labels.get("review"), "review");

  const switcher = buildSessionSwitcherRows({
    liveSessions: [
      { id: "a", agentId: "aa", sessionName: "A", tags: ["Review"] },
      { id: "b", agentId: "bb", sessionName: "B", tags: ["review"] },
    ],
    tagLabels: labels,
  });
  const byId = Object.fromEntries(switcher.map((row) => [row.session_id, row]));
  assert.equal(byId.a.primary_tag_label, "Review");
  assert.equal(byId.b.primary_tag_label, "review");
  for (const row of switcher) {
    assert.equal(normalizePrimarySessionTagLabel(row), row.primary_tag_label);
  }
  assert.throws(
    () => normalizePrimarySessionTagLabel({ tags: ["review"], primary_tag_label: "Review" }),
    /Category label must match the primary tag/
  );

  // A tag save works on the earlier store and writes the current keys.
  let saved = null;
  commitSessionTagSave({
    tags: ["review", "Other"],
    writeTags: (tags) => {
      saved = tags;
      owners[1].tags = tags;
    },
    rollbackTags: () => {},
    store,
    owners: () => owners,
  });
  assert.deepEqual(saved, ["review", "Other"]);
  const after = JSON.parse(readFileSync(store.path, "utf8"));
  // `labels` keeps the earlier (lower-case key) form for earlier Host versions; `case_labels` is per case.
  assert.deepEqual(Object.keys(after.labels).sort(), ["other", "review"]);
  assert.equal(after.labels.review.label, "review", "the earlier form keeps the latest spelling");
  assert.deepEqual(Object.keys(after.case_labels).sort(), ["Other", "Review", "review"]);
  assert.equal(after.case_labels.Review.label, "Review");
  assert.equal(after.case_labels.review.label, "review");
});

test("P401 v3 web: a category label must match the primary tag's case", () => {
  const row = (tags, label) => ({
    kind: "running",
    session_id: "s",
    agent_id: "a",
    session_name: "S",
    tags,
    primary_tag_label: label,
    agent_folder: null,
    runtime: null,
    model: null,
    started_at: null,
    last_active_at: null,
    resume_unavailable_reason: null,
    running: true,
    resume_supported: false,
    collection_revision: 1,
    row_revision: 1,
  });
  const snapshot = (rows) => ({
    contract: "oysterun.session_collection_snapshot.v1",
    collection_id: "p401v3",
    revision: 1,
    rows,
  });
  const check = (rows) => {
    try {
      assertSessionCollectionSnapshot(snapshot(rows));
      return null;
    } catch (error) {
      return error.message;
    }
  };
  assert.equal(
    check([row(["review"], "Review")]),
    "Session data category label must match the primary tag."
  );
  assert.equal(check([row(["review"], "review")]), null);
  assert.equal(check([row(["Ｒｅｖｉｅｗ"], "Review")]), null, "an NFKC form of the primary tag is the same tag");
});
