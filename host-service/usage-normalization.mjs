// Local accounting only. Never retain arbitrary provider metadata (it can contain content).
export const USAGE_NORMALIZE_VERSION = 2;
export const TOKEN_CATEGORIES = ['input_uncached', 'cache_read', 'cache_write', 'output'];
const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
const first = (...values) => values.map(count).find((v) => v !== null) ?? null;
function agyOutput(value, input, read, write, reportedOutput, reasoning) {
  const total = first(value.totalTokens, value.total_tokens);
  if (reportedOutput === null || reasoning === null || total === null || input === null) return reportedOutput;
  const base = input + (read ?? 0) + (write ?? 0) + reportedOutput;
  return base !== total && base + reasoning === total ? reportedOutput + reasoning : reportedOutput;
}
export function normalizeUsage(provider, payload) {
  const value = payload && typeof payload === 'object' ? payload : {};
  const input = first(value.inputTokens, value.input_tokens, value.prompt_tokens);
  const read = first(value.cachedInputTokens, value.cachedReadTokens, value.cacheReadInputTokens, value.cache_read_input_tokens,
    value.cached_input_tokens, value.prompt_tokens_details?.cached_tokens);
  const write = first(value.cachedWriteTokens, value.cache_creation_input_tokens, value.cacheCreationTokens,
    value.cacheCreationInputTokens, value.cacheWriteInputTokens, value.cache_write_input_tokens);
  const reportedOutput = first(value.outputTokens, value.output_tokens, value.completion_tokens);
  const reasoning = first(value.reasoningOutputTokens, value.thoughtTokens, value.reasoning_tokens, value.reasoningTokens,
    value.completion_tokens_details?.reasoning_tokens);
  // agy: whether outputTokens include thoughtTokens depends on the agy version, so agy's own total decides.
  // agy 1.5.3: total = input + cachedRead + cachedWrite + output (output includes thought; ROUND_20261109 VM
  // 70/70 turns). agy 1.4.3: total = input + output + thought (thought separate; 2026-10-27 tests 11/11).
  // Neither matches the total: output stays as reported and the turn is partial.
  const output = provider === 'agy' ? agyOutput(value, input, read, write, reportedOutput, reasoning) : reportedOutput;
  // Codex input includes cached input; Claude's does not. Unreported fields stay null.
  const normalized = {
    input_uncached: provider === 'codex'
      ? input !== null && read !== null && input >= read + (write ?? 0) ? input - read - (write ?? 0) : null
      : provider === 'xai' ? input !== null && read !== null && write !== null && input >= read + write ? input - read - write : null : input,
    cache_read: read,
    cache_write: write,
    output,
    reasoning: reasoning !== null && output !== null && reasoning <= output ? reasoning : null,
    provider_total: first(value.totalTokens, value.total_tokens),
  };
  normalized.complete = value.usageIsIncomplete !== true && TOKEN_CATEGORIES.every((key) => normalized[key] !== null);
  const rawKeys = ['inputTokens', 'input_tokens', 'prompt_tokens', 'cachedInputTokens', 'cachedReadTokens', 'cacheReadInputTokens',
    'cache_read_input_tokens', 'cached_input_tokens', 'cachedWriteTokens', 'cache_creation_input_tokens',
    'cacheCreationTokens', 'cacheCreationInputTokens', 'cacheWriteInputTokens', 'cache_write_input_tokens', 'outputTokens', 'output_tokens', 'completion_tokens',
    'reasoningOutputTokens', 'thoughtTokens', 'reasoning_tokens', 'reasoningTokens', 'totalTokens', 'total_tokens'];
  normalized.raw_usage = Object.fromEntries(rawKeys.filter((key) => count(value[key]) !== null).map((key) => [key, value[key]]));
  for (const [key, child] of [['prompt_tokens_details', 'cached_tokens'], ['completion_tokens_details', 'reasoning_tokens']]) {
    if (count(value[key]?.[child]) !== null) normalized.raw_usage[key] = { [child]: value[key][child] };
  }
  if (normalized.provider_total !== null && normalized.complete &&
      TOKEN_CATEGORIES.reduce((sum, key) => sum + normalized[key], 0) !== normalized.provider_total) normalized.complete = false;
  return normalized;
}

// Codex total is thread cumulative; last is the latest model call, not the whole turn.
// Persist the baseline with the turn so duplicate notifications/restarts remain idempotent.
export function codexTurnUsage(tokenUsage, previous = null) {
  const fields = ['inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'outputTokens', 'reasoningOutputTokens', 'totalTokens'];
  const total = Object.fromEntries(fields.map((key) => [key, count(tokenUsage?.total?.[key])]));
  const last = Object.fromEntries(fields.map((key) => [key, count(tokenUsage?.last?.[key])]));
  const baseline = previous?.baseline || Object.fromEntries(fields.map((key) => [key,
    total[key] !== null && last[key] !== null && total[key] >= last[key] ? total[key] - last[key] : null]));
  const highWater = Object.fromEntries(fields.map((key) => [key,
    total[key] === null ? previous?.highWater?.[key] ?? null : Math.max(total[key], previous?.highWater?.[key] ?? 0)]));
  return { baseline, highWater, usage: Object.fromEntries(fields.map((key) => [key,
    baseline[key] !== null && highWater[key] !== null && highWater[key] >= baseline[key]
      ? highWater[key] - baseline[key] : last[key]])) };
}
