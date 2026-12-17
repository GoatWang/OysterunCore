// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isOperationReplacementHostRunning,
  isUpdateOperationSupersededByRunningPackage,
  readRunningPackageFingerprint,
} from './update-operation-currency.mjs';
import { readUpdateOperationState, writeUpdateOperationState } from './update-reminder-state.mjs';

const server = readFileSync(new URL('./server.mjs', import.meta.url), 'utf8');
const finished = {
  operation_id: '2f9fdaf5-c86e-46b9-9a10-ee13fd754ec5',
  status: 'update_complete',
  running: false,
  target_version: '1.6.0-beta.34903',
  final_observed_version: '1.6.0-beta.34903',
  updated_at: '2026-10-20T04:43:20.000Z',
};

test('version_mismatch is written only by Host update reconciliation', () => {
  assert.equal((server.match(/status: "version_mismatch"/g) || []).length, 1);
});

test("the conversion to version_mismatch happens only on the operation's replacement Host", () => {
  const recordedAt = Date.parse(finished.updated_at);
  assert.equal(
    isOperationReplacementHostRunning({ operation: finished, hostStartedAtMs: recordedAt - 30_000 }),
    true
  );
  assert.equal(
    isOperationReplacementHostRunning({ operation: finished, hostStartedAtMs: recordedAt + 2 * 86_400_000 }),
    false
  );
  assert.equal(
    isOperationReplacementHostRunning({ operation: { ...finished, updated_at: null }, hostStartedAtMs: 1 }),
    true
  );
  const guard = server.slice(
    server.indexOf('function reconcileOysterunUpdateOperation('),
    server.indexOf('function serializeOysterunUpdateOperation(')
  );
  assert.match(guard, /targetVersionComparison < 0 &&\n\s+isOperationReplacementHostRunning/);
  assert.match(guard, /final_observed_package_fingerprint: RUNNING_PACKAGE_FINGERPRINT/);
});

test('a later reinstall supersedes a finished operation but not a still-current mismatch', () => {
  assert.equal(
    isUpdateOperationSupersededByRunningPackage({ operation: finished, currentVersion: '1.6.0-beta.26' }),
    true
  );
  const genuine = {
    ...finished,
    status: 'version_mismatch',
    final_observed_version: '1.6.0-beta.26',
    final_observed_package_fingerprint: '1:2:3',
  };
  assert.equal(
    isUpdateOperationSupersededByRunningPackage({ operation: genuine, currentVersion: '1.6.0-beta.26', packageFingerprint: '1:2:3' }),
    false
  );
  assert.equal(
    isUpdateOperationSupersededByRunningPackage({ operation: genuine, currentVersion: '1.6.0-beta.26', packageFingerprint: '9:9:9' }),
    true
  );
  assert.equal(
    isUpdateOperationSupersededByRunningPackage({ operation: { ...genuine, final_observed_package_fingerprint: null }, currentVersion: '1.6.0-beta.26', packageFingerprint: '9:9:9' }),
    false
  );
});

test('running, blocking and failed operations are never superseded by a package read', () => {
  assert.equal(
    isUpdateOperationSupersededByRunningPackage({ operation: finished, currentVersion: '1.6.0-beta.34903' }),
    false
  );
  for (const status of [
    'installing',
    'restart_scheduled',
    'rolled_back',
    'rollback_failed',
    'update_recovery_required',
    'restart_recovery_required',
    'superseded_reconciled',
  ]) {
    assert.equal(
      isUpdateOperationSupersededByRunningPackage({ operation: { ...finished, status }, currentVersion: '1.6.0-beta.26' }),
      false,
      status
    );
  }
  assert.equal(
    isUpdateOperationSupersededByRunningPackage({ operation: { ...finished, running: true }, currentVersion: '1.6.0-beta.26' }),
    false
  );
});

test('both status payloads omit only a superseded result; the stored record is kept', () => {
  const uses = server.match(/update_operation: isUpdateOperationSupersededByRunningPackage\(\{\n\s+operation,\n\s+currentVersion,\n\s+packageFingerprint: RUNNING_PACKAGE_FINGERPRINT,\n\s+\}\)\n\s+\? null\n\s+: serializeOysterunUpdateOperation\(operation\),/g) || [];
  assert.equal(uses.length, 2);
  const helper = readFileSync(new URL('./update-operation-currency.mjs', import.meta.url), 'utf8');
  assert.equal(/writeFileSync|writeUpdateOperationState|unlink/.test(helper), false);
});

test('the package fingerprint is durable and changes only when the file is replaced', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p367-'));
  try {
    const pkg = join(dir, 'package.json');
    writeFileSync(pkg, '{"version":"1.6.0-beta.26"}');
    const first = readRunningPackageFingerprint(pkg);
    assert.match(first, /^\d+:\d+:\d+$/);
    assert.equal(readRunningPackageFingerprint(pkg), first);
    rmSync(pkg);
    writeFileSync(join(dir, 'other'), 'x');
    writeFileSync(pkg, '{"version":"1.6.0-beta.26"}');
    assert.notEqual(readRunningPackageFingerprint(pkg), first);
    const configDir = join(dir, 'host');
    writeUpdateOperationState(
      { ...finished, status: 'version_mismatch', final_observed_version: '1.6.0-beta.26', final_observed_package_fingerprint: first },
      { configDir }
    );
    assert.equal(readUpdateOperationState({ configDir }).final_observed_package_fingerprint, first);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
