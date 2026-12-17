// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  buildNormalizedSessionChatPath,
  classifySessionChatNavigation,
  classifySessionChatNavigationFromUrls,
  normalizeSessionChatNavigationIntent,
  parseSessionChatNavigationIntent,
  SESSION_CHAT_NAVIGATION_OUTCOMES,
} from "../dev/client/connectivity/session-navigation-intent.mjs";

const outcome = SESSION_CHAT_NAVIGATION_OUTCOMES;
const classifyUrls = (targetUrl, overrides = {}) =>
  classifySessionChatNavigationFromUrls({
    committedSessionId: "session / one",
    currentUrl:
      "/app/sessions/session%20%2F%20one/chat?focus_event_id=%24event-1&utm=x",
    targetUrl,
    source: "test",
    historyPolicy: "push",
    ...overrides,
  });

test("P241 normalizes paths and allowlisted semantic query intent", () => {
  const intent = parseSessionChatNavigationIntent(
    "/app/sessions/session%20%2F%20one/chat/?debug=1&focus_event_id=%24event-1&utm=x"
  );
  assert.equal(intent.valid, true);
  assert.equal(intent.sessionId, "session / one");
  assert.equal(intent.page, "chat");
  assert.deepEqual(intent.semantic, { focus_event_id: "$event-1" });
  assert.deepEqual(intent.explicitSemanticKeys, ["focus_event_id"]);
  assert.equal(
    buildNormalizedSessionChatPath(" session / one ", {
      focusEventId: " $event-2 ",
    }),
    "/app/sessions/session%20%2F%20one/chat?focus_event_id=%24event-2"
  );
});

test("P241 preserves omitted current context and classifies explicit focus", () => {
  assert.equal(
    classifyUrls("/app/sessions/session%20%2F%20one/chat"),
    outcome.NOOP_EQUIVALENT
  );
  assert.equal(
    classifyUrls(
      "/app/sessions/session%20%2F%20one/chat?focus_event_id=%24event-1"
    ),
    outcome.NOOP_EQUIVALENT
  );
  assert.equal(
    classifyUrls(
      "/app/sessions/session%20%2F%20one/chat?focus_event_id=%24event-2"
    ),
    outcome.SAME_SESSION_CONTEXT_NAVIGATION
  );
  assert.equal(
    classifyUrls(
      "/app/sessions/session%20%2F%20one/chat?focus_event_id=&debug=1"
    ),
    outcome.NOOP_EQUIVALENT
  );
  assert.equal(
    classifyUrls("/app/sessions/session%20%2F%20one/chat?utm=x&debug=1"),
    outcome.NOOP_EQUIVALENT
  );
});

test("P241 distinguishes subroute, cross-Session, handoff and invalid targets", () => {
  assert.equal(
    classifyUrls("/app/sessions/session%20%2F%20one/profile"),
    outcome.SAME_SESSION_CONTEXT_NAVIGATION
  );
  assert.equal(
    classifyUrls("/app/sessions/two/chat"),
    outcome.CROSS_SESSION_TRANSITION
  );
  assert.equal(
    classifyUrls("/app/sessions/%E0%A4%A/chat"),
    outcome.INVALID_OR_STALE
  );
  assert.equal(
    classifyUrls("/app/sessions/session/chat/extra"),
    outcome.INVALID_OR_STALE
  );
  assert.equal(
    classifySessionChatNavigation({
      committed: normalizeSessionChatNavigationIntent({
        sessionId: "same-label-one",
        page: "chat",
      }),
      target: normalizeSessionChatNavigationIntent({
        sessionId: "same-label-two",
        page: "chat",
      }),
    }),
    outcome.CROSS_SESSION_TRANSITION,
    "display-name collisions cannot collapse exact Host Session identity"
  );
  assert.equal(
    classifySessionChatNavigation({
      committed: normalizeSessionChatNavigationIntent({
        sessionId: "A",
        page: "chat",
      }),
      target: normalizeSessionChatNavigationIntent({ documentHandoff: true }),
    }),
    outcome.DOCUMENT_HANDOFF
  );
});

test("P241 classifier is pure and Dashboard generation consumes the canonical source", () => {
  const input = Object.freeze({
    committedSessionId: "A",
    currentUrl: "/app/sessions/A/chat",
    targetUrl: "/app/sessions/B/chat",
  });
  assert.equal(
    classifySessionChatNavigationFromUrls(input),
    outcome.CROSS_SESSION_TRANSITION
  );
  assert.deepEqual(input, {
    committedSessionId: "A",
    currentUrl: "/app/sessions/A/chat",
    targetUrl: "/app/sessions/B/chat",
  });
  const root = resolve(import.meta.dirname, "..");
  // P421: the Sessions page is gone; a sidebar row on a function page opens
  // the canonical Chat path.
  const sessions = readFileSync(
    resolve(root, "dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx"),
    "utf8"
  );
  const hostClient = readFileSync(
    resolve(root, "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"),
    "utf8"
  );
  assert.match(sessions, /const targetPath = `\/app\/sessions\/\$\{encodeURIComponent\(row\.session_id\.trim\(\)\)\}\/chat`;/);
  assert.match(sessions, /if \(!isOysterunCleanSessionAppPath\(window\.location\.pathname\)\) \{[\s\S]*?navigate\(targetPath\);/);
  assert.match(hostClient, /buildNormalizedSessionChatPath/);
  assert.match(hostClient, /isOysterunHostSessionChatFocusNavigationNoop/);
  assert.match(
    hostClient,
    /if \(isOysterunHostSessionChatFocusNavigationNoop\(normalizedEventId\)\) return true;/
  );
});
