export const RETIRED_CAPABILITY_SETTING_KEYS = Object.freeze([
  "runtime_capabilities",
  "runtimeCapabilities",
  "capabilities",
]);

export function findRetiredCapabilitySettingInput(value, seen = new Set()) {
  if (!value || typeof value !== "object" || seen.has(value)) return null;
  seen.add(value);
  for (const key of RETIRED_CAPABILITY_SETTING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(value, key)) return key;
  }
  for (const nested of Object.values(value)) {
    const found = findRetiredCapabilitySettingInput(nested, seen);
    if (found) return found;
  }
  return null;
}

export function buildRetiredCapabilitySettingResponse(inputKey = null) {
  return {
    error: "Product capability settings are retired",
    reason: "runtime_capabilities_deprecated",
    deprecated_input: inputKey,
    capability_settings_mutated: false,
  };
}

export function preserveLegacyCapabilitySettingFields(source, target) {
  const result =
    target && typeof target === "object" && !Array.isArray(target)
      ? { ...target }
      : {};
  for (const key of RETIRED_CAPABILITY_SETTING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(source || {}, key)) {
      result[key] = structuredClone(source[key]);
    } else {
      delete result[key];
    }
  }
  return result;
}
