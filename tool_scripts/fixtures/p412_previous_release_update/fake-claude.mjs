// P412 release check: stand-in for the Claude Code CLI behind the packaged
// claude-agent-acp runner (Agent SDK stream-json control protocol). A Session
// that never received a message has no conversation, so `--resume` fails like
// the real CLI and the Host has to start a fresh one.
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const dir = process.env.P412_FAKE_PROVIDER_DIR;
if (!dir) throw new Error("P412_FAKE_PROVIDER_DIR is required");
mkdirSync(join(dir, "conversations"), { recursive: true });
const args = process.argv.slice(2);
appendFileSync(join(dir, "claude-calls.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, args })}\n`);
if (args.includes("--version") || args.includes("-v")) { console.log("2.1.999 (Claude Code)"); process.exit(0); }
if (args[0] === "auth" && args[1] === "status") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "oauth", apiProvider: "firstParty" }));
  process.exit(0);
}
const valueOf = (flag) => {
  const joined = args.find((arg) => arg.startsWith(`${flag}=`));
  if (joined) return joined.slice(flag.length + 1);
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : null;
};
const resume = valueOf("--resume");
const sessionId = resume || valueOf("--session-id") || `p412-${process.pid}`;
if (resume && !existsSync(join(dir, "conversations", resume))) {
  process.stderr.write(`No conversation found with session ID: ${resume}\n`);
  process.exit(1);
}
const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
createInterface({ input: process.stdin }).on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.type === "control_request") {
    const response = message.request?.subtype === "initialize" ? {
      commands: [], output_style: "default", available_output_styles: ["default"], account: {},
      models: [{ value: "default", displayName: "Default", description: "P412 fake model",
        supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "max"] }],
    } : {};
    send({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response } });
    return;
  }
  if (message.type !== "user") return;
  writeFileSync(join(dir, "conversations", sessionId), "1");
  const stamp = Date.now();
  send({ type: "system", subtype: "init", session_id: sessionId, model: "default", tools: [], mcp_servers: [], cwd: process.cwd(),
    permissionMode: "default", apiKeySource: "none", slash_commands: [], output_style: "default", uuid: `u-${stamp}` });
  send({ type: "assistant", session_id: sessionId, parent_tool_use_id: null, uuid: `a-${stamp}`,
    message: { id: `m-${stamp}`, type: "message", role: "assistant", model: "default",
      content: [{ type: "text", text: "P412 fake Claude reply" }], stop_reason: "end_turn", stop_sequence: null, usage } });
  send({ type: "result", subtype: "success", is_error: false, result: "P412 fake Claude reply", session_id: sessionId,
    duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage, modelUsage: {}, permission_denials: [], uuid: `r-${stamp}` });
});
