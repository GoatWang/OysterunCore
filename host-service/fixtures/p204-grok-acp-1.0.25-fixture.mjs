#!/usr/bin/env node

// Privacy-safe deterministic fixture matching the reviewed Grok 1.0.25 / ACP
// SDK 0.25.0 structural fingerprint. It contains no provider transcript.

const scenario = process.argv[2] || "normal";
const sessionId = "fixture-grok-session";
const toolCallId = "fixture-tool-call";
let buffer = "";
let permissionRequestId = null;
let promptRequestId = null;
let sessionOpened = false;

function write(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function result(id, value) {
  write({ jsonrpc: "2.0", id, result: value });
}

function error(id, code, message, data) {
  write({
    jsonrpc: "2.0",
    id,
    error: { code, message, ...(data ? { data } : {}) },
  });
}

function update(value, overrideSessionId = sessionId) {
  write({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: overrideSessionId,
      update: value,
      _meta: { fixtureAdditive: true },
    },
  });
}

function assistantAndComplete({ usage = true, denied = false } = {}) {
  update({
    sessionUpdate: "tool_call_update",
    toolCallId,
    status: denied ? "failed" : "completed",
    title: "fixture tool",
    rawOutput: denied ? "denied" : "complete",
    _meta: { "x.ai/tool": { structural: true } },
  });
  update({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "second" },
    _meta: { promptIndex: 1 },
  });
  const response = {
    stopReason: denied ? "cancelled" : "end_turn",
    _meta: { providerUsagePresent: true },
  };
  if (usage) {
    response.usage = {
      inputTokens: 2,
      outputTokens: 3,
      totalTokens: 5,
      cachedReadTokens: null,
      cachedWriteTokens: null,
      thoughtTokens: null,
    };
  }
  result(promptRequestId, response);
}

function startPrompt(id) {
  promptRequestId = id;
  if (scenario === "provider_error") {
    error(id, -32000, "provider request failed", { type: "provider_error" });
    return;
  }
  if (scenario === "prompt_auth_error") {
    error(id, 401, "login required", {
      status: 401,
      secret: "not-forwarded",
    });
    return;
  }
  if (scenario === "rate_limit") {
    error(id, 429, "rate limit exceeded", { status: 429, retry_after_ms: 250 });
    return;
  }
  update({
    sessionUpdate: "user_message_chunk",
    content: { type: "text", text: "fixture user" },
    _meta: { promptIndex: 1 },
  });
  update({
    sessionUpdate: "agent_thought_chunk",
    content: { type: "text", text: "fixture thought" },
    _meta: { promptIndex: 1 },
  });
  update({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "first " },
    _meta: { promptIndex: 1 },
  });
  if (scenario === "partial") return;
  const toolStart = {
    sessionUpdate: "tool_call",
    toolCallId,
    title: "fixture tool",
    status: "pending",
    rawInput: { fixture: true },
    _meta: { tools: true },
  };
  update(toolStart);
  if (scenario === "normal") update(toolStart);
  if (scenario === "bad_tool_correlation") {
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "different-tool-call",
      status: "completed",
      title: "fixture tool",
    });
    result(id, { stopReason: "end_turn" });
    return;
  }
  // P647 item 4: Grok's own subagent (spawn_subagent, then an _x.ai/ announcement of the child session, then the
  // child's session/update) and Grok's response to its own internal request (id "skills-reload").
  if (scenario === "subagent_and_internal_response") {
    write({ jsonrpc: "2.0", id: "skills-reload", result: { result: null } });
    update({ sessionUpdate: "tool_call", toolCallId: "spawn-1", title: "spawn_subagent", status: "pending", rawInput: {} });
    write({ jsonrpc: "2.0", method: "_x.ai/queue/changed", params: { sessionId: "child-session", entries: [] } });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "child text" } }, "child-session");
    update({ sessionUpdate: "tool_call_update", toolCallId: "spawn-1", status: "completed", title: "spawn_subagent" });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "main reply" } });
    result(id, { stopReason: "end_turn" });
    return;
  }
  if (scenario === "wrong_session") {
    update(
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "wrong" },
      },
      "different-session"
    );
    result(id, { stopReason: "end_turn" });
    return;
  }
  if (scenario === "permission" || scenario === "missing_permission_option") {
    permissionRequestId = 901;
    const options = [
      {
        optionId: "allow-edits-session",
        name: "Allow for session",
        kind: "allow_always",
      },
      { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
      { optionId: "reject-once", name: "Reject", kind: "reject_once" },
    ];
    if (scenario === "missing_permission_option") options.pop();
    write({
      jsonrpc: "2.0",
      id: permissionRequestId,
      method: "session/request_permission",
      params: {
        sessionId,
        toolCall: { toolCallId, title: "fixture tool", status: "pending" },
        options,
      },
    });
    return;
  }
  assistantAndComplete({ usage: scenario !== "no_usage" });
}

