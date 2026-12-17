// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

import { TelegramMockAdapter } from "./telegram-adapter.mjs";
import {
  createTelegramBridgeManager,
  telegramBridgeTestHooks,
} from "./telegram-bridge.mjs";

const REPORT_URL =
  "http://100.85.20.96:4402/sites/oysterun-ccstock-workenv-en/reports/20260713_204002_oil_price_risk_ukraine_drone_strikes/";

const { convertMarkdownToTelegramHtml, splitTelegramText } =
  telegramBridgeTestHooks;

assert.equal(
  convertMarkdownToTelegramHtml(REPORT_URL),
  REPORT_URL,
  "bare report URL must retain every underscore"
);
assert.equal(
  convertMarkdownToTelegramHtml(`[Open report](${REPORT_URL})`),
  `<a href="${REPORT_URL}">Open report</a>`,
  "Markdown report link href must retain every underscore"
);

const identifiers =
  "lab_values snake_case_name reports/report_file_name.html";
assert.equal(
  convertMarkdownToTelegramHtml(identifiers),
  identifiers,
  "identifiers, filenames, and paths must not become italic"
);
assert.equal(
  convertMarkdownToTelegramHtml("_italic_ and This is _also italic_."),
  "<i>italic</i> and This is <i>also italic</i>.",
  "proper underscore emphasis must remain supported"
);

const queryUrl =
  "https://example.com/report_file?q=oil_price&source=agent%20report#daily_result";
assert.equal(
  convertMarkdownToTelegramHtml(`${queryUrl}, next`),
  `${queryUrl.replace("&", "&amp;")}, next`,
  "bare URL query and fragment must remain valid while HTML escaping ampersand"
);
assert.equal(
  convertMarkdownToTelegramHtml(`[Open](${queryUrl})`),
  `<a href="${queryUrl.replace("&", "&amp;")}">Open</a>`,
  "Markdown link query and fragment must remain valid"
);
assert.equal(
  convertMarkdownToTelegramHtml(
    `Use \`${REPORT_URL}\`\n\n\`\`\`text\n${REPORT_URL}\n\`\`\``
  ),
  `Use <code>${REPORT_URL}</code>\n\n<pre><code>${REPORT_URL}</code></pre>`,
  "URLs inside inline and fenced code must remain code"
);

const boundarySource = `${"prefix ".repeat(495)}[Open report](${REPORT_URL}) tail`;
const boundaryChunks = splitTelegramText(boundarySource);
assert.equal(boundaryChunks.length, 2, "boundary fixture must split into two messages");
assert.equal(
  boundaryChunks.join(" "),
  boundarySource,
  "splitter must retain the complete source"
);
assert.ok(
  boundaryChunks.every(
    (chunk) =>
      !chunk.includes("[Open ") ||
      (chunk.includes("[Open report](") && chunk.includes(`${REPORT_URL})`))
  ),
  "splitter must not divide a Markdown link label or target"
);

const longProtectedUrl = `https://example.com/${"a".repeat(3550)}_final`;
assert.deepEqual(
  splitTelegramText(longProtectedUrl),
  [longProtectedUrl],
  "a protected URL below Telegram's hard limit must remain one chunk"
);

class RejectHtmlOnceAdapter extends TelegramMockAdapter {
  htmlAttempts = 0;

  async sendMessage(args) {
    if (args.parseMode === "HTML") {
      this.htmlAttempts += 1;
      throw new Error("Bad Request: can't parse entities");
    }
    return super.sendMessage(args);
  }
}

const fallbackAdapter = new RejectHtmlOnceAdapter();
const session = {
  id: "p014-fallback-session",
  agentId: "p014-fallback-agent",
  cwd: process.cwd(),
  provider: "claude",
  alive: true,
  telegramConfig: {
    enabled: true,
    sendToolMessages: false,
    botToken: "p014-fallback-token",
    allowedUsers: ["."],
  },
};
const binding = {
  host_session_id: session.id,
  host_agent_id: session.agentId,
  matrix_room_id: "!p014-fallback:oysterun.local",
  matrix_user_id: "@p014-owner:oysterun.local",
};
const transcript = [
  {
    seq: 1,
    matrix_event_id: "$p014-user",
    role: "user",
    text: "send report",
    semantic_type: "message.user",
  },
  {
    seq: 2,
    matrix_event_id: "$p014-assistant",
    role: "assistant",
    text: REPORT_URL,
    semantic_type: "message.assistant",
    lifecycle: "provider_response_committed",
    provider_completion_state: "pending_turn_completion",
    source_user_event_id: "$p014-user",
    provider_turn_id: "p014-turn",
  },
];
const fallbackManager = createTelegramBridgeManager({
  adapter: fallbackAdapter,
  autoStartPolling: false,
  getSession: () => session,
  getBinding: () => binding,
  readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
  readTranscriptMessagesAfter: async ({ afterSeq }) => ({
    messages: transcript.filter((message) => message.seq > afterSeq),
    sync: { next_after_seq: 2, latest_seq: 2, has_more: false },
  }),
  commitMatrixUserMessage: async () => ({
    event_id: "$p014-user",
    txn_id: "p014-user-txn",
    matrix_user_id: binding.matrix_user_id,
  }),
  deliverMatrixUserEvent: async () => ({ delivered: true }),
  logger: { log() {}, info() {}, warn() {} },
});

await fallbackManager.ensureSession(session, "p014_test");
fallbackAdapter.queueMessage({
  updateId: 1,
  chatId: "p014-owner-chat",
  text: "send report",
  fromId: "owner",
});
await fallbackManager.pollSession(session.id, { timeoutSeconds: 0 });
const fallbackMessages = fallbackAdapter
  .getSentMessages()
  .filter((entry) => entry.operation === "sendMessage");
assert.equal(fallbackAdapter.htmlAttempts, 1, "HTML delivery must be attempted once");
assert.equal(fallbackMessages.length, 1, "fallback must not duplicate the message");
assert.equal(fallbackMessages[0].text, REPORT_URL);
assert.equal(fallbackMessages[0].parse_mode, null);

console.log("PASS P014 Telegram URL-safe Markdown delivery");
