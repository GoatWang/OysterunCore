// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'p356-'));
process.env.OYSTERUN_CONFIG_DIR = join(root, 'host');
const config = await import('./config.mjs');
const { hostStoragePath } = await import('./storage-layout.mjs');
const { DEBUG_CONFIG_KEYS } = await import('./config-storage-shape.mjs');
const {
  DEBUG_OPTIONS_REGISTRY,
  DEBUG_PREFERENCES_MASTER_KEY: master,
} = await import('./debug-options-registry.mjs');
const { buildDebugOptionsPayload, updateDebugOptions } = await import('./debug-options.mjs');
config.writeConfig({ port: 19356, managed_tunnel_enabled: false });
const mainPath = hostStoragePath(process.env.OYSTERUN_CONFIG_DIR, 'config.json');
const debugPath = hostStoragePath(process.env.OYSTERUN_CONFIG_DIR, 'config.debug.json');
test.after(() => rmSync(root, { recursive: true, force: true }));

test('P356 registry covers storage keys, types, impacts and restart metadata; master is file-only', () => {
  assert.equal(new Set(DEBUG_CONFIG_KEYS).size, DEBUG_CONFIG_KEYS.length);
  assert.deepEqual(DEBUG_CONFIG_KEYS, DEBUG_OPTIONS_REGISTRY.map((row) => row.key));
  for (const row of DEBUG_OPTIONS_REGISTRY) {
    assert.ok(row.description && row.impact);
    assert.equal(typeof row.restart_needed, 'boolean');
    assert.ok(['boolean', 'number', 'enum', 'object'].includes(row.type));
    assert.ok(Object.hasOwn(config.getDefaultConfig(), row.key));
  }
  assert.ok(DEBUG_CONFIG_KEYS.includes('debug_telegram_mock_enabled'));
  assert.ok(!DEBUG_CONFIG_KEYS.some((key) => /table.*cell|table.*line/.test(key)));
  assert.deepEqual(buildDebugOptionsPayload(), { enabled: false, entries: [] });
  assert.throws(
    () => updateDebugOptions({ debug_fixture_provider_enabled: true }),
    (error) => error.statusCode === 403
  );
});

test('P356 enabled panel writes typed values only to debug family, retaining unrelated keys and nested fields', () => {
  config.writeDebugConfig({ [master]: true, debug_host_artifact_writes_enabled: true });
  const result = updateDebugOptions({
    debug_telegram_mock_enabled: true,
    debug_routec_internal_connectivity_status_bar_enabled: true,
    debug_routec_facade_transcript_max_files: 4,
    debug_cloud_backend_stage: 'prod',
    allowed_path: { debug_ui_enabled: true },
    provider_permission: { debug_mode_dropdown_enable: true },
  });
  assert.equal(result.entries.length, DEBUG_CONFIG_KEYS.length - 2); // master and the P467 config-only flag
  assert.ok(!result.entries.some((row) => row.key === master));
  assert.equal(config.readConfig().debug_telegram_mock_enabled, true);
  assert.equal(config.readConfig().debug_host_artifact_writes_enabled, true);
  const stored = JSON.parse(readFileSync(debugPath));
  assert.equal(stored.debug_telegram_mock_enabled, true);
  assert.equal(stored.allowed_path.debug_ui_enabled, true);
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(mainPath)), 'debug_telegram_mock_enabled'), false);
  for (const patch of [
    { [master]: false },
    { port: 8802 },
    { debug_fixture_provider_enabled: 'true' },
    { debug_dashboard_session_ttl_hours: 0 },
    { debug_cloud_backend_stage: 'invalid' },
    { allowed_path: { disabled: false } },
    { provider_permission: { unknown: true } },
  ]) {
    const before = readFileSync(debugPath, 'utf8');
    assert.throws(() => updateDebugOptions(patch));
    assert.equal(readFileSync(debugPath, 'utf8'), before);
  }
  config.writeDebugConfig({ [master]: false });
  assert.deepEqual(buildDebugOptionsPayload(), { enabled: false, entries: [] });
  assert.throws(
    () => updateDebugOptions({ debug_telegram_mock_enabled: false }),
    (error) => error.statusCode === 403
  );
  assert.equal(config.readConfig().debug_telegram_mock_enabled, true);
});

test('P356 P373 legacy mock flag migrates additively, explicit debug wins, repeated reads are stable', () => {
  const ordinary = JSON.parse(readFileSync(mainPath));
  const debug = JSON.parse(readFileSync(debugPath));
  delete debug.debug_telegram_mock_enabled;
  delete debug.debug_fixture_provider_enabled;
  writeFileSync(debugPath, JSON.stringify(debug));
  writeFileSync(
    mainPath,
    JSON.stringify({ ...ordinary, debug_fixture_provider_enabled: true, debug_telegram_mock_enabled: true })
  );
  assert.equal(config.readConfig().debug_telegram_mock_enabled, true);
  assert.equal(JSON.parse(readFileSync(debugPath)).debug_telegram_mock_enabled, true);
  assert.equal(config.readConfig().debug_fixture_provider_enabled, true);
  config.writeDebugConfig({ debug_preferences_panel_enabled: true });
  assert.equal(config.readConfig().debug_fixture_provider_enabled, true);
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(mainPath)), 'debug_telegram_mock_enabled'), false);
  config.writeDebugConfig({ debug_telegram_mock_enabled: false });
  writeFileSync(mainPath, JSON.stringify({ ...ordinary, debug_telegram_mock_enabled: true }));
  assert.equal(config.readConfig().debug_telegram_mock_enabled, false);
  const saved = readFileSync(mainPath, 'utf8');
  config.readConfig();
  assert.equal(readFileSync(mainPath, 'utf8'), saved);
});

test('P289-F React Host Preferences owns the debug renderer and staged Save ordering', () => {
  const surface = readFileSync(
    new URL('../dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx', import.meta.url),
    'utf8'
  );
  assert.match(surface, /preferences\?\.debug_options\?\.enabled/);
  assert.match(surface, /debugEntries\.map/);
  assert.match(surface, /setDebugDraft/);
  assert.match(surface, /Object\.keys\(debugDraft\)\.length/);
  const debugWrite = surface.indexOf("requestOysterunSessionSurface('/dev/debug-options'");
  const preferencesWrite = surface.indexOf("requestOysterunSessionSurface<{ preferences?: Preferences }>('/dev/preferences'");
  assert.ok(debugWrite >= 0 && preferencesWrite > debugWrite);
  assert.match(surface, /setDebugDraft\(\{\}\); discardRememberedDraft\(\)/);
});
