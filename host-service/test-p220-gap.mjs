// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import {
  SessionTagLabelsStore,
  commitSessionTagSave,
  resolveSessionStartTags,
  canonicalSessionTags,
  normalizeSessionTags,
  countVisibleSessionTagCharacters,
} from "./session-tags.mjs";
import { dispatchProductCommand, parseCliArgv } from "./cli/product-cli.mjs";
import { groupRunningSessionsByPrimaryTag } from "../dev/client/session-data/session-tag-groups.mjs";
import { SessionCollectionService } from "./session-collection-service.mjs";
import { createSessionDataController } from "../dev/client/session-data/session-data-controller.mjs";
import { buildSessionSwitcherRows } from "./session-switcher-projection.mjs";

const fakeAuth = {
  grant: { grant_kind: "live_session" },
  actorSession: { id: "parent", sessionName: "Parent Current" },
};
test("direct default uses verified live actor only; explicit values and [] win; copied rename independent", () => {
  const tags = resolveSessionStartTags({}, fakeAuth);
  assert.deepEqual(tags, ["Parent Current"]);
  assert.deepEqual(resolveSessionStartTags({ tags: ["B", "A"] }, fakeAuth), [
    "B",
    "A",
  ]);
  assert.deepEqual(resolveSessionStartTags({ tags: [] }, fakeAuth), []);
  for (const auth of [
    { mode: "dashboard" },
    {
      grant: { grant_kind: "scheduler_run" },
      session: { sessionName: "Wrong" },
    },
    { grant: { grant_kind: "live_session" } },
  ])
    assert.deepEqual(resolveSessionStartTags({}, auth), []);
  const changed = {
    ...fakeAuth,
    actorSession: { ...fakeAuth.actorSession, sessionName: "Renamed" },
  };
  assert.deepEqual(tags, ["Parent Current"]);
  assert.deepEqual(resolveSessionStartTags({}, changed), ["Renamed"]);
  for (const name of ["x".repeat(129), "comma,value", "line\nbreak", ""])
    assert.throws(() =>
      resolveSessionStartTags(
        {},
        { ...fakeAuth, actorSession: { sessionName: name } }
      )
    );
});
const mock = () => {
  const calls = [];
  return {
    calls,
    fetchFn: async (url, init) => {
      calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify(
            url.includes("/sessions/history")
              ? {
                  sessions: [
                    {
                      session_id: "s",
                      agent_id: "a",
                      agent_folder: "/synthetic",
                      runtime: "codex",
                      model: "mock",
                    },
                  ],
                }
              : { success: true }
          ),
      };
    },
  };
};
async function start(argv) {
  const m = mock();
  await dispatchProductCommand({
    module: "sessions",
    action: "start",
    rest: [],
    options: {
      host: "https://synthetic.invalid",
      token: "synthetic",
      agentId: "child",
      ...parseCliArgv(argv).options,
    },
    env: {},
    fetchFn: m.fetchFn,
  });
  return m.calls[0].body;
}
test("actual CLI argv omitted / ordered / clear / empty / missing / mutual-exclusion", async () => {
  // P890: omitted tags on CLI sessions start is rejected with exit code 2 (no parent-name default).
  await assert.rejects(
    start([]),
    (err) => err?.exitCode === 2 && /--tags|--clear-tags/.test(err?.message || "")
  );
  assert.deepEqual((await start(["--tags", "B,A"])).tags, ["B", "A"]);
  assert.deepEqual((await start(["--clear-tags"])).tags, []);
  assert.deepEqual((await start(["--tags", "[]"])).tags, ["[]"]);
  // P401 v3: case matters, so "A,a" is two tags; "A,Ａ" (full-width) is one tag twice.
  assert.deepEqual((await start(["--tags", "A,a"])).tags, ["A", "a"]);
  for (const argv of [
    ["--tags", ""],
    ["--tags"],
    ["--tags="],
    ["--tags", "A", "--clear-tags"],
    ["--tags=", "--clear-tags"],
    ["--tags", "A,,B"],
    ["--tags", "A,Ａ"],
  ])
    await assert.rejects(start(argv));
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p220-gap-"));
  return {
    root,
    store: new SessionTagLabelsStore(root),
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}
// P401 v3: case matters, so the spellings of one tag below differ only in width (NFKC).
test("label saves survive activity/reload/>10 identities, removal of winner and secondary saves; legacy is stable", () => {
  const f = fixture();
  try {
    let owners = [
      { session_id: "b", tags: ["Ｒｅｓｅａｒｃｈ"] },
      { session_id: "a", tags: ["Research"] },
    ];
    assert.equal(f.store.labelsFor(owners).get("Research"), "Research");
    assert.equal(
      f.store.labelsFor([...owners].reverse()).get("Research"),
      "Research"
    );
    f.store.recordSuccessfulSave(owners[0].tags, owners);
    assert.equal(f.store.labelsFor(owners).get("Research"), "Ｒｅｓｅａｒｃｈ");
    owners.push({ session_id: "c", tags: ["Other", "Ｒesearch"] });
    f.store.recordSuccessfulSave(owners[2].tags, owners);
    assert.equal(f.store.labelsFor(owners).get("Research"), "Ｒesearch");
    owners[2].tags = ["Other"];
    f.store.recordSuccessfulSave(owners[2].tags, owners);
    assert.equal(f.store.labelsFor(owners).get("Research"), "Ｒesearch");
    for (let i = 0; i < 15; i++) {
      owners.push({ session_id: `more${i}`, tags: [`Category${i}`] });
      f.store.recordSuccessfulSave([`Category${i}`], owners);
    }
    const reopened = new SessionTagLabelsStore(f.root);
    assert.equal(
      reopened.labelsFor([...owners].reverse()).get("Research"),
      "Ｒesearch"
    );
    assert(Object.keys(reopened.read().labels).length > 10);
    owners = owners.filter(
      (o) =>
        !o.tags.some((t) => t.normalize("NFKC") === "Research")
    );
    reopened.recordSuccessfulSave([], owners);
    assert(!Object.hasOwn(reopened.read().labels, "Research"));
    const before = readFileSync(reopened.path, "utf8");
    reopened.labelsFor(owners);
    assert.equal(readFileSync(reopened.path, "utf8"), before);
  } finally {
    f.close();
  }
});
test("tag/admission/required-label/publish failures and cancelled operation never win; rollback and no swallowed warnings", () => {
  const f = fixture();
  try {
    let owner = { session_id: "a", tags: ["Research"] };
    f.store.recordSuccessfulSave(owner.tags, [owner]);
    const before = readFileSync(f.store.path, "utf8");
    let admitted = false;
    for (const stage of [
      "tags",
      "admission",
      "labels",
      "publish",
      "cancelled",
    ]) {
      const previous = owner.tags;
      const store =
        stage === "labels"
          ? new SessionTagLabelsStore(f.root, {
              replace: () => {
                throw Error("injected label write");
              },
            })
          : f.store;
      assert.throws(
        () =>
          commitSessionTagSave({
            tags: ["Ｒｅｓｅａｒｃｈ"],
            store,
            owners: () => [owner],
            writeTags: (t) => {
              owner.tags = t;
              if (stage === "tags") throw Error("injected tags write");
            },
            rollbackTags: () => {
              owner.tags = previous;
            },
            admit: () => {
              admitted = true;
              if (stage === "admission" || stage === "cancelled")
                throw Error("injected " + stage);
            },
            rollbackAdmission: () => {
              admitted = false;
            },
            publish: () => {
              if (stage === "publish") throw Error("injected projection");
            },
          }),
        /injected/
      );
      assert.deepEqual(owner.tags, ["Research"]);
      assert.equal(admitted, false);
      assert.equal(readFileSync(f.store.path, "utf8"), before);
    }
    // Cancelled before commit performs no save. Omitted restore persists tags but
    // does not touch sequence/spelling, even if another legacy row has new casing.
    const prior = owner.tags;
    commitSessionTagSave({
      tags: ["Ｒｅsearch"],
      writeTags: (t) => (owner.tags = t),
      rollbackTags: () => (owner.tags = prior),
      store: f.store,
      owners: () => [owner],
      promote: false,
    });
    assert.equal(readFileSync(f.store.path, "utf8"), before);
    assert.equal(f.store.labelsFor([owner]).get("Research"), "Research");
  } finally {
    f.close();
  }
});
test("canonical label projects into collection snapshot and cross-owner delta, grouping preserves values/order", async () => {
  const f = fixture();
  try {
    const owners = [
      { id: "a", agentId: "aa", sessionName: "A", tags: ["Research"] },
      { id: "b", agentId: "bb", sessionName: "B", tags: ["Ｒｅｓｅａｒｃｈ"] },
    ];
    const readRows = () =>
      buildSessionSwitcherRows({
        liveSessions: owners,
        metadataOnly: true,
        tagLabels: f.store.labelsFor(owners),
      });
    const collection = new SessionCollectionService({ readRows });
    collection.reconcile({ changeKinds: ["create"] });
    const before = collection.snapshot({ view: "running" });
    f.store.recordSuccessfulSave(["Ｒｅｓｅａｒｃｈ"], owners);
    collection.reconcile({
      changeKinds: ["tags", "category"],
      affectedSessionIds: ["b"],
    });
    const after = collection.snapshot({ view: "running" });
    assert(
      after.rows.every((row) => row.primary_tag_label === "Ｒｅｓｅａｒｃｈ")
    );
    const delta = collection.delta({
      collectionId: before.collection_id,
      sinceRevision: before.revision,
      view: "running",
    });
    assert.deepEqual(delta.upserts.map((r) => r.session_id).sort(), ["a", "b"]);
    const controller = createSessionDataController({
      scope: "synthetic-labels",
      readCollectionSnapshot: () => before,
      readCollectionDelta: () => delta,
      readDecoration: () => ({
        status: "session_list_previews",
        previews: [],
        session_rows: [],
        session_count: 0,
        unread_session_count: 0,
        session_switcher_projection_contract:
          "routec.p217_live_session_switcher_projection.v1",
        session_switcher_projection_batched: true,
        session_switcher_per_row_http_requests: 0,
        session_switcher_matrix_query_count: 0,
        unread_scope: "live",
        unread_projection_contract:
          "routec.p236_live_completed_session_unread_projection.v1",
      }),
    });
    await controller.refreshMetadata();
    assert(
      controller
        .getSnapshot()
        .rows.every((r) => r.primary_tag_label === "Research")
    );
    await controller.reconcileCollection({ changed: true });
    assert(
      controller
        .getSnapshot()
        .rows.every((r) => r.primary_tag_label === "Ｒｅｓｅａｒｃｈ")
    );
    const grouped = groupRunningSessionsByPrimaryTag(
      controller.getSnapshot().rows
    );
    assert.equal(grouped.groups[0].label, "Ｒｅｓｅａｒｃｈ");
    assert.deepEqual(
      grouped.groups[0].rows.map((r) => r.tags),
      [["Research"], ["Ｒｅｓｅａｒｃｈ"]]
    );
  } finally {
    f.close();
  }
});
test("Unicode plain/combining/emoji 128 accepted 129 rejected; fifty family emoji never truncated", () => {
  for (const raw of [
    "line\nbreak",
    "newline\n",
    "\tleading",
    "line\u2028break",
  ])
    assert.throws(
      () => normalizeSessionTags([raw]),
      (e) => e.code === "session_tag_control_character_forbidden"
    );
  for (const char of ["a", "e\u0301", "👨‍👩‍👧‍👦"]) {
    assert.deepEqual(normalizeSessionTags([char.repeat(128)]), [
      char.repeat(128),
    ]);
    assert.throws(
      () => normalizeSessionTags([char.repeat(129)]),
      (e) => e.code === "session_tag_too_long"
    );
  }
  const tag = "👨‍👩‍👧‍👦".repeat(50);
  assert.equal(tag.length, 550);
  assert.equal(countVisibleSessionTagCharacters(tag), 50);
  assert.deepEqual(normalizeSessionTags([tag]), [tag]);
  const source = readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/surfaces/profile/SessionTagPicker.tsx",
      import.meta.url
    ),
    "utf8"
  );
  assert(!source.includes("maxLength="));
});
test("Host source binds validated actor and successful boundaries without changing resume defaults or P283", () => {
  const s = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const start = s.slice(
    s.indexOf("    // ── POST /session/start"),
    s.indexOf("    // ── P203 callback")
  );
  assert(
    start.indexOf("if (!auth) return") <
      start.indexOf("resolveSessionStartTags(body, auth)")
  );
  assert(start.includes("tags: sessionTags"));
  assert(start.includes("parentSessionId: auth.actorSession?.id || null"));
  assert(s.includes(": canonicalSessionTags(sourceRecord)"));
  assert(
    s.includes('promote: Object.prototype.hasOwnProperty.call(body, "tags")')
  );
  const profile = s.slice(
    s.indexOf("    // ── PATCH /session/profile-config"),
    s.indexOf("    // ── GET/PATCH /session/notification-settings")
  );
  assert(
    profile.indexOf("const response = {") <
      profile.indexOf("saveSuccessfulSessionTags(session, nextTags)")
  );
});

