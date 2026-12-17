// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { buildLegacySessionAliasTarget, getLegacySessionAliasNotice } from "../dev/client/session-data/legacy-session-aliases.mjs";

test("legacy Profile and Loop aliases execute the guarded shared-workspace mapping", () => {
  assert.equal(buildLegacySessionAliasTarget("/app/agent-profile", "?session_id=session%20a&origin=route-c"), "/app/sessions/session%20a/profile?session_id=session+a&origin=route-c");
  assert.equal(buildLegacySessionAliasTarget("/app/session-loop", "?session_id=session-a"), "/app/sessions/session-a/loop?session_id=session-a");
  assert.equal(buildLegacySessionAliasTarget("/app/agent-profile"), "/app/sessions?notice=missing_agent_profile_context");
  assert.equal(getLegacySessionAliasNotice("missing_session_loop_context"), "Requested Loop page is missing a session id. Opening Sessions.");
});