function consume(message) {
  if (message.id === permissionRequestId && message.result) {
    const selected = message.result?.outcome?.optionId;
    assistantAndComplete({ denied: selected === "reject-once" });
    return;
  }
  if (message.method === "initialize") {
    result(message.id, {
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: {
          audio: false,
          embeddedContext: true,
          image: false,
        },
        mcpCapabilities: { http: true, sse: true },
        sessionCapabilities: { close: {}, list: {}, resume: {} },
      },
      authMethods: [
        { id: "cached_token", name: "Cached token" },
        { id: "grok.com", name: "Grok.com" },
      ],
      _meta: {
        agentVersion: "1.0.25",
        modelState: {
          currentModelId: "grok-fixture",
          availableModels: [{ modelId: "grok-fixture", name: "Grok Fixture" }],
        },
        unknownAdditive: { accepted: true },
      },
    });
    return;
  }
  if (message.method === "authenticate") {
    if (scenario === "auth_error") {
      error(message.id, 401, "login required", {
        status: 401,
        secret: "not-forwarded",
      });
    } else {
      result(message.id, { _meta: { authenticated: true } });
    }
    return;
  }
  if (message.method === "session/new") {
    if (Object.hasOwn(message.params || {}, "additionalDirectories")) {
      error(
        message.id,
        -32602,
        "additionalDirectories is not supported: a session works only in its cwd"
      );
      return;
    }
    sessionOpened = true;
    const sessionResult = {
      sessionId,
      configOptions: [],
      models: { currentModelId: "grok-fixture", availableModels: [] },
      _meta: { fixture: true },
    };
    if (scenario === "malformed_identity") {
      delete sessionResult.sessionId;
    }
    result(message.id, sessionResult);
    if (scenario !== "malformed_identity") {
      update({
        sessionUpdate: "available_commands_update",
        availableCommands: [
          {
            name: "fixture-command",
            description: "Fixture command",
            input: { hint: "fixture input" },
          },
        ],
      });
      update({
        sessionUpdate: "session_info_update",
        title: "Fixture session",
      });
    }
    return;
  }
  if (message.method === "session/load") {
    if (Object.hasOwn(message.params || {}, "additionalDirectories")) {
      error(
        message.id,
        -32602,
        "additionalDirectories is not supported: a session works only in its cwd"
      );
      return;
    }
    sessionOpened = true;
    if (scenario === "p391-replay") {
      update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "past question" } });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "past answer" } });
    }
    result(message.id, { configOptions: [], _meta: { fixture: true } });
    return;
  }
  if (message.method === "session/set_config_option") {
    if (
      !sessionOpened ||
      message.params?.sessionId !== sessionId ||
      message.params?.configId !== "model" ||
      message.params?.value !== "grok-fixture"
    ) {
      error(message.id, -32602, "invalid model configuration request");
      return;
    }
    if (scenario === "set_model_process_exit") {
      process.exit(73);
    }
    if (scenario === "unknown_model") {
      error(message.id, -32602, "unknown model id");
      return;
    }
    result(message.id, {
      configOptions:
        scenario === "model_missing_ack"
          ? []
          : [
              {
                id: "model",
                name: "Model",
                category: "model",
                type: "select",
                currentValue:
                  scenario === "model_mismatch"
                    ? "grok-other"
                    : message.params.value,
                options: [
                  { value: "grok-fixture", name: "Grok Fixture" },
                  { value: "grok-other", name: "Grok Other" },
                ],
              },
            ],
      _meta: { fixture: true },
    });
    return;
  }
  if (message.method === "session/prompt") {
    startPrompt(message.id);
    return;
  }
  if (message.method === "session/cancel") {
    if (promptRequestId !== null)
      result(promptRequestId, { stopReason: "cancelled" });
    return;
  }
  if (message.id !== undefined) error(message.id, -32601, "method not found");
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    consume(JSON.parse(line));
  }
});
