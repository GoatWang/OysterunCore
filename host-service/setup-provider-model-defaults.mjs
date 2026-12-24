import { ProviderModelRefreshRunner } from "./provider-model-refresh-runner.mjs";
import { appendHostRuntimeDiagnostic } from "./host-runtime-diagnostics.mjs";
import {
  formatProviderDiscoveryUserError,
  redactSensitiveProviderErrorText,
} from "./provider-discovery-presentation.mjs";

// P423: agy is not listed. Its model list needs a signed-in agy (session/new),
// so a not-yet-signed-in agy must not fail Setup; the Host builds the agy list
// when Session Setup opens (P455 empty-catalog refresh).
const PROVIDER_COMMANDS = Object.freeze({
  claude: "claude_command", codex: "codex_command", xai: "grok_command",
});

// Read the raw pre-setup snapshot, never defaults synthesized by readConfig().
// An established installation (including a legacy registered Host) is not an
// opportunity to replace user choices with today's first catalog entry.
export async function initializeFirstSetupProviderModels({
  retainedConfig = {}, config, configDir,
  refreshProvider,
  report = () => {},
  logger = null,
} = {}) {
  if ((retainedConfig.session_defaults && typeof retainedConfig.session_defaults === "object") ||
      retainedConfig.device_id || retainedConfig.host_id || retainedConfig.registered_at) {
    return { status: "preserved", updates: null, providers: [] };
  }
  const providers = Object.entries(PROVIDER_COMMANDS).filter(([, key]) =>
    typeof config?.[key] === "string" && config[key].trim()
  ).map(([id]) => id);
  for (const id of Object.keys(PROVIDER_COMMANDS).filter(id => !providers.includes(id))) {
    report(`${id}: no configured provider command; no refreshed initial model available.`);
  }
  // P455 (Owner 2026-11-08): provider installation is decoupled from Setup.
  // Without a provider Setup completes and writes no model; once a provider is
  // installed the Host refreshes its empty catalog and Session Setup uses that
  // catalog's default model.
  if (!providers.length) {
    report("No provider installed; model initialisation skipped. Install and sign in to Claude Code, Codex, Grok, Antigravity (agy), or OpenCode later; the Host finds it and builds its model list when Session Setup opens.");
    return { status: "skipped_no_provider", updates: null, providers: [] };
  }
  // Keep process-cleanup diagnostics in Host logs only; never print raw
  // `[provider-model-refresh] ... process cleanup unknown` lines to setup CLI output.
  const setupLogger = logger || {
    warn(message) {
      try {
        appendHostRuntimeDiagnostic({
          level: "warn",
          kind: "first_setup_provider_model_refresh",
          context: { message: redactSensitiveProviderErrorText(String(message || "")) },
        });
      } catch {
        // Ignore diagnostic write errors during first setup.
      }
    },
    error() {},
    log() {},
  };
  const runner = refreshProvider ? null : new ProviderModelRefreshRunner({
    configDir, readConfigFn: () => config, backgroundRefreshEnabled: false, logger: setupLogger,
  });
  const refresh = refreshProvider || ((id) => runner.refreshProvider(id, { source: "first_setup" }));
  const defaults = {};
  const initialized = [];
  for (const provider of providers) {
    const result = await refresh(provider);
    const outcome = result.providers?.find(entry => entry.provider === provider);
    const models = result.params?.provider_models?.[provider]?.models;
    if (outcome?.status !== "success" || !outcome.model_count || !Array.isArray(models) || !models.length) {
      const plainFailure = formatProviderDiscoveryUserError(
        provider,
        outcome?.error || outcome?.reason || "empty model catalog"
      );
      throw new Error(`First setup ${provider} model refresh ${outcome?.status || result.status || "failed"}: ${plainFailure}. Retry setup; no fallback model was selected.`);
    }
    // P297: the initial default is a model whose configuration this refresh
    // actually proved, never a seed alias or an excluded model.
    const provenIds = result.params?.provider_models?.[provider]?.proven_model_ids;
    const eligible = Array.isArray(provenIds)
      ? models.filter((model) => provenIds.includes(model.id))
      : models;
    const first = eligible.find((model) => model.isDefault) || eligible[0];
    if (!first || typeof first.id !== "string" || !first.id.trim()) {
      throw new Error(`First setup ${provider} refreshed catalog has no valid first model; no fallback model was selected.`);
    }
    defaults[provider] = { model_selection_source: "provider_default", model: first.id, reasoning_effort: first.defaultReasoningEffort ?? null };
    initialized.push({ provider, model: first.id });
    report(`${provider}: initial model from refreshed catalog: ${first.id}`);
  }
  // No config write until every detected provider has a proved current list.
  return { status: "initialized", providers: initialized, updates: {
    session_defaults: { default_provider: providers[0], ...defaults },
  } };
}
