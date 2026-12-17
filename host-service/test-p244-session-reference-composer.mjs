// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  autocompleteKeyDecision,
  filterLiveSessionCandidates,
  getCommittedSessionReferenceInsertion,
  getSessionReferenceInsertion,
  moveActiveCandidateId,
  parseComposerAutocompleteText,
  reconcileActiveCandidateId,
} from "../dev/client/session-data/composer-autocomplete-controller.mjs";
import {
  dispatchSessionReference,
  normalizeSessionReferenceDetail,
  SESSION_REFERENCE_CHANNEL,
  SESSION_REFERENCE_EVENT,
  subscribeSessionReferences,
} from "../dev/client/session-data/session-reference-dispatch.mjs";

const parseAt = (text, caret = text.length) =>
  parseComposerAutocompleteText({ text, caret });

test("P244 longest-prefix and active-position parser behavior", () => {
  for (const [text, caret, query] of [
    ["@@", 2, ""],
    ["@@alp", 5, "alp"],
    ["before @@alp", 12, "alp"],
    ["before@@alp after", 11, "alp"],
    ["(@@alp", 6, "alp"],
    ["/@@alp", 6, "alp"],
    ["@@/alp", 6, "/alp"],
    ["first line\n@@alp", 16, "alp"],
  ]) {
    const parsed = parseAt(text, caret);
    assert.equal(parsed.mode, "session", `${text} resolves to Session mode`);
    assert.equal(parsed.prefix, "@@", `${text} resolves longest prefix`);
    assert.equal(parsed.query, query, `${text} returns query`);
  }
  assert.equal(parseAt("@path").mode, "mention");
  assert.equal(parseAt("/command").mode, "command");
  assert.equal(parseAt("person@example.com").mode, "none");
  assert.equal(parseAt("https://host/path").mode, "none");
  assert.equal(
    parseAt("@@alpha, prose").mode,
    "none",
    "punctuation closes active reference"
  );
});

test("P244 replacement spans the complete active suffix", () => {
  const session = parseAt("prefix @@alphaTail suffix", 14);
  assert.equal(session.mode, "session");
  assert.equal(session.triggerStart, 7);
  assert.equal(session.replaceEnd, 18);
  assert.equal(
    "prefix @@alphaTail suffix".slice(0, session.triggerStart) +
      getSessionReferenceInsertion("Beta One") +
      "prefix @@alphaTail suffix".slice(session.replaceEnd),
    "prefix @@Beta One suffix"
  );
  const slash = parseAt("say /commandTail now", 12);
  assert.equal(slash.mode, "command");
  assert.equal(slash.replaceEnd, 16);
  const mention = parseAt("use @pathTail now", 9);
  assert.equal(mention.mode, "mention");
  assert.equal(mention.replaceEnd, 13);
});

const rows = [
  {
    kind: "running",
    running: true,
    session_id: "s1",
    session_name: "Alpha Team",
  },
  {
    kind: "history",
    running: false,
    session_id: "s2",
    session_name: "Alpha History",
  },
  { kind: "running", running: true, session_id: "s3", session_name: "BÉTA" },
  {
    kind: "running",
    running: false,
    session_id: "s4",
    session_name: "Stopped",
  },
  {
    kind: "running",
    running: true,
    session_id: "s5",
    session_name: "alpha team",
  },
];

test("P244 candidate source is Live-only and normalized without reordering", () => {
  assert.deepEqual(
    filterLiveSessionCandidates(rows, "").map((row) => row.session_id),
    ["s1", "s3", "s5"]
  );
  assert.deepEqual(
    filterLiveSessionCandidates(rows, "alpha").map((row) => row.session_id),
    ["s1", "s5"],
    "duplicate-looking names remain independently selectable in canonical order"
  );
  assert.deepEqual(
    filterLiveSessionCandidates(rows, "bé").map((row) => row.session_id),
    ["s3"]
  );
  assert.equal(getSessionReferenceInsertion("Alpha Team"), "@@Alpha Team");
  assert.equal(
    getCommittedSessionReferenceInsertion("Alpha Team"),
    "@@Alpha Team ",
    "a menu-confirmed inline reference ends the active token without leaving the current line"
  );
});

