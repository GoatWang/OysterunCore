// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { SessionCollectionService } from "./session-collection-service.mjs";
import {
  dispatchSessionReference,
  subscribeSessionReferences,
} from "../dev/client/session-data/session-reference-dispatch.mjs";
import { assertSessionCollectionSnapshot } from "../dev/client/session-data/session-data-controller.mjs";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const sharedMenu = read("dev/client/session-data/session-action-menu-contract.css");
const dashboardCss = read("dev/client/web/src/styles.css");
// P429: the row actions live in the shared sessionRowActions.tsx (P421: the
// Sessions page that also rendered them is gone).
const sessions = read("dev/client/web-chat/src/oysterun/sessionRowActions.tsx");
const sharedFrame = read("dev/client/web-chat/src/oysterun/surfaces/shared/SharedHostFrame.tsx");
const chatEntry = read("dev/client/web-chat/src/matrix-entry.tsx");
const chatCss = read("dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.css.ts");
const switcher = read("dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx");
const server = read("host-service/server.mjs");

test("P259 Sessions and Chat consume one compact menu token contract", () => {
  for (const token of [
    ["--oysterun-session-action-menu-width", "190px"],
    ["--oysterun-session-action-menu-padding", "6px"],
    ["--oysterun-session-action-menu-radius", "14px"],
    ["--oysterun-session-action-row-min-height", "36px"],
    ["--oysterun-session-action-label-size", "13px"],
    ["--oysterun-session-action-icon-size", "22px"],
    ["--oysterun-session-action-gap", "8px"],
    ["--oysterun-session-action-inline-padding", "10px"],
    ["--oysterun-session-action-trigger-visual-size", "36px"],
    ["--oysterun-session-action-trigger-target-size", "44px"],
  ]) {
    assert.match(sharedMenu, new RegExp(`${token[0]}: ${token[1]}`));
    assert.ok(
      dashboardCss.includes(`var(${token[0]})`) || chatCss.includes(`var(${token[0]})`),
      `${token[0]} must be consumed by a product surface`
    );
  }
  assert.match(sharedMenu, /@media \(max-width: 520px\)[^]*--oysterun-session-action-trigger-target-size: 48px/);
  assert.match(sharedFrame, /session-action-menu-contract\.css\?raw/);
  assert.match(chatEntry, /session-action-menu-contract\.css/);
  assert.match(dashboardCss, /\.session-action-menu-panel[^]*width: var\(--oysterun-session-action-menu-width\)/);
  assert.doesNotMatch(dashboardCss, /\.session-action-menu-panel \{[^}]*width: 176px/);
  assert.match(chatCss, /width: 'var\(--oysterun-session-action-menu-width\)'/);
  assert.match(chatCss, /focus-visible > span[^]*outline: '2px solid var\(--oysterun-session-action-focus\)'/);
  assert.match(dashboardCss, /focus-visible > span[^]*outline: 2px solid var\(--oysterun-session-action-focus\)/);
  assert.match(sessions, /className="session-row-menu-action-icon"/);
  assert.match(sessions, /label: 'Duplicate Setup'/);
  assert.match(sessions, /label: 'Restart'/);
  assert.match(sessions, /label: 'Stop'/);
});

test("P259 Reference is single-line, focus-retaining, silent on success, and loud on failure", () => {
  assert.match(switcher, /<span className=\{css\.ActionMenuLabel\}>Reference<\/span>/);
  assert.match(switcher, /Reference\. Insert an @@ Session reference/);
  assert.doesNotMatch(switcher, /inserted as a Session reference/);
  assert.match(switcher, /Could not insert the Session reference\./);
  assert.match(switcher, /rowActionMenu\.row\.session_id === currentSessionId/);
  assert.match(switcher, /Current Session cannot reference itself/);
  // P421 (Owner Q-A "B"): also disabled on a function page, where no composer is on screen.
  assert.match(switcher, /disabled=\{Boolean\(referenceUnavailableReason\)\}/);
  assert.match(switcher, /onFunctionPage\s*\?\s*'Open a chat to reference'/);
  assert.match(switcher, /src=\{Icons\.Link\}/);
  assert.match(switcher, /showActionNotice\('Could not insert the Session reference\.', true\)/);
  assert.match(switcher, /error=\{actionNotice\.error\}/);
  const notice = read("dev/client/web-chat/src/oysterun/OysterunNotice.tsx");
  assert.match(notice, /role=\{error \? 'alert' : 'status'\}/);
  assert.match(switcher, /closeRowActions\(false\)/);
  assert.match(chatCss, /export const ActionMenuReason[^]*position: 'absolute'/);
});

