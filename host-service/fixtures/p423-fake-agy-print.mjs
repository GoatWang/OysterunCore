#!/usr/bin/env node

// P423 fake `agy -p --output-format stream-json`, with the line shapes recorded
// from real agy 1.5.3 (2026-10-27 and 2026-11-09). No provider transcript.
import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";

const scenario = process.env.FAKE_AGY_PRINT_SCENARIO || "success";
if (process.env.FAKE_AGY_LOG) {
  appendFileSync(process.env.FAKE_AGY_LOG, `${JSON.stringify({
    argv: process.argv.slice(2),
    no_auto_update: process.env.AGY_CLI_DISABLE_AUTO_UPDATE || null,
    capability: process.env.OYSTERUN_RUNTIME_PROBE || null,
    cwd: process.cwd(),
  })}\n`);
}
const line = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
// agy 1.5.3 shape: output includes thinking; total = input + cache read + output.
const usage = { input_tokens: 6937, output_tokens: 9, thinking_tokens: 4, cache_read_tokens: 100, total_tokens: 7046 };

if (scenario === "success") {
  line({ event: "init", conversation_id: "fake-print-1", init: { cwd: process.cwd(), tools: ["run_command"], permission_mode: "auto" } });
  line({ event: "step_update", step_update: { conversation_id: "fake-print-1", step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "SCHEDULED " } });
  line({ event: "step_update", step_update: { conversation_id: "fake-print-1", step_index: 1, state: "DONE", step_type: "agent_response", text_delta: "OK\n" } });
  line({ event: "result", result: { conversation_id: "fake-print-1", status: "SUCCESS", response: "SCHEDULED OK\n", duration_seconds: 1.2, num_turns: 1, usage } });
  process.exit(0);
}
if (scenario === "auth") {
  line({ event: "result", result: { conversation_id: "", status: "ERROR", response: "", error: "authentication failed or timed out", duration_seconds: 0, num_turns: 0, usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 } } });
  process.stderr.write("Error: authentication required. Run 'agy' to log in, then retry.\nerror: authentication failed or timed out\n");
  process.exit(1);
}
if (scenario === "error") {
  line({ event: "result", result: { conversation_id: "fake-print-2", status: "ERROR", response: "", error: "model quota exceeded", duration_seconds: 0.4, num_turns: 0, usage } });
  process.exit(1);
}
if (scenario === "hang") {
  // agy runs tool commands in their own session (setsid); they outlive agy.
  const child = spawn("/bin/sleep", ["30"], { detached: true, stdio: "ignore" });
  child.unref();
  if (process.env.FAKE_AGY_CHILD_PID_FILE) writeFileSync(process.env.FAKE_AGY_CHILD_PID_FILE, String(child.pid));
  line({ event: "step_update", step_update: { conversation_id: "fake-print-3", step_index: 1, state: "ACTIVE", step_type: "tool", tool_name: "run_command" } });
  setInterval(() => {}, 1000);
}
