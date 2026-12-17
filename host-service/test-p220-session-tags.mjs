// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { FETCH_ROUTE } from "./cli-test-route.mjs";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_SESSION_TAGS,
  RecentSessionTagsStore,
  canonicalSessionTags,
  groupRunningSessionsByPrimaryTag,
  normalizeSessionTags,
  parseSessionTagsCliValue,
  sessionTagIdentity,
} from "./session-tags.mjs";
import { dispatchProductCommand } from "./cli/product-cli.mjs";
import {
  groupRunningSessionsByPrimaryTag as groupClientRows,
  isSessionTagGroupExpanded,
  readSessionTagExpansionState,
  writeSessionTagExpansionState,
} from "../dev/client/session-data/session-tag-groups.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const source = (path) => readFileSync(join(root, path), "utf8");
const response = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
});

assert.deepEqual(normalizeSessionTags(["  Research  ", "Parent"]), [
  "Research",
  "Parent",
]);
// P401 v3: case matters; full-width and half-width forms are one tag.
assert.equal(sessionTagIdentity("Ｒｅｓｅａｒｃｈ"), "Research");
assert.notEqual(sessionTagIdentity("research"), sessionTagIdentity("Research"));
assert.throws(
  () => normalizeSessionTags(["Research", "Ｒｅｓｅａｒｃｈ"]),
  (error) => error.code === "duplicate_session_tag"
);
assert.throws(
  () => normalizeSessionTags(Array.from({ length: MAX_SESSION_TAGS + 1 }, (_, i) => `t${i}`)),
  (error) => error.code === "too_many_session_tags"
);
assert.throws(
  () => normalizeSessionTags(["line\nbreak"]),
  (error) => error.code === "session_tag_control_character_forbidden"
);
assert.throws(
  () => normalizeSessionTags(["line\u2028break"]),
  (error) => error.code === "session_tag_control_character_forbidden"
);
assert.throws(
  () => normalizeSessionTags(["comma,value"]),
  (error) => error.code === "session_tag_comma_forbidden"
);
assert.throws(
  () => normalizeSessionTags(["a".repeat(129)]),
  (error) => error.code === "session_tag_too_long"
);
assert.deepEqual(normalizeSessionTags(["👨‍👩‍👧‍👦".repeat(128)]).length, 1);
assert.deepEqual(parseSessionTagsCliValue("Research,Parent"), [
  "Research",
  "Parent",
]);
assert.deepEqual(canonicalSessionTags({}), []);

const grouped = groupRunningSessionsByPrimaryTag([
  { id: "untagged" },
  { id: "first", tags: ["Research"] },
  { id: "second", tags: ["Personal"] },
  { id: "third", tags: ["Ｒｅｓｅａｒｃｈ", "Later"] },
]);
assert.deepEqual(grouped.untagged.map((row) => row.id), ["untagged"]);
assert.deepEqual(grouped.groups.map((group) => group.label), [
  "Research",
  "Personal",
]);
assert.deepEqual(grouped.groups[0].sessions.map((row) => row.id), [
  "first",
  "third",
]);
assert.deepEqual(
  groupClientRows([
    { id: "u", tags: [] },
    { id: "a", tags: ["A"] },
    { id: "b", tags: ["Ａ"] },
  ]).groups[0].rows.map((row) => row.id),
  ["a", "b"]
);

const memory = new Map();
const storage = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => memory.set(key, value),
};
assert.equal(isSessionTagGroupExpanded({}, "Research"), true);
writeSessionTagExpansionState(storage, "http://host:9903", { research: false });
const expansion = readSessionTagExpansionState(storage, "http://host:9903");
assert.equal(isSessionTagGroupExpanded(expansion, "ｒｅｓｅａｒｃｈ"), false);
assert.equal(isSessionTagGroupExpanded(expansion, "Research"), true);
assert.deepEqual(readSessionTagExpansionState(storage, "http://other:9903"), {});

