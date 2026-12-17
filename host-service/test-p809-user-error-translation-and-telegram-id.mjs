import test from "node:test";
import assert from "node:assert/strict";

import {
  GENERIC_USER_ERROR_MESSAGE,
  translateHostErrorToUserMessage,
} from "./user-error-translation.mjs";
import { extractTelegramBotIdEnding } from "./telegram-bridge.mjs";
import { SessionCollectionService } from "./session-collection-service.mjs";

test("P809 Q3=A: translates known host-service snake_case codes and raw errors into plain English", () => {
  assert.equal(
    translateHostErrorToUserMessage({ status: 502, data: { error: "cloud_unreachable" } }),
    "Can't reach Oysterun Cloud right now. Try again in a moment."
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 400, data: { code: "agent_folder_missing", error: "Agent folder does not exist." } }),
    "That folder doesn't exist on this Host. Choose an existing folder."
  );
  assert.equal(
    translateHostErrorToUserMessage({ errcode: "M_UNKNOWN_TOKEN" }),
    "Your sign-in session expired. Sign in again."
  );
  assert.equal(
    translateHostErrorToUserMessage({ errcode: "M_TOO_LARGE" }),
    "This file is too large to send."
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 400, data: { error: "Invalid JSON body" } }),
    GENERIC_USER_ERROR_MESSAGE
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 400, data: { error: "default_browse_path must be a non-empty string" } }),
    "Enter a default folder path before saving."
  );
  assert.equal(
    translateHostErrorToUserMessage(new Error("Route C Host2 intake proof not found for Matrix event.")),
    "Couldn't cancel that message. It may have already finished."
  );
  assert.equal(
    translateHostErrorToUserMessage(new Error("Matrix search storage read failed")),
    "Couldn't search messages right now. Try again."
  );
  assert.equal(
    translateHostErrorToUserMessage(new Error("Failed to fetch")),
    "Couldn't reach the Host (Failed to fetch). Check your connection and try again."
  );
});

test("P809 #10: translates VoiceDraftStore internal assertions into plain English", () => {
  const expected = "We couldn't read this saved recording. Please record again.";
  for (const raw of [
    "Saved recording metadata is invalid.",
    "Released recording metadata must not retain audio.",
    "Recording bytes do not match their metadata.",
    "Saved recording identity or lifecycle conflicts with this update.",
    "Saved recording bytes failed verification.",
    "Recording storage transaction aborted.",
  ]) {
    assert.equal(translateHostErrorToUserMessage(new Error(raw)), expected, raw);
  }
});

test("P809 Q3=A: unknown internal/technical errors fall back to generic message and invoke diagnostic logger", () => {
  const logged = [];
  const logDiagnostic = (info) => logged.push(info);

  for (const raw of [
    "routec_unknown_internal_state",
    "HTTP 500 Internal Server Error",
    "session_id query param required",
    "foo_bar must be a boolean",
    "Route C internal matrix binding failure",
  ]) {
    assert.equal(
      translateHostErrorToUserMessage(new Error(raw), { logDiagnostic }),
      GENERIC_USER_ERROR_MESSAGE,
      raw
    );
  }
  assert.equal(logged.length, 5);

  // Already human-readable messages pass through unchanged.
  assert.equal(
    translateHostErrorToUserMessage(new Error("Choose a unique Session Name.")),
    "Choose a unique Session Name."
  );
});

test("P809 Q3=A: translates provider model/list and JSON-RPC catalog parse errors into plain English", () => {
  const logged = [];
  const logDiagnostic = (info) => logged.push(info);

  assert.equal(
    translateHostErrorToUserMessage(
      new Error("Codex model/list response did not include a models array"),
      { logDiagnostic }
    ),
    "Couldn't load the Codex model list. Try again."
  );
  assert.equal(
    translateHostErrorToUserMessage(
      new Error("Codex model/list returned an invalid model entry"),
      { logDiagnostic }
    ),
    "Couldn't load the Codex model list. Try again."
  );
  assert.equal(
    translateHostErrorToUserMessage(
      new Error("Codex model/list exceeded 50 pages"),
      { logDiagnostic }
    ),
    "Couldn't load the Codex model list. Try again."
  );
  assert.equal(
    translateHostErrorToUserMessage(
      new Error("Claude JSON-RPC catalog parse failed"),
      { logDiagnostic }
    ),
    "Couldn't load the Claude model list. Try again."
  );
  assert.equal(
    translateHostErrorToUserMessage(new Error("model/list failed"), { logDiagnostic }),
    "Couldn't load the model list. Try again."
  );
  assert.equal(logged.length, 5);
});

test("P809 Owner spec #7: extractTelegramBotIdEnding strictly takes trailing digits BEFORE colon and never leaks secret", () => {
  assert.equal(extractTelegramBotIdEnding("123456789:AAH_super_secret_token_9999"), "6789");
  assert.equal(extractTelegramBotIdEnding("9876543210:XYZ:0000"), "3210");
  assert.equal(extractTelegramBotIdEnding("42:SECRET1234"), "42");
  assert.equal(extractTelegramBotIdEnding("7:99999999"), "7");

  // Malformed or secret-only values must return null (never leak anything after colon or non-numeric strings).
  assert.equal(extractTelegramBotIdEnding("SECRET1234"), null);
  assert.equal(extractTelegramBotIdEnding("bot1234:SECRET5678"), null);
  assert.equal(extractTelegramBotIdEnding(":12345678"), null);
  assert.equal(extractTelegramBotIdEnding(""), null);
  assert.equal(extractTelegramBotIdEnding(null), null);
  assert.equal(extractTelegramBotIdEnding(undefined), null);
});

test("P809 Owner spec #7: canonicalTelegramListenerAlert preserves numeric bot_id_ending and rejects non-numeric values", () => {
  const baseRow = {
    kind: "running",
    session_id: "s1",
    agent_id: "a1",
    session_name: "Alpha",
    running: true,
    tags: [],
  };
  const baseAlert = {
    outage_id: "outage-1",
    reason_class: "external_poll_conflict",
    retryable: false,
    outage_started_at: "2026-12-14T10:00:00.000Z",
  };

  const withValidService = new SessionCollectionService({
    readRows: () => [{ ...baseRow, telegram_listener_alert: { ...baseAlert, bot_id_ending: "6789" } }],
  });
  withValidService.reconcile();
  const withValid = withValidService.snapshot({ view: "all" });
  assert.equal(withValid.rows[0].telegram_listener_alert.bot_id_ending, "6789");

  const withSecretService = new SessionCollectionService({
    readRows: () => [
      {
        ...baseRow,
        telegram_listener_alert: {
          ...baseAlert,
          bot_id_ending: "6789:AAH_SECRET",
        },
      },
    ],
  });
  withSecretService.reconcile();
  const withSecretInjection = withSecretService.snapshot({ view: "all" });
  assert.equal("bot_id_ending" in withSecretInjection.rows[0].telegram_listener_alert, false);
});
