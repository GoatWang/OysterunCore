#!/usr/bin/env node
// P423 item 8: the Oysterun agy hook. It only observes and always answers {}
// (never "continue"). agy started by Oysterun carries OYSTERUN_AGY_HOOK_SPOOL,
// the Session's spool file; any other agy (the user's own terminal) has no such
// variable, so the hook answers {} at once and records nothing.
import { appendFileSync } from "node:fs";

const SPOOL_ENV = "OYSTERUN_AGY_HOOK_SPOOL";
const spool = process.env[SPOOL_ENV];
const event = process.argv[2] || "";

function done() {
  process.stdout.write("{}\n");
  process.exit(0);
}

if (!spool) done();

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  input += chunk;
});
process.stdin.on("end", () => {
  try {
    const payload = JSON.parse(input || "{}");
    const toolCall = payload.toolCall && typeof payload.toolCall === "object" ? payload.toolCall : null;
    const record = {
      event,
      at: Date.now(),
      conversation_id: typeof payload.conversationId === "string" ? payload.conversationId : null,
      transcript_path: typeof payload.transcriptPath === "string" ? payload.transcriptPath : null,
      initial_num_steps: Number.isInteger(payload.initialNumSteps) ? payload.initialNumSteps : null,
      invocation_num: Number.isInteger(payload.invocationNum) ? payload.invocationNum : null,
      fully_idle: typeof payload.fullyIdle === "boolean" ? payload.fullyIdle : null,
      step_idx: Number.isInteger(payload.stepIdx) ? payload.stepIdx : null,
      tool_name: typeof toolCall?.name === "string" ? toolCall.name : null,
      tool_args: toolCall?.name === "invoke_subagent" && toolCall.args && typeof toolCall.args === "object"
        ? { Role: toolCall.args.Role ?? null, Prompt: toolCall.args.Prompt ?? null }
        : null,
    };
    appendFileSync(spool, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  } catch {
    // Observing must never change agy's behavior.
  }
  done();
});
process.stdin.on("error", done);