test("real bounded history bytes roll back after required label failure; missing legacy tags remain untouched", async () => {
  const f = fixture();
  try {
    process.env.OYSTERUN_CONFIG_DIR = f.root;
    const history = await import(
      `./session-history.mjs?p220-gap=${Date.now()}`
    );
    writeFileSync(
      join(f.root, "session-history.json"),
      JSON.stringify([
        {
          session_id: "a",
          session_name: "A",
          agent_id: "aa",
          agent_folder: f.root,
          tags: ["Research"],
        },
        {
          session_id: "legacy",
          session_name: "L",
          agent_id: "ll",
          agent_folder: f.root,
        },
      ]) + "\n"
    );
    const path = join(f.root, "session-history.json");
    const before = readFileSync(path, "utf8");
    const rollback = history.captureSessionTagsHistoryRollback();
    const store = new SessionTagLabelsStore(f.root, {
      replace: () => {
        throw Error("required label failure");
      },
    });
    assert.throws(
      () =>
        commitSessionTagSave({
          tags: ["Ｒｅsearch"],
          store,
          owners: history.getSessionHistory,
          writeTags: (tags) => history.updateSessionRecord("a", { tags }),
          rollbackTags: rollback,
        }),
      /required label failure/
    );
    assert.equal(readFileSync(path, "utf8"), before);
    assert(!Object.hasOwn(JSON.parse(readFileSync(path))[1], "tags"));
  } finally {
    delete process.env.OYSTERUN_CONFIG_DIR;
    f.close();
  }
});

