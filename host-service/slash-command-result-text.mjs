// P647: the text shown when a provider slash command completes without any output, shared by the Chat status row
// (session-manager.mjs) and the Scheduler run log (scheduler-acp-provider-runner.mjs).

// Provider names in the text.
export const SLASH_COMMAND_PROVIDER_LABELS = Object.freeze({
  claude: "Claude",
  codex: "Codex",
  xai: "Grok",
  agy: "Antigravity",
  opencode: "OpenCode",
});

// `/name` of a prompt that is a slash command, else null.
export function slashCommandOfPrompt(text) {
  const match = /^\s*\/([^\s/]+)/.exec(String(text ?? ""));
  return match ? `/${match[1]}` : null;
}

// P647 item 5 (Owner Q1 A): OpenCode 2.x runs the command but never sends its result (known upstream issue); in a
// Chat the result may then appear under the next message.
export function slashCommandNoOutputText({ command, provider, opencodeResultNotStreamed = false, inChat = true }) {
  if (opencodeResultNotStreamed) {
    return `${command} is running in OpenCode in the background, but OpenCode 2.x does not send a command's result ` +
      `back to Oysterun (a known OpenCode issue).${inChat ? " Its result may appear under your next message." : ""}`;
  }
  const providerLabel = SLASH_COMMAND_PROVIDER_LABELS[provider] || provider || "The provider";
  return `${command} finished. ${providerLabel} returned no output for this command.`;
}