test("P259 reference dispatch reports real same-document insertion and real failure", () => {
  const OriginalCustomEvent = globalThis.CustomEvent;
  const OriginalBroadcastChannel = globalThis.BroadcastChannel;
  class TestCustomEvent extends Event {
    constructor(type, options = {}) {
      super(type, options);
      this.detail = options.detail;
    }
  }
  globalThis.CustomEvent = TestCustomEvent;
  globalThis.BroadcastChannel = undefined;
  try {
    const target = new EventTarget();
    assert.equal(
      dispatchSessionReference({ sessionId: "s1", sessionName: "Alpha" }, target),
      false
    );
    let inserted = "";
    const unsubscribe = subscribeSessionReferences(
      ({ sessionName }) => {
        inserted += `@@${sessionName}`;
        return true;
      },
      target
    );
    assert.equal(
      dispatchSessionReference({ sessionId: "s1", sessionName: "Alpha" }, target),
      true
    );
    assert.equal(inserted, "@@Alpha");
    unsubscribe();
    const reject = subscribeSessionReferences(() => false, target);
    assert.equal(
      dispatchSessionReference({ sessionId: "s1", sessionName: "Alpha" }, target),
      false
    );
    reject();
  } finally {
    globalThis.CustomEvent = OriginalCustomEvent;
    globalThis.BroadcastChannel = OriginalBroadcastChannel;
  }
});

test("P259 canonical collection moves terminal failures to History with exact reason", () => {
  let rows = [
    {
      kind: "running",
      session_id: "failed",
      agent_id: "agent",
      session_name: "Failed restore",
      tags: [],
      agent_folder: "/fixture/removed",
      runtime: "codex",
      model: "gpt-test",
      started_at: null,
      last_active_at: null,
      running: true,
      resume_supported: false,
      resume_unavailable_reason: null,
    },
  ];
  const collection = new SessionCollectionService({ readRows: () => rows });
  collection.reconcile({ changeKinds: ["restoring"] });
  assert.equal(collection.snapshot({ view: "running" }).rows.length, 1);
  rows = [
    {
      ...rows[0],
      kind: "history",
      running: false,
      restore_failed: true,
      restore_failed_reason: "agent_folder_missing",
      manual_start_supported: false,
      manual_start_setup_reason: "agent_folder_missing",
    },
  ];
  collection.reconcile({ changeKinds: ["restore_failed_history"] });
  assert.deepEqual(collection.snapshot({ view: "running" }).rows, []);
  const history = collection.snapshot({ view: "all" }).rows[0];
  assert.equal(history.kind, "history");
  assert.equal(history.restore_failed_reason, "agent_folder_missing");
  assert.equal(history.manual_start_supported, false);
});

test("P259 collection consumer remains compatible with pre-P259 live rows", () => {
  const snapshot = {
    contract: "oysterun.session_collection_snapshot.v1",
    collection_id: "legacy-live-generation",
    revision: 1,
    rows: [
      {
        kind: "running",
        session_id: "legacy-live",
        agent_id: "legacy-agent",
        session_name: "Legacy live",
        tags: [],
        agent_folder: "/fixture/legacy",
        runtime: "codex",
        model: "gpt-test",
        started_at: null,
        last_active_at: null,
        running: true,
        resume_supported: false,
        resume_unavailable_reason: null,
        collection_revision: 1,
        row_revision: 1,
      },
    ],
  };

  assert.equal(assertSessionCollectionSnapshot(snapshot), snapshot);
});

test("P259/P361 Host preserves failure evidence; the UI follows the Host's current Resume answer", () => {
  assert.match(server, /failedRestoreBySessionId/);
  assert.match(server, /!failedRestoreBySessionId\.has\(sessionId\)/);
  assert.match(server, /restore_failed_reason: restoreFailure\?\.reason \|\| null/);
  assert.match(server, /manual_start_supported:[^]*folderAvailable && disposition\.resume_supported/);
  assert.match(server, /\["restore", "restore_failed_history"\]/);
  assert.match(server, /markDesiredOpenRestoreReady\(session\.id\)/);
  // P361 follow-up (Owner 2026-10-23 A): no lock after a failed restore or
  // Resume; an impossible Resume names the Host's concrete reason.
  assert.doesNotMatch(sessions, /isDeterministicRestoreUnavailableReason/);
  assert.doesNotMatch(sessions, /failedResumeAvailabilityBySession/);
  assert.doesNotMatch(sessions, /action: "start_failed_restore"/);
  // P421: the sidebar shows the Host's reason in its Stopped row menu.
  assert.match(switcher, /resumeUnavailableReason\(row\)/);
  assert.doesNotMatch(sessions, /data-retry-desired-open-session-id/);
});

test("P259 React Sessions maps Resume failures to bounded owner-facing copy", () => {
  assert.match(sessions, /Saved AgentFolder no longer exists/);
  assert.doesNotMatch(sessions, /menu\.row\.resume_unavailable_reason \|\|/);
});
