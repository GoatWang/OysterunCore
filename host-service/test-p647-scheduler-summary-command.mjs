// P647 F1 (Verifier 2026-11-23): a Scheduler run of Grok `/context` with no output showed in the Scheduler run list as
// "[redacted] finished. Grok returned no output for this command." because the whole prompt is a redaction token and
// the prompt was exactly "/context". A prompt that is only a slash command name is not redacted; any other prompt
// text (with arguments, or a local path) still is.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { collectHostScheduleRedactionTokens, redactHostScheduleTextForApi } from "./scheduler-service.mjs";

const schedule = { host_session_id: "host-session-p647" };
const targetBinding = { saved_session_id: "saved-session-p647", agent_id: "agent-p647" };
const summaryFor = (prompt, summary) =>
  redactHostScheduleTextForApi(summary, collectHostScheduleRedactionTokens(schedule, targetBinding, prompt));

test("a slash command name in the run summary is shown", () => {
  assert.equal(
    summaryFor("/context", "/context finished. Grok returned no output for this command."),
    "/context finished. Grok returned no output for this command."
  );
  assert.equal(summaryFor(" /status ", "/status finished."), "/status finished.");
});

test("a local path or any other prompt text stays redacted", () => {
  assert.equal(
    summaryFor("/Users/x/secret.txt", "Read /Users/x/secret.txt: 3 lines."),
    "Read [redacted]: 3 lines."
  );
  assert.equal(summaryFor("/context /Users/x/secret.txt", "Ran /context /Users/x/secret.txt"), "Ran [redacted]");
  assert.equal(summaryFor("Summarize the logs", "Summarize the logs: done"), "[redacted]: done");
  // Identifiers are still hidden next to a shown command name.
  assert.equal(summaryFor("/context", "/context finished in host-session-p647"), "/context finished in [redacted]");
});

test("the token list keeps the prompt unless it is only a command name", () => {
  assert.equal(collectHostScheduleRedactionTokens(schedule, targetBinding, "/context").includes("/context"), false);
  for (const prompt of ["/Users/x/secret.txt", "/context please", "/tmp/a", "context"]) {
    assert.equal(collectHostScheduleRedactionTokens(schedule, targetBinding, prompt).includes(prompt), true, prompt);
  }
});
