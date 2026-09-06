export const VOICE_INPUT_USAGE_REQUEST_KINDS = Object.freeze([
  "token_test",
  "composer_transcription",
]);
export const VOICE_INPUT_USAGE_OUTCOMES = Object.freeze([
  "success",
  "provider_error",
  "timeout",
  "invalid_response",
  "request_error",
]);
export const VOICE_INPUT_PRICING_SNAPSHOT = Object.freeze({
  id: "openai-gpt-4o-transcribe-2026-07-27",
  model: "gpt-4o-transcribe",
  input_token_nano_usd: 2_500,
  output_token_nano_usd: 10_000,
});

export function normalizeVoiceInputTokenUsage(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.type !== "tokens") return null;
  const details = value.input_token_details;
  if (!details || typeof details !== "object" || Array.isArray(details)) {
    return null;
  }
  const fields = {
    input_tokens: value.input_tokens,
    output_tokens: value.output_tokens,
    total_tokens: value.total_tokens,
    audio_input_tokens: details.audio_tokens,
    text_input_tokens: details.text_tokens,
  };
  if (
    Object.values(fields).some(
      (field) => !Number.isSafeInteger(field) || field < 0
    )
  ) {
    return null;
  }
  if (fields.total_tokens !== fields.input_tokens + fields.output_tokens) {
    return null;
  }
  if (
    fields.input_tokens !==
    fields.audio_input_tokens + fields.text_input_tokens
  ) {
    return null;
  }
  return fields;
}

export function calculateVoiceInputEstimatedCostNanoUsd(
  usage,
  model = VOICE_INPUT_PRICING_SNAPSHOT.model
) {
  if (!usage || model !== VOICE_INPUT_PRICING_SNAPSHOT.model) return null;
  return (
    usage.input_tokens *
      VOICE_INPUT_PRICING_SNAPSHOT.input_token_nano_usd +
    usage.output_tokens *
      VOICE_INPUT_PRICING_SNAPSHOT.output_token_nano_usd
  );
}
