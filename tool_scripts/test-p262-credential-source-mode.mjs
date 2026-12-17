// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, statSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { hashDashboardPassword } from '../host-service/dashboard-password.mjs';

const helper = fileURLToPath(new URL('./stack_dashboard_credentials.mjs', import.meta.url));
const password = 'isolated-offline-credential-mode-fixture';
function fixture(fn) {
  const root = mkdtempSync(join(tmpdir(), 'p262-credential-mode-'));
  try { fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
}
function ensure(root, secret = password) {
  return spawnSync(process.execPath, ['--input-type=module', '-e',
    'process.umask(0o022);process.argv=[process.execPath,process.env.P262_HELPER,"ensure","--config-dir",process.env.P262_CONFIG,"--json"];await import(process.env.P262_HELPER);'], {
    env: { ...process.env, P262_HELPER: helper, P262_CONFIG: root,
      OYSTERUN_DEV_USER: 'admin', OYSTERUN_DEV_PASSWORD: secret }, encoding: 'utf8',
  });
}
for (const incomplete of [false, true]) {
  test(`ensure ${incomplete ? 'completes existing 0644' : 'creates missing'} dev source privately under umask022`, () => fixture(root => {
    const runtime = join(root, 'config.json'), dev = join(root, 'config.dev.json');
    const original = JSON.stringify({ dashboard_user: 'admin', dashboard_password_hash: hashDashboardPassword(password), port: 49122, managed_endpoint: 'https://unchanged.invalid', daily_telemetry_enabled: false });
    writeFileSync(runtime, original, { mode: 0o600 });
    if (incomplete) { writeFileSync(dev, JSON.stringify({ dashboard_user: 'admin', fixture: 'retained' })); chmodSync(dev, 0o644); }
    const result = ensure(root); assert.equal(result.status, 0, result.stderr);
    assert.equal(statSync(dev).mode & 0o777, 0o600);
    assert.equal(readFileSync(runtime, 'utf8'), original);
    assert.equal(JSON.parse(readFileSync(dev)).dashboard_password, password);
    if (incomplete) assert.equal(JSON.parse(readFileSync(dev)).fixture, 'retained');
    assert.equal(result.stdout.includes(password), false);
    assert.equal(JSON.parse(result.stdout).writes.config_json, false);
  }));
}
test('complete mismatched credential source is refused without rewriting either grant', () => fixture(root => {
  const runtime = join(root, 'config.json'), dev = join(root, 'config.dev.json');
  writeFileSync(runtime, JSON.stringify({ dashboard_user: 'admin', dashboard_password_hash: hashDashboardPassword(password) }), { mode: 0o600 });
  writeFileSync(dev, JSON.stringify({ dashboard_user: 'admin', dashboard_password: 'different-offline-secret' }), { mode: 0o600 });
  const before = [readFileSync(runtime), readFileSync(dev)]; const result = ensure(root);
  assert.notEqual(result.status, 0); assert.match(result.stderr, /drift/);
  assert.deepEqual([readFileSync(runtime), readFileSync(dev)], before);
}));