test("P244 active candidate identity survives reorder and falls back deterministically", () => {
  const candidates = filterLiveSessionCandidates(rows, "");
  assert.equal(
    reconcileActiveCandidateId({
      candidates,
      activeId: "s3",
      previousIndex: 0,
    }),
    "s3"
  );
  const reordered = [candidates[2], candidates[1], candidates[0]];
  assert.equal(
    reconcileActiveCandidateId({
      candidates: reordered,
      activeId: "s3",
      previousIndex: 0,
    }),
    "s3"
  );
  assert.equal(
    reconcileActiveCandidateId({
      candidates: [candidates[0]],
      activeId: "s3",
      previousIndex: 2,
    }),
    "s1"
  );
  assert.equal(
    moveActiveCandidateId({ candidates, activeId: "s1", delta: -1 }),
    "s5"
  );
  assert.equal(
    moveActiveCandidateId({ candidates, activeId: "s5", delta: 1 }),
    "s1"
  );
});

test("P244 keyboard ownership blocks premature send and leaves editing keys native", () => {
  for (const key of ["Enter", "Tab"]) {
    assert.equal(
      autocompleteKeyDecision({
        key,
        open: true,
        composing: false,
        candidateAvailable: false,
      }),
      "consume"
    );
    assert.equal(
      autocompleteKeyDecision({
        key,
        open: true,
        composing: false,
        candidateAvailable: true,
      }),
      "accept"
    );
  }
  assert.equal(
    autocompleteKeyDecision({
      key: "ArrowDown",
      open: true,
      composing: false,
      candidateAvailable: true,
    }),
    "next"
  );
  assert.equal(
    autocompleteKeyDecision({
      key: "ArrowUp",
      open: true,
      composing: false,
      candidateAvailable: true,
    }),
    "previous"
  );
  assert.equal(
    autocompleteKeyDecision({
      key: "Escape",
      open: true,
      composing: false,
      candidateAvailable: false,
    }),
    "close"
  );
  for (const key of ["ArrowLeft", "ArrowRight", "Home", "End", "Enter"]) {
    assert.equal(
      autocompleteKeyDecision({
        key,
        open: true,
        composing: true,
        candidateAvailable: true,
      }),
      "pass",
      `${key} is untouched during IME composition`
    );
  }
});

test("P244 P243 dispatch validation carries visible text identity only", () => {
  assert.deepEqual(
    normalizeSessionReferenceDetail({
      sessionId: " s1 ",
      sessionName: " Alpha ",
    }),
    {
      sessionId: "s1",
      sessionName: "Alpha",
    }
  );
  assert.equal(normalizeSessionReferenceDetail({ sessionId: "s1" }), null);
  assert.equal(SESSION_REFERENCE_EVENT, "oysterun:session-reference");
  assert.equal(SESSION_REFERENCE_CHANNEL, "oysterun-session-reference-v1");
});

test("P244 P243 dispatch uses one local delivery and broadcasts only across documents", () => {
  const OriginalCustomEvent = globalThis.CustomEvent;
  const OriginalBroadcastChannel = globalThis.BroadcastChannel;
  const channels = [];
  class TestCustomEvent extends Event {
    constructor(type, options = {}) {
      super(type, options);
      this.detail = options.detail;
    }
  }
  class TestBroadcastChannel extends EventTarget {
    constructor(name) {
      super();
      this.name = name;
      this.messages = [];
      channels.push(this);
    }
    postMessage(message) {
      this.messages.push(message);
    }
    close() {}
  }
  globalThis.CustomEvent = TestCustomEvent;
  globalThis.BroadcastChannel = TestBroadcastChannel;
  try {
    const localWindow = new EventTarget();
    const accepted = [];
    const unsubscribe = subscribeSessionReferences((detail) => {
      accepted.push(detail);
      return true;
    }, localWindow);
    assert.equal(
      dispatchSessionReference(
        { sessionId: "s1", sessionName: "Alpha" },
        localWindow
      ),
      true
    );
    assert.deepEqual(accepted, [{ sessionId: "s1", sessionName: "Alpha" }]);
    assert.equal(
      channels.reduce((count, channel) => count + channel.messages.length, 0),
      0,
      "a same-document listener prevents a duplicate channel delivery"
    );
    unsubscribe();

    const dashboardWindow = new EventTarget();
    dispatchSessionReference(
      { sessionId: "s2", sessionName: "Beta" },
      dashboardWindow
    );
    assert.deepEqual(channels.at(-1).messages, [
      {
        type: SESSION_REFERENCE_EVENT,
        detail: { sessionId: "s2", sessionName: "Beta" },
      },
    ]);
  } finally {
    globalThis.CustomEvent = OriginalCustomEvent;
    globalThis.BroadcastChannel = OriginalBroadcastChannel;
  }
});

