// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  getSessionTagExpansionStateOwner,
  isSessionTagGroupExpanded,
  readSessionTagExpansionState,
  sessionTagExpansionStorageKey,
} from "../dev/client/session-data/session-tag-groups.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = (relativePath) => readFileSync(join(root, relativePath), "utf8");

const values = new Map();
let writes = 0;
const storage = {
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, value) => {
    writes += 1;
    values.set(key, value);
  },
};

const host = "http://127.0.0.1:9251";
const first = getSessionTagExpansionStateOwner(storage, host, null);
const second = getSessionTagExpansionStateOwner(storage, host, null);
assert.equal(first, second, "one exact Host must reuse one mounted-state owner");
assert.equal(isSessionTagGroupExpanded(first.getState(), "Beta8"), true);

const observations = [];
const unsubscribe = second.subscribe((state) => observations.push({ ...state }));
// P401 v3: case matters, width does not ("ｂｅｔａ8" is "beta8").
assert.equal(first.toggleExpanded("ｂｅｔａ8"), true);
assert.equal(writes, 1, "one header action must persist exactly once");
assert.equal(isSessionTagGroupExpanded(second.getState(), "beta8"), false);
assert.deepEqual(observations, [{ beta8: false }]);
assert.equal(first.toggleExpanded("beta8"), true);
assert.equal(writes, 2);
assert.equal(isSessionTagGroupExpanded(second.getState(), "ｂｅｔａ8"), true);

// A document reload creates a new Storage wrapper and a new in-memory owner.
// It must reconstruct the collapsed state from the durable browser store.
first.setExpanded("Reload only", false);
const reloadedStorage = {
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, value),
};
const afterReload = getSessionTagExpansionStateOwner(reloadedStorage, host, null);
assert.equal(
  isSessionTagGroupExpanded(afterReload.getState(), "Reload only"),
  false,
  "a user-collapsed Sessions category must remain collapsed after reload"
);

first.setAllExpanded(["beta8", "Research"], false);
assert.equal(writes, 4, "Expand/Collapse all must perform one shared-state write");
assert.equal(isSessionTagGroupExpanded(first.getState(), "Research"), false);
assert.equal(isSessionTagGroupExpanded(first.getState(), "research"), true, "another case is another group");
assert.equal(isSessionTagGroupExpanded(first.getState(), "personal"), true);
unsubscribe();

const otherHost = getSessionTagExpansionStateOwner(
  storage,
  "http://127.0.0.1:9252",
  null
);
assert.equal(isSessionTagGroupExpanded(otherHost.getState(), "beta8"), true);

values.set(sessionTagExpansionStorageKey("invalid-host"), "not-json");
assert.deepEqual(readSessionTagExpansionState(storage, "invalid-host"), {});
values.set(
  sessionTagExpansionStorageKey("normalized-host"),
  JSON.stringify({ "ＲＥＳＥＡＲＣＨ": false, invalid: "false" })
);
assert.deepEqual(readSessionTagExpansionState(storage, "normalized-host"), {
  RESEARCH: false,
});

const dashboardCss = source("dev/client/web/src/styles.css");
const chat = source("dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx");
const chatCss = source("dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.css.ts");

assert.match(dashboardCss, /\.session-group-heading-row \{[^]*min-height:\s*44px/);
assert.match(
  dashboardCss,
  /@media \(max-width: 560px\)[^]*\.session-group-heading-row \{\s*min-height:\s*48px/
);
assert.doesNotMatch(dashboardCss, /\.session-group-heading-row[^}]*(sticky|fixed)/);

assert.match(chat, /className=\{css\.GroupHeader\}[^]*aria-expanded=\{expanded\}/);
assert.match(chat, /data-oysterun-session-tag-group-toggle/);
assert.doesNotMatch(chat, /className=\{css\.GroupToggle\}/);
assert.match(chat, /tagExpansionOwner\.subscribe/);
assert.match(chatCss, /export const GroupHeader = style\(\{[^]*minHeight: 44/);
assert.match(chatCss, /'\(max-width: 520px\)': \{ minHeight: 48 \}/);
assert.doesNotMatch(chatCss, /export const GroupHeader = style\(\{[^}]*(sticky|fixed)/);

// P421: the Session sidebar is the only Session list (the Sessions page is gone).
test("P251 the Session list persists category expansion through the shared owner", () => {
  assert.match(chat, /getSessionTagExpansionStateOwner/);
  assert.match(chat, /groupRunningSessionsByPrimaryTag\(runningRows\)/);
  assert.match(chat, /tagExpansionOwner\.subscribe/);
});

console.log("P251 shared Session category header focused checks passed");