test("ownership pruning does not promote provenance, and malicious identities remain plain metadata", () => {
  const f = fixture();
  try {
    const owners = [{ session_id: "a", tags: ["__proto__", "Research"] }];
    f.store.recordSuccessfulSave(owners[0].tags, owners);
    assert.equal(f.store.labelsFor(owners).get("__proto__"), "__proto__");
    const sequence = f.store.read().sequence;
    owners[0].tags = ["Research"];
    assert.equal(f.store.labelsFor(owners).size, 1);
    assert(!Object.hasOwn(f.store.read().labels, "__proto__"));
    assert.equal(f.store.read().sequence, sequence);
  } finally {
    f.close();
  }
});

test("projection publication failure restores canonical collection and durable label", () => {
  const f = fixture();
  try {
    let owner = {
      id: "a",
      agentId: "aa",
      sessionName: "A",
      tags: ["Research"],
    };
    f.store.recordSuccessfulSave(owner.tags, [owner]);
    const readRows = () =>
      buildSessionSwitcherRows({
        liveSessions: [owner],
        metadataOnly: true,
        tagLabels: f.store.labelsFor([owner]),
      });
    const collection = new SessionCollectionService({ readRows });
    collection.reconcile();
    const previous = owner.tags;
    assert.throws(
      () =>
        commitSessionTagSave({
          tags: ["Ｒｅsearch"],
          store: f.store,
          owners: () => [owner],
          writeTags: (t) => (owner.tags = t),
          rollbackTags: () => (owner.tags = previous),
          publish: () => {
            collection.reconcile();
            throw Error("publication failure");
          },
          rollbackPublication: () => collection.reconcile(),
        }),
      /publication failure/
    );
    assert.equal(collection.snapshot().rows[0].primary_tag_label, "Research");
    assert.deepEqual(collection.snapshot().rows[0].tags, ["Research"]);
  } finally {
    f.close();
  }
});