const temp = mkdtempSync(join(tmpdir(), "oysterun-p220-tags-"));
try {
  const recent = new RecentSessionTagsStore(temp);
  assert.deepEqual(recent.read(), []);
  assert.deepEqual(recent.recordSuccessfulUse(["First", "Second"]), [
    "First",
    "Second",
  ]);
  // P401 v3: "Ｓｅｃｏｎｄ" (full-width) replaces "Second"; "second" would be a new tag.
  assert.deepEqual(recent.recordSuccessfulUse(["Ｓｅｃｏｎｄ", "Third"]), [
    "Ｓｅｃｏｎｄ",
    "Third",
    "First",
  ]);
  for (let index = 0; index < 12; index += 1) {
    recent.recordSuccessfulUse([`tag-${index}`]);
  }
  assert.equal(recent.read().length, 10);

  const historyDir = join(temp, "history");
  mkdirSync(historyDir);
  const historyPath = join(historyDir, "session-history.json");
  const legacy = [
    {
      session_id: "legacy",
      session_name: "Legacy",
      agent_id: "agent",
      agent_folder: temp,
      created_at: "2026-01-01T00:00:00.000Z",
      last_active_at: "2026-01-01T00:00:00.000Z",
    },
    {
      session_id: "corrupt-tags",
      session_name: "Corrupt Tags",
      agent_id: "agent",
      agent_folder: temp,
      tags: ["Research", "Ｒｅｓｅａｒｃｈ"],
      created_at: "2026-01-02T00:00:00.000Z",
      last_active_at: "2026-01-02T00:00:00.000Z",
    },
  ];
  writeFileSync(historyPath, `${JSON.stringify(legacy, null, 2)}\n`);
  const before = readFileSync(historyPath, "utf8");
  process.env.OYSTERUN_CONFIG_DIR = historyDir;
  const historyModule = await import(`./session-history.mjs?p220=${Date.now()}`);
  const projectedHistory = historyModule.getSessionHistory();
  assert.deepEqual(
    projectedHistory.find((entry) => entry.session_id === "legacy")?.tags,
    []
  );
  const corruptProjection = projectedHistory.find(
    (entry) => entry.session_id === "corrupt-tags"
  );
  assert.deepEqual(corruptProjection?.tags, []);
  assert.equal(
    corruptProjection?.session_tags_error?.code,
    "duplicate_session_tag"
  );
  assert.equal(readFileSync(historyPath, "utf8"), before);
  historyModule.updateSessionRecord("corrupt-tags", {
    last_active_at: "2026-01-03T00:00:00.000Z",
  });
  assert.deepEqual(
    JSON.parse(readFileSync(historyPath, "utf8")).find(
      (entry) => entry.session_id === "corrupt-tags"
    )?.tags,
    ["Research", "Ｒｅｓｅａｒｃｈ"]
  );
} finally {
  delete process.env.OYSTERUN_CONFIG_DIR;
  rmSync(temp, { recursive: true, force: true });
}

const calls = [];
const fetchFn = async (url, init) => {
  calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
  if (url.includes("/session/status")) {
    return response(200, {
      session_id: "s1",
      session_name: "One",
      agent_id: "a1",
      tags: ["Research", "Parent"],
    });
  }
  return response(200, {
    success: true,
    session_id: "s1",
    tags: calls.at(-1)?.body?.tags || [],
  });
};
const common = { host: "http://127.0.0.1:9903", token: "token" };
await dispatchProductCommand({
    transport: FETCH_ROUTE,
  module: "sessions",
  action: "start",
  rest: [],
  options: { ...common, agentId: "a1", tags: "Research,Parent" },
  env: {},
  fetchFn,
});
assert.deepEqual(calls[0].body.tags, ["Research", "Parent"]);
const profile = await dispatchProductCommand({
    transport: FETCH_ROUTE,
  module: "sessions",
  action: "profile",
  rest: ["get"],
  options: { ...common, sessionId: "s1" },
  env: {},
  fetchFn,
});
assert.deepEqual(profile.tags, ["Research", "Parent"]);
const cleared = await dispatchProductCommand({
    transport: FETCH_ROUTE,
  module: "sessions",
  action: "profile",
  rest: ["update"],
  options: { ...common, sessionId: "s1", clearTags: true },
  env: {},
  fetchFn,
});
assert.deepEqual(calls.at(-1).body.tags, []);
assert.deepEqual(cleared.tags, []);
await assert.rejects(
  dispatchProductCommand({
    transport: FETCH_ROUTE,
    module: "sessions",
    action: "profile",
    rest: ["update"],
    options: {
      ...common,
      sessionId: "s1",
      tags: "Research",
      clearTags: true,
    },
    env: {},
    fetchFn,
  }),
  /mutually exclusive/
);

const server = source("host-service/server.mjs");
for (const required of [
  "tags: sessionTags",
  "tags: resumedTags",
  "tags: canonicalSessionTags(restarted)",
  "saveSuccessfulSessionTags(session, nextTags)",
  "RecentSessionTagsStore",
  "recordSuccessfulSessionTagsUse(session, saved)",
]) {
  assert.ok(server.includes(required), `missing lifecycle tag contract: ${required}`);
}
const sessions = source("dev/client/web-chat/src/oysterun/surfaces/sessions/SessionsSurface.tsx");
const setup = source("dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx");
const profileSource = source("dev/client/web-chat/src/oysterun/surfaces/profile/ProfileSurface.tsx");
for (const required of [
  'id="create-tags-editor"',
]) {
  assert.ok(setup.includes(required), `missing React Setup tag contract: ${required}`);
}
assert.match(profileSource, /id="oysterun-profile-tags"/);
assert.match(profileSource, /\/session\/profile-config/);
// P421: the sidebar is the only Session list; tag groups fold there.
assert.doesNotMatch(sessions, /groupRunningSessionsByPrimaryTag/);
assert.ok(!setup.includes('id="host-default-tags"'));
assert.ok(!profileSource.includes('id="host-default-tags"'));
assert.match(
  source("dev/client/web/src/styles.css"),
  /\.session-section-rows\[hidden\]\s*\{\s*display:\s*none;/,
  "collapsed dashboard categories must hide their Session rows"
);
const chat = source("dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx");
assert.match(chat, /groupRunningSessionsByPrimaryTag\(runningRows\)/);
assert.match(chat, /tagExpansionOwner\.toggleExpanded\(identity\)/);
assert.doesNotMatch(chat, /Expand all Session categories|Collapse all Session categories/);
assert.doesNotMatch(chat, /History Sessions|data-session-tag-badge/);

console.log("P220 Session tags focused contract checks passed");
