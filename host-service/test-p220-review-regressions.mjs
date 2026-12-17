// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  statSync,
  chmodSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { serializeModelSwitch } from "./session-model-switch.mjs";
import {
  SessionTagLabelsStore,
  canonicalSessionTags,
} from "./session-tags.mjs";
import * as tagModule from "./session-tags.mjs";
const projectSessionTags = tagModule.projectSessionTags;
import { SessionListProjectionService } from "./session-list-projection-service.mjs";
import { SessionCollectionService, sessionProviderActivity } from "./session-collection-service.mjs";
const source = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
const root = mkdtempSync(join(tmpdir(), "p220-review-"));
process.env.OYSTERUN_CONFIG_DIR = root;
const history = await import(`./session-history.mjs?packet03=${Date.now()}`);
const path = history.getSessionHistoryPath();
const live = {
  id: "healthy",
  agentId: "agent",
  sessionName: "Healthy",
  tags: ["Research"],
};
function consumer(records) {
  const store = new SessionTagLabelsStore(root);
  const service = new SessionListProjectionService({
    readTagLabels: () => store.labelsFor(records.concat(live)),
  });
  const ctx = vm.createContext({
    sessionManager: {
      list: () => [live],
      getSession: () => live,
      getDesiredOpenRestoreStatus: () => ({ sessions: [] }),
      getRouteCProviderLifecycle: () => ({ active: false }),
      getClaudeBackgroundWork: () => null,
    },
    sessionProviderActivity,
    sessionCollectionAdmittedSessionIds: new Set([live.id]),
    isSessionCollectionLiveSessionAdmitted: () => true,
    getRouteCMatrixRoomBinding: () => ({}),
    sessionListProjectionService: service,
    serializePendingControlRequests: () => [],
    getSessionHistory: () => records,
    existsSync: () => true,
    resolveHistoryAgentFolderRealPath: (agentFolder) => agentFolder || null,
    buildHistoryResumeDisposition: () => ({ resume_supported: false }),
    telegramBridgeManager: {
      listenerAlert: () => null,
      folderOwnerSessionId: () => null,
    },
    canonicalSessionTags,
    projectSessionTags,
    // P516: running rows carry the live model switch state.
    serializeModelSwitch,
  });
  vm.runInContext(
    source.slice(
      source.indexOf("function buildCanonicalSessionCollectionRows()"),
      source.indexOf("const sessionCollectionService =")
    ),
    ctx
  );
  const collection = new SessionCollectionService({
    readRows: () => ctx.buildCanonicalSessionCollectionRows(),
  });
  collection.reconcile();
  return collection;
}
test("actual history reader and collection: skipped corrupt history never blocks healthy live; visible corrupt owner retains diagnostic", () => {
  const bad = {
    session_id: "bad-history",
    session_name: "Corrupt",
    tags: ["bad,tag"],
  };
  writeFileSync(path, JSON.stringify([bad]), { mode: 0o600 });
  const records = history.getSessionHistory();
  assert.equal(
    records[0].session_tags_error.code,
    "session_tag_comma_forbidden"
  );
  assert.equal(consumer(records).snapshot().rows.length, 1); // preexisting sanitization means no original roster throw here
  const visible = { ...records[0], agent_id: "agent", agent_folder: root };
  const rows = consumer([visible]).snapshot().rows;
  const row = rows.find((r) => r.session_id === "bad-history");
  const rawRow = consumer([{ ...bad, agent_id: "agent", agent_folder: root }])
    .snapshot()
    .rows.find((row) => row.session_id === bad.session_id);
  assert.equal(rawRow.session_tags_error.code, "session_tag_comma_forbidden");
  assert(row);
  assert.equal(row.session_tags_error?.code, "session_tag_comma_forbidden");
  assert.equal(readFileSync(path, "utf8"), JSON.stringify([bad]));
});
test("raw malformed owner isolated; valid retained secondary ownership survives unrelated saves", () => {
  const store = new SessionTagLabelsStore(root);
  const owners = [
    live,
    // P401 v3: case matters; "Ｒｅｓｅａｒｃｈ" (full-width) is the same tag as "Research".
    { session_id: "retained", tags: ["Other", "Ｒｅｓｅａｒｃｈ"] },
    { session_id: "bad", tags: ["bad,tag"] },
  ];
  store.recordSuccessfulSave(["Ｒｅｓｅａｒｃｈ"], owners);
  const labels = store.labelsFor(owners);
  assert.equal(labels.get("Research"), "Ｒｅｓｅａｒｃｈ");
  assert.equal(
    labels.ownerErrors.get("bad").code,
    "session_tag_comma_forbidden"
  );
});
test("malformed label store preserves roster with explicit diagnostic, stays untouched and rejects required save", () => {
  const store = new SessionTagLabelsStore(root);
  writeFileSync(store.path, "{broken");
  const rows = consumer([]).snapshot().rows;
  assert.equal(
    rows[0].session_tag_labels_error?.code,
    "session_tag_labels_unavailable"
  );
  assert.equal(rows[0].primary_tag_label, "Research");
  assert.throws(() => store.recordSuccessfulSave(["Research"], [live]));
  assert.equal(readFileSync(store.path, "utf8"), "{broken");
  rmSync(store.path);
});
test("malformed provenance and pruning failure are explicit read diagnostics without roster failure", () => {
  const store = new SessionTagLabelsStore(root);
  const invalid = JSON.stringify({ contract: "oysterun.session_tag_labels.v1", sequence: 1, labels: { Research: { label: "bad,tag", sequence: 1 } } });
  writeFileSync(store.path, invalid);
  assert.equal(store.labelsFor([live]).storeError.code, "session_tag_labels_unavailable");
  assert.equal(readFileSync(store.path, "utf8"), invalid);
  rmSync(store.path);
  store.recordSuccessfulSave(["Other"], [{ session_id: "gone", tags: ["Other"] }]);
  const before = readFileSync(store.path, "utf8");
  const fault = new SessionTagLabelsStore(root, { replace: () => { throw Error("prune replace fault"); } });
  const labels = fault.labelsFor([live]);
  assert.equal(labels.get("Research"), "Research");
  assert.equal(labels.storeError.code, "session_tag_labels_unavailable");
  assert.equal(readFileSync(store.path, "utf8"), before);
  assert(!readdirSync(root).some(name => name.endsWith(".tmp")));
  rmSync(store.path);
});
test("history rollback preserves exact bytes and restrictive permissions; write/rename faults leave no partial artifact", () => {
  for (const mode of [0o600, 0o400]) {
    const before = '[ {"legacy": true} ]\n';
    writeFileSync(path, before);
    chmodSync(path, mode);
    const rollback = history.captureSessionTagsHistoryRollback();
    rmSync(path);
    writeFileSync(path, "changed");
    rollback();
    assert.equal(readFileSync(path, "utf8"), before);
    assert.equal(statSync(path).mode & 0o777, mode);
  }
  for (const failure of ["write", "rename"]) {
    const rollback = history.captureSessionTagsHistoryRollback({
      write: (p, b, o) => {
        writeFileSync(p, b, o);
        if (failure === "write") throw Error("write fault");
      },
      replace: () => {
        throw Error("rename fault");
      },
    });
    const before = readFileSync(path, "utf8");
    assert.throws(rollback, /fault/);
    assert.equal(readFileSync(path, "utf8"), before);
    assert(!readdirSync(root).some((n) => (n.endsWith(".rollback") || n.includes(".tmp-"))));
  }
});
test("label rollback preserves restrictive mode and cleans failed replacement", () => {
  const store = new SessionTagLabelsStore(root);
  store.recordSuccessfulSave(["Research"], [live]);
  chmodSync(store.path, 0o400);
  const before = readFileSync(store.path, "utf8");
  const rollback = store.captureRollback();
  rmSync(store.path);
  writeFileSync(store.path, "changed");
  rollback();
  assert.equal(readFileSync(store.path, "utf8"), before);
  assert.equal(statSync(store.path).mode & 0o777, 0o400);
  for (const failure of ["write", "rename"]) {
    const failed = store.captureRollback({
      write: (p, b, o) => {
        writeFileSync(p, b, o);
        if (failure === "write") throw Error("label write fault");
      },
      replace: () => {
        throw Error("label rename fault");
      },
    });
    assert.throws(failed, /fault/);
    assert.equal(readFileSync(store.path, "utf8"), before);
    assert(!readdirSync(root).some((n) => (n.endsWith(".rollback") || n.includes(".tmp-"))));
  }
});
test("both actual response tails refresh optional recent warning after durable commit", () => {
  for (const marker of [
    "commitSuccessfulSessionTags(session);",
    "commitSuccessfulSessionTags(session, {\n        promote:",
  ]) {
    const start = source.indexOf(marker);
    assert(start >= 0);
    const end =
      source.indexOf("return respond(res, 200, response);", start) +
      "return respond(res, 200, response);".length;
    const session = { bookkeepingWarnings: ["existing"] };
    const response = { bookkeeping_warning: "existing" };
    const ctx = {
      session,
      response,
      res: {},
      body: { tags: [] },
      Object,
      commitSuccessfulSessionTags: (s) =>
        ctx.recordSuccessfulSessionTagsUse(s, s.tags || []),
      refreshSessionBookkeepingWarning: undefined,
      respond: (_r, status, data) => ({ status, data }),
    };
    ctx.RecentSessionTagsStore = class {
      recordSuccessfulUse() {
        throw Error("injected recent write");
      }
    };
    ctx.getConfigDir = () => root;
    vm.runInNewContext(
      source.slice(
        source.indexOf("function recordSuccessfulSessionTagsUse("),
        source.indexOf("function clearTelegramMockRuntimeForSession(")
      ),
      ctx
    );
    const helperStart = source.indexOf(
      "function refreshSessionBookkeepingWarning("
    );
    if (helperStart >= 0)
      vm.runInNewContext(
        source.slice(
          helperStart,
          source.indexOf("\nfunction ", helperStart + 10)
        ),
        ctx
      );
    const result = vm.runInNewContext(
      "(function(){" + source.slice(start, end) + "})()",
      ctx
    );
    assert.equal(result.status, 200);
    assert.equal(
      result.data.bookkeeping_warning,
      "existing; recent_session_tags_unavailable: injected recent write"
    );
  }
});
import { after } from "node:test";
after(() => {
  delete process.env.OYSTERUN_CONFIG_DIR;
  rmSync(root, { recursive: true, force: true });
});
