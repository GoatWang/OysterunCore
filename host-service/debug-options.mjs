import { DEBUG_OPTIONS_REGISTRY, DEBUG_PREFERENCES_MASTER_KEY } from './debug-options-registry.mjs';
import { getConfigDir, readConfig, readDebugConfig, writeDebugConfig } from './config.mjs';
import { withStorageLock, hostStorageLockPath } from './storage-lock.mjs';

export function buildDebugOptionsPayload(config = readConfig()) {
  if (config[DEBUG_PREFERENCES_MASTER_KEY] !== true) return { enabled: false, entries: [] };
  return { enabled: true, entries: DEBUG_OPTIONS_REGISTRY.filter(entry => entry.panel !== false)
    .map(entry => ({ ...entry, value: config[entry.key] })) };
}

function validateValue(entry, value) {
  if (entry.type === 'boolean' && typeof value === 'boolean') return;
  if (entry.type === 'number' && Number.isSafeInteger(value) &&
      (value >= entry.minimum || value === entry.sentinel)) return;
  if (entry.type === 'enum' && entry.options.includes(value)) return;
  if (entry.type === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value)) {
      const field = entry.fields.find(field => field.key === key);
      if (!field) throw new Error(`Unsupported debug field: ${entry.key}.${key}`);
      validateValue(field, item);
    }
    return;
  }
  throw new Error(`Invalid value for ${entry.key} (${entry.type})`);
}

export function updateDebugOptions(updates) {
  return withStorageLock(hostStorageLockPath(getConfigDir()), () => {
    if (readConfig()[DEBUG_PREFERENCES_MASTER_KEY] !== true) {
      const error = new Error('Debug options are disabled'); error.statusCode = 403; throw error;
    }
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) throw new Error('Debug updates must be an object');
    const current = readDebugConfig();
    const patch = {};
    for (const [key, value] of Object.entries(updates)) {
      const entry = DEBUG_OPTIONS_REGISTRY.find(entry => entry.key === key && entry.panel !== false);
      if (!entry) throw new Error(`Unsupported debug option: ${key}`);
      validateValue(entry, value);
      patch[key] = entry.type === 'object' ? { ...current[key], ...value } : value;
    }
    writeDebugConfig(patch);
    return buildDebugOptionsPayload(readConfig());
  });
}