test("P244 product integration remains plain-text and editor-focused", () => {
  const read = (path) =>
    readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const autocomplete = read(
    "dev/client/web-chat/src/app/features/room/SessionReferenceAutocomplete.tsx"
  );
  const roomInput = read(
    "dev/client/web-chat/src/app/features/room/RoomInput.tsx"
  );
  const switcher = read(
    "dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx"
  );
  const command = read(
    "dev/client/web-chat/src/app/features/room/CommandAutocomplete.tsx"
  );
  const path = read(
    "dev/client/web-chat/src/app/features/room/RouteCPathAutocomplete.tsx"
  );
  const sessions = read(
    "dev/client/web-chat/src/oysterun/surfaces/sessions/SessionsSurface.tsx"
  );
  assert.doesNotMatch(
    autocomplete,
    /createMentionElement|createLinkElement|m\.mentions|formatted_body/
  );
  const externalReferenceInsertion = roomInput.slice(
    roomInput.indexOf("return subscribeSessionReferences"),
    roomInput.indexOf(
      "const handleKeyDown",
      roomInput.indexOf("return subscribeSessionReferences")
    )
  );
  assert.doesNotMatch(
    externalReferenceInsertion,
    /createMentionElement|createLinkElement|m\.mentions|formatted_body/
  );
  assert.match(autocomplete, /getSessionReferenceController\(editor\)\.insert/);
  assert.match(autocomplete, /replacementRange, skillRoot/);
  assert.doesNotMatch(autocomplete, /OYSTERUN_COMPOSER_INSERTION_NEWLINE/);
  assert.match(read("dev/client/web-chat/src/app/features/room/sessionReferenceController.ts"), /Transforms\.insertText\(editor, text\);[\s\S]*Transforms\.collapse/);
  assert.match(autocomplete, /ReactEditor\.focus\(editor\)/);
  assert.doesNotMatch(autocomplete, /\.focus\(\{ preventScroll: true \}\)/);
  assert.doesNotMatch(command, /\.focus\(\{ preventScroll: true \}\)/);
  assert.doesNotMatch(path, /\.focus\(\{ preventScroll: true \}\)/);
  assert.match(command, /selectedRouteCKeyRef/);
  assert.match(path, /selectedPathIdRef/);
  assert.match(path, /`\$\{formatInsertedPath\(suggestion\.path\)\} `/);
  assert.match(command, /if \(evt\.isComposing\) return;/);
  assert.match(switcher, /dispatchSessionReference/);
  assert.match(externalReferenceInsertion, /getOysterunBootstrappedProductSkillRoot/);
  assert.match(switcher, />Reference</);
  assert.doesNotMatch(switcher, /inserted as a Session reference/);
  assert.doesNotMatch(sessions, /action: "reference"/);
  assert.doesNotMatch(sessions, /Reference \(@@\)/);
  const historyItems = sessions.slice(sessions.indexOf("menu.row.kind === 'running'"));
  assert.doesNotMatch(
    historyItems,
    /action:\s*["']reference["']|runAction\(["']reference["']\)|Reference \(@@\)/
  );
});