test("CLI resume explicit-empty mapping does not replace omitted source semantics", async () => {
  for (const action of ["resume"])
    for (const argv of [[], ["--clear-tags"], ["--tags", "B,A"]]) {
      const m = mock();
      await dispatchProductCommand({
        module: "sessions",
        action,
        rest: [],
        options: {
          host: "https://synthetic.invalid",
          token: "synthetic",
          sessionId: "s",
          ...parseCliArgv(argv).options,
        },
        env: {},
        fetchFn: m.fetchFn,
      });
      const body = m.calls.find((call) => call.body)?.body;
      if (!argv.length) assert(!Object.hasOwn(body, "tags"));
      else
        assert.deepEqual(
          body.tags,
          argv[0] === "--clear-tags" ? [] : ["B", "A"]
        );
      assert(m.calls.at(-1).url.endsWith("/session/resume"));
    }
});
test("legacy current-live SessionId fallback remains stable across a reconstructed Host roster", () => {
  const f = fixture();
  try {
    const owners = [
      { sessionId: "b", tags: ["Ｒｅsearch"] },
      { sessionId: "a", tags: ["Research"] },
    ];
    assert.equal(f.store.labelsFor(owners).get("Research"), "Research");
    assert.equal(
      new SessionTagLabelsStore(f.root)
        .labelsFor(owners.reverse())
        .get("Research"),
      "Research"
    );
  } finally {
    f.close();
  }
});

