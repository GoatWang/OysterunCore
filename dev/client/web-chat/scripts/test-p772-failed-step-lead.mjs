// P772: once a step of the running update shows ✕, the overlay no longer says
// "you do not need to do anything" or that the Host restarts next.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import ts from 'typescript';

const here = path.dirname(fileURLToPath(import.meta.url));
const compile = (relative) => {
  const file = path.resolve(here, relative);
  return ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file, compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
};
const load = (source, requireMap) => {
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, JSON, Date, Math, require: (id) => {
    if (id in requireMap) return requireMap[id]();
    throw Error(`Unexpected dependency ${id}`);
  } });
  return module.exports;
};
const result = load(compile('../src/oysterun/OysterunLifecycleResult.ts'), {});
const handoff = load(compile('../src/oysterun/OysterunHostRestartHandoff.ts'), {
  react: () => React, './OysterunHostClient': () => ({}), './OysterunHostAuthBoundary': () => ({}),
  './OysterunCapacitorDashboardAuth': () => ({}), './OysterunLifecycleResult': () => result, './OysterunShellNotice': () => ({}),
});
const overlay = load(compile('../src/oysterun/OysterunLifecycleOverlay.tsx'), {
  react: () => React, './OysterunHostRestartHandoff': () => handoff, './OysterunOverlay': () => ({ OysterunOverlay: () => null }),
  '../../../session-data/oysterun-lifecycle-overlay.css': () => ({}),
});
const idle = handoff.IDLE_HOST_RESTART_HANDOFF_STATE;
const now = Date.parse('2026-12-07T08:00:35.000Z');
const describe = (status) => JSON.parse(JSON.stringify(overlay.describeOysterunLifecycleOverlay({
  state: { ...idle, mode: 'latest', running: true, ownOperationId: 'op', confirmationCurrentVersion: '1.6.0-beta.52', confirmationTargetVersion: '1.6.0-beta.53' },
  update: { update_operation: { operation_id: 'op', running: true, lifecycle_progress: {
    schema: 'oysterun.lifecycle_progress.v1', kind: 'update', current_step: 2, total_steps: 6, stage: 's', status,
    stage_started_at: '2026-12-07T08:00:00.000Z' } } },
  nowMs: now })));

test('P772 a failed step replaces "you do not need to do anything" and the restart note', () => {
  const running = describe('running');
  assert.match(running.lead, /you do not need to do anything/);
  assert.equal(running.notes.length, 1);
  const failed = describe('failed');
  assert.equal(failed.phase, 'progress');
  assert.equal(failed.steps.status, 'failed');
  assert.doesNotMatch(failed.lead, /do not need to do anything/);
  assert.match(failed.lead, /A step did not finish/);
  assert.deepEqual(failed.notes, []);
});
