// P412 release check: stand-in for `codex app-server`. A prompt carrying
// P412_CALLBACK_TO:<session id> sends a real Session-to-Session message with a
// callback through the Host-provided CLI. The file `fail-resume` makes every
// thread/resume fail, which forces an update Session check failure.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.P412_FAKE_PROVIDER_DIR;
if (!dir) throw new Error("P412_FAKE_PROVIDER_DIR is required");
mkdirSync(dir, { recursive: true });
const log = (entry) => appendFileSync(join(dir, "codex-requests.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, ...entry })}\n`);
if (process.argv[2] !== "app-server") { process.stdout.write("codex-cli 0.163.0\n"); process.exit(0); }
const write = (payload) => process.stdout.write(`${JSON.stringify(payload)}\n`);
const respond = (id, result) => write({ jsonrpc: "2.0", id, result });
const models = [{ id: "gpt-p412", label: "P412 fake", isDefault: true, defaultReasoningEffort: "medium",
  reasoningEffortOptions: ["low", "medium", "high"] }];
let buffer = "", turnSeq = 0;
function startTurn(id, params) {
  const threadId = params.threadId, turnId = `p412-turn-${process.pid}-${++turnSeq}`;
  respond(id, { turn: { id: turnId, status: "inProgress" } });
  write({ jsonrpc: "2.0", method: "turn/started", params: { threadId, turn: { id: turnId, status: "inProgress" } } });
  const target = /P412_CALLBACK_TO:([0-9a-f-]{36})/.exec(JSON.stringify(params))?.[1];
  let text = "DONE";
  if (target) {
    const sent = spawnSync(process.env.OYSTERUN_CLI_BIN, ["chat", "send", "--session-id", target, "--text", "P412 callback request", "--json"],
      { encoding: "utf8", timeout: 60_000 });
    log({ callback_send_status: sent.status, callback_send_ok: /"ok":\s*true/.test(sent.stdout || "") });
    text = sent.status === 0 ? "CALLBACK SENT" : "CALLBACK FAILED";
  }
  setTimeout(() => write({ jsonrpc: "2.0", method: "item/completed", params: { threadId, turnId, item: { id: `msg-${turnId}`, type: "agentMessage", text } } }), 10);
  setTimeout(() => write({ jsonrpc: "2.0", method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } }), 20);
}
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (!message.method || !Object.prototype.hasOwnProperty.call(message, "id")) continue;
    const { id, method, params } = message;
    log({ method });
    if (method === "thread/start") respond(id, { thread: { id: `p412-thread-${process.pid}-${Date.now()}` } });
    else if (method === "thread/resume" && existsSync(join(dir, "fail-resume"))) write({ jsonrpc: "2.0", id, error: { code: -32603, message: "P412 forced resume failure" } });
    else if (method === "thread/resume") respond(id, { thread: { id: params.threadId }, initialTurnsPage: { data: [] } });
    else if (method === "turn/start") startTurn(id, params);
    else respond(id, method === "model/list" ? { data: models } : {});
  }
});
process.stdin.on("end", () => process.exit(0));