test("actual Host tag helper restores same-resume lifecycle on label/admission failure and omitted restore never promotes", async () => {
  const f = fixture();
  try {
    process.env.OYSTERUN_CONFIG_DIR = f.root;
    const history = await import(
      `./session-history.mjs?host-helper=${Date.now()}`
    );
    history.saveSessionRecord({
      session_id: "a",
      session_name: "A",
      agent_id: "aa",
      agent_folder: f.root,
      tags: ["Research"],
    });
    const session = {
      id: "a",
      agentId: "aa",
      sessionName: "A",
      tags: ["Research"],
      tagsPersistenceDeferred: false,
      historyCommitted: true,
      chatShellReady: true,
      alive: true,
    };
    const outcomes = new Map([
      ["a", { session_id: "a", state: "failed", reason: "synthetic" }],
    ]);
    const manager = {
      list: () => [{ sessionId: "a", tags: session.tags }],
      getDesiredOpenRestoreOutcome: (id) => outcomes.get(id),
      desiredOpenRestoreOutcomes: outcomes,
      markDesiredOpenRestoreReady: (id) =>
        outcomes.set(id, { session_id: id, state: "ready", reason: null }),
      // P517: the live tag write goes through the Session manager.
      upsertLiveSessionHistoryRecord: (live, updates) =>
        history.updateSessionRecord(live.id, updates),
    };
    let stage = "";
    let recent = 0;
    class FaultStore extends SessionTagLabelsStore {
      recordSuccessfulSave(...args) {
        if (stage === "labels") throw Error("injected required label");
        return super.recordSuccessfulSave(...args);
      }
    }
    f.store.recordSuccessfulSave(session.tags, [
      { session_id: "a", tags: session.tags },
    ]);
    const labelsBefore = readFileSync(f.store.path, "utf8");
    const tagsBefore = readFileSync(history.getSessionHistoryPath(), "utf8");
    const source = readFileSync(
      new URL("./server.mjs", import.meta.url),
      "utf8"
    );
    const helper = source.slice(
      source.indexOf("function sessionTagLabelOwners()"),
      source.indexOf("function recordSuccessfulSessionTagsUse(")
    );
    const admitted = new Set();
    const context = vm.createContext({
      sessionManager: manager,
      getSessionHistory: history.getSessionHistory,
      getConfigDir: () => f.root,
      SessionTagLabelsStore: FaultStore,
      captureSessionTagsHistoryRollback:
        history.captureSessionTagsHistoryRollback,
      updateSessionRecord: history.updateSessionRecord,
      commitSessionTagSave,
      canonicalSessionTags,
      sessionCollectionAdmittedSessionIds: admitted,
      getRouteCMatrixRoomBinding: () => ({
        host_session_id: "a",
        host_agent_id: "aa",
        matrix_room_id: "!synthetic",
      }),
      admitSessionCollectionLiveSession: ({ session, admittedSessionIds }) => {
        if (stage === "admission") throw Error("injected admission");
        admittedSessionIds.add(session.id);
      },
      commitSessionCollectionChange: () => {
        if (stage === "publication") throw Error("injected publication");
      },
      recordSuccessfulSessionTagsUse: () => recent++,
    });
    vm.runInContext(helper, context);
    for (stage of ["labels", "admission"]) {
      assert.throws(
        () =>
          context.saveSuccessfulSessionTags(session, ["Ｒｅsearch"], {
            admission: true,
            restoreReady: true,
          }),
        /injected/
      );
      assert.equal(outcomes.get("a").state, "failed");
      assert(!admitted.has("a"));
      assert.deepEqual(session.tags, ["Research"]);
      assert.equal(recent, 0);
      assert.equal(readFileSync(f.store.path, "utf8"), labelsBefore);
      assert.equal(
        readFileSync(history.getSessionHistoryPath(), "utf8"),
        tagsBefore
      );
    }
    stage = "";
    context.commitSuccessfulSessionTags(session, {
      promote: false,
      restoreReady: true,
      changeKinds: ["resume"],
    });
    assert.equal(outcomes.get("a").state, "ready");
    assert(admitted.has("a"));
    assert.equal(recent, 0);
    assert.equal(readFileSync(f.store.path, "utf8"), labelsBefore);
  } finally {
    delete process.env.OYSTERUN_CONFIG_DIR;
    f.close();
  }
});
