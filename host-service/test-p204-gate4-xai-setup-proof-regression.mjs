// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildSessionSetupProviderModelPermissionFields,
  buildSessionSetupProviderModelPermissionProof,
  getSessionSetupOysterunPermissionPolicyKind,
  sessionSetupProviderModelPermissionMismatchResponse,
} from "./scheduler-setup-snapshot-contract.mjs";

function resolvedXai(approvalPolicy) {
  return {
    runtime: {
      provider: "xai",
      model: "grok-4.6",
      approvalPolicy,
      permissionMode: null,
      sandboxMode: null,
    },
  };
}

test("xai setup proof reports the selected normalized approval policy", () => {
  const body = {
    provider: "xai",
    model: "grok-4.6",
    approval_policy: "always-approve",
  };
  const resolved = resolvedXai("always-approve");
  const fields = buildSessionSetupProviderModelPermissionFields({
    body,
    requestedProvider: "xai",
    resolved,
  });

  assert.equal(fields.permissionPolicyKind, "approval_policy");
  assert.equal(fields.requestPermissionPolicy, "always-approve");
  assert.equal(fields.responsePermissionPolicy, "always-approve");
  assert.equal(fields.request_response_provider_model_permission_match, true);

  const proof = buildSessionSetupProviderModelPermissionProof({
    body,
    requestedProvider: "xai",
    resolved,
    session: {
      id: "fixture-session",
      provider: "xai",
      model: "grok-4.6",
    },
  });
  assert.equal(proof.oysterun_permission_policy_kind, "approval_policy");
  assert.equal(proof.oysterun_permission_policy, "always-approve");
  assert.equal(proof.request_oysterun_permission_policy, "always-approve");
  assert.equal(proof.response_oysterun_permission_policy, "always-approve");
  assert.equal(proof.request_response_provider_model_permission_match, true);
});

test("xai setup proof rejects an exact selected/resolved policy mismatch", () => {
  const fields = buildSessionSetupProviderModelPermissionFields({
    body: {
      provider: "xai",
      model: "grok-4.6",
      approval_policy: "default",
    },
    requestedProvider: "xai",
    resolved: resolvedXai("always-approve"),
  });

  assert.equal(fields.permissionPolicyKind, "approval_policy");
  assert.equal(fields.requestPermissionPolicy, "default");
  assert.equal(fields.responsePermissionPolicy, "always-approve");
  assert.equal(fields.request_response_provider_model_permission_match, false);
  assert.deepEqual(sessionSetupProviderModelPermissionMismatchResponse(fields), {
    error: "Session setup provider/model/Oysterun permission proof mismatch",
    code: "session_setup_provider_model_permission_mismatch",
    contract: "oysterun_session_setup_provider_model_permission_v1",
    request_provider: "xai",
    response_provider: "xai",
    request_model: "grok-4.6",
    request_model_canonical: "grok-4.6",
    response_model: "grok-4.6",
    request_oysterun_permission_policy_kind: "approval_policy",
    request_oysterun_permission_policy: "default",
    response_oysterun_permission_policy: "always-approve",
    request_response_provider_model_permission_match: false,
  });
});

test("Claude and Codex setup-proof policy classifications are unchanged", () => {
  assert.equal(
    getSessionSetupOysterunPermissionPolicyKind("claude"),
    "permission_mode"
  );
  assert.equal(
    getSessionSetupOysterunPermissionPolicyKind("codex"),
    "approval_policy"
  );
  assert.equal(
    getSessionSetupOysterunPermissionPolicyKind("xai"),
    "approval_policy"
  );
  assert.equal(getSessionSetupOysterunPermissionPolicyKind("unknown"), "none");
});
