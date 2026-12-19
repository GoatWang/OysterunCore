#!/usr/bin/env node
import "../../../../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  classifyProviderOnboarding,
  mergeProviderAuthStatus,
} from "../src/oysterun/surfaces/sessions/providerOnboarding";

// 1. P0-A: Installed CLI from GET /providers (no `authenticated` field) + GET /provider-auth/status
// returning state="required" MUST classify as signed_out (NOT ready).
const claudeFromProviders = {
  id: "claude",
  label: "Claude",
  available: true,
  installation: { state: "installed" },
};
const claudeSignedOut = mergeProviderAuthStatus(claudeFromProviders, {
  provider: "claude",
  provider_auth: { state: "required", supported: true },
});
assert.equal(claudeSignedOut.authenticated, false);
assert.equal(claudeSignedOut.auth_state, "required");

const signedOutClassification = classifyProviderOnboarding([
  claudeSignedOut,
  { id: "codex", label: "Codex", available: false, installation: { state: "not_installed" } },
]);
assert.equal(signedOutClassification.onboardingState, "signed_out");
assert.equal(signedOutClassification.readyProviders.length, 0);
assert.equal(signedOutClassification.signedOutProviders.length, 1);
assert.equal(signedOutClassification.signedOutProviders[0].id, "claude");

// 2. P0-A: unauthenticated / authenticated=false also classifies as signed_out.
const opencodeUnauth = mergeProviderAuthStatus(
  { id: "opencode", label: "OpenCode", installation: { state: "installed" } },
  { provider: "opencode", provider_auth: { state: "unauthenticated" } }
);
assert.equal(classifyProviderOnboarding([opencodeUnauth]).onboardingState, "signed_out");

// 3. P0-A: Re-check after login returns state="authenticated" or state="ready" -> ready.
const claudeAuthed = mergeProviderAuthStatus(claudeFromProviders, {
  provider: "claude",
  provider_auth: { state: "authenticated", supported: true },
});
assert.equal(claudeAuthed.authenticated, true);
assert.equal(classifyProviderOnboarding([claudeAuthed]).onboardingState, "ready");

const claudeReady = mergeProviderAuthStatus(claudeFromProviders, {
  provider: "claude",
  provider_auth: { state: "ready", supported: true },
});
assert.equal(claudeReady.authenticated, true);
assert.equal(classifyProviderOnboarding([claudeReady]).onboardingState, "ready");

// 4. Zero installed providers -> missing; loading (null) -> loading.
assert.equal(
  classifyProviderOnboarding([
    { id: "claude", label: "Claude", available: false, installation: { state: "not_installed" } },
  ]).onboardingState,
  "missing"
);
assert.equal(classifyProviderOnboarding(null).onboardingState, "loading");

// 5. Mixed: one signed-out + one ready -> ready (only the ready provider listed in readyProviders).
const mixed = classifyProviderOnboarding([claudeSignedOut, claudeAuthed]);
assert.equal(mixed.onboardingState, "ready");
assert.equal(mixed.readyProviders.length, 1);
assert.equal(mixed.signedOutProviders.length, 1);

console.log("PASS test-p848-provider-auth-onboarding (P0-A signed-out vs ready provider classification)");
