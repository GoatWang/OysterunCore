// P450: the web reading of the Host's one lifecycle result (notice selection,
// once-only display, the Update-section button). The real module is compiled.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

const here = path.dirname(fileURLToPath(import.meta.url));
const file = path.resolve(here, '../src/oysterun/OysterunLifecycleResult.ts');
const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  fileName: file,
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText;
const moduleObject = { exports: {} };
vm.runInNewContext(source, { module: moduleObject, exports: moduleObject.exports, JSON });
const lifecycle = moduleObject.exports;

function memoryStorage() {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) };
}

const result = (extra = {}) => ({ schema: 'oysterun.lifecycle_result.v1', operation_id: 'op-1', kind: 'update',
  outcome: 'rolled_back', severity: 'error', headline: 'Update did not succeed. Oysterun went back to 1.6.0-beta.43.',
  summary: 'Oysterun went back to 1.6.0-beta.43.', details: ['Stopped at step 6 of 6: x.', 'Your Sessions were restored. The Host is ready to use.'],
  failed_step: null, reason: null, problems: [], action: null, from_version: '1.6.0-beta.43', target_version: '1.6.0-beta.44',
  current_version: '1.6.0-beta.43', restart_attempted: true, belongs_to_current_host: true,
  notice_after_sign_in: true, completed_at: '2026-11-01T00:00:00Z', ...extra });

test('P450 a restarted Host result becomes one pink notice, shown once; P785: a passing cause has no button', () => {
  const storage = memoryStorage();
  const value = lifecycle.readOysterunLifecycleResult(result());
  assert.equal(lifecycle.shouldShowOysterunLifecycleResultNotice(value, storage), true);
  const notice = lifecycle.buildOysterunLifecycleResultNotice(value);
  assert.equal(notice.error, true);
  assert.equal(notice.title, 'Update did not succeed. Oysterun went back to 1.6.0-beta.43.');
  assert.deepEqual(notice.lines, ['Stopped at step 6 of 6: x.', 'Your Sessions were restored. The Host is ready to use.']);
  assert.equal(notice.action, null, 'P785 row 3b: no notice_action from the Host, no button');
  lifecycle.markOysterunLifecycleResultSeen(value, storage);
  assert.equal(lifecycle.shouldShowOysterunLifecycleResultNotice(value, storage), false);
  // A later operation is a new notice.
  assert.equal(lifecycle.shouldShowOysterunLifecycleResultNotice(result({ operation_id: 'op-2' }), storage), true);
});

test('P450 a success notice is beige and a failure seen in the overlay never becomes a page notice', () => {
  const storage = memoryStorage();
  const success = lifecycle.buildOysterunLifecycleResultNotice(result({ severity: 'success', outcome: 'succeeded',
    headline: 'Update complete', summary: 'Oysterun 1.6.0-beta.44 is running.', details: ['Your Sessions were restored.'] }));
  assert.equal(success.error, false);
  assert.deepEqual(Array.from(success.lines), ['Oysterun 1.6.0-beta.44 is running.', 'Your Sessions were restored.']);
  assert.equal(lifecycle.shouldShowOysterunLifecycleResultNotice(result({ notice_after_sign_in: false }), storage), false);
  assert.equal(lifecycle.shouldShowOysterunLifecycleResultNotice(null, storage), false);
  assert.equal(lifecycle.readOysterunLifecycleResult({ schema: 'other' }), null);
});

test('P450 with P436: the journal-failure notice offers only Copy recovery prompt', () => {
  const notice = lifecycle.buildOysterunLifecycleResultNotice(result({ outcome: 'needs_action',
    action: { kind: 'copy_recovery_prompt', label: 'Copy recovery prompt', recovery_prompt: 'Continue the retained Oysterun rollback.' },
    notice_action: { kind: 'copy_recovery_prompt', label: 'Copy recovery prompt', recovery_prompt: 'Continue the retained Oysterun rollback.' } }));
  assert.equal(notice.action.label, 'Copy recovery prompt');
  assert.equal(notice.action.copyText, 'Continue the retained Oysterun rollback.');
  assert.equal(notice.action.href, undefined, 'no Open Update / Go back');
});

test('P450: an unresolved exception is announced even when an older completed result is not', () => {
  const storage = memoryStorage();
  assert.equal(lifecycle.shouldShowOysterunLifecycleResultNotice(result({ belongs_to_current_host: undefined }), storage), false);
  assert.equal(lifecycle.shouldShowOysterunLifecycleResultNotice(result({ belongs_to_current_host: false }), storage), false);
  assert.equal(lifecycle.shouldShowOysterunLifecycleResultNotice(result({ belongs_to_current_host: true }), storage), true);
  assert.equal(lifecycle.shouldShowOysterunLifecycleResultNotice(result({
    outcome: 'needs_action', belongs_to_current_host: false,
  }), storage), true, 'an action-required exception is not hidden after a later Host start');
  assert.equal(lifecycle.shouldShowOysterunLifecycleResultNotice(result({
    outcome: 'needs_manual_check', belongs_to_current_host: false,
  }), storage), true, 'a manual-check exception is not hidden after a later Host start');
  assert.equal(lifecycle.shouldShowOysterunLifecycleResultNotice(result({
    outcome: 'succeeded', belongs_to_current_host: false,
  }), storage), false, 'an old completed success stays hidden');
  assert.equal(lifecycle.shouldShowOysterunLifecycleResultNotice(result({
    outcome: 'rolled_back', belongs_to_current_host: false,
  }), storage), false, 'an old completed failure stays hidden');
});

test('P450 the notice Update button changes page inside the app once the router registers, so the notice stays until ×', () => {
  const assigned = [];
  const context = { module: { exports: {} }, JSON, window: { location: { assign: (href) => assigned.push(href) } } };
  context.exports = context.module.exports;
  vm.runInNewContext(source, context);
  const own = context.module.exports;
  // Before the router mounts (sign-in boundary sits outside it): a page load.
  own.openOysterunLifecycleResultHref('/app/settings?section=update');
  assert.deepEqual(assigned, ['/app/settings?section=update']);
  const routed = [];
  own.setOysterunLifecycleResultNavigate((href) => routed.push(href));
  own.openOysterunLifecycleResultHref('/app/settings?section=update');
  assert.deepEqual(routed, ['/app/settings?section=update']);
  assert.equal(assigned.length, 1, 'no page load once the router navigates');
  own.setOysterunLifecycleResultNavigate(null);
  own.openOysterunLifecycleResultHref('/app/settings?section=update');
  assert.equal(assigned.length, 2);
});

test('P785: the notice button is exactly the Host notice_action; none means no button', () => {
  const build = (extra) => lifecycle.buildOysterunLifecycleResultNotice(result(extra));
  const success = build({ severity: 'success', outcome: 'succeeded', headline: 'Host restarted',
    summary: 'The Host restarted and is running Oysterun 1.6.0-beta.54.', details: ['Your Sessions were restored.'], notice_action: null });
  assert.equal(success.action, null, 'rows 1/2: a success has no button');
  assert.equal(build({ outcome: 'succeeded_with_problem', notice_action: null }).action, null, 'row 6');
  assert.equal(build({ outcome: 'rolled_back' }).action, null, 'a result without notice_action has no button');
  assert.deepEqual(JSON.parse(JSON.stringify(build({ outcome: 'needs_action',
    notice_action: { kind: 'open_update_section', label: 'Open Update in Host Preferences' } }).action)),
  { label: 'Open Update in Host Preferences', href: '/app/settings?section=update' }, 'row 4');
  assert.deepEqual(JSON.parse(JSON.stringify(build({ outcome: 'rolled_back',
    notice_action: { kind: 'copy_recovery_prompt', label: 'Copy recovery prompt', recovery_prompt: 'You are helping me recover…' } }).action)),
  { label: 'Copy recovery prompt', copyText: 'You are helping me recover…' }, 'row 3a');
  // The page never turns the overlay's own action (Go back, diagnostics) into a notice button by itself.
  assert.equal(build({ outcome: 'needs_action', action: { kind: 'restore_and_restart', label: 'Go back' } }).action, null);
});

test('P785: the notice passes no button to the shared notice when there is no action', () => {
  const source = fs.readFileSync(path.resolve(here, '../src/oysterun/OysterunLifecycleResultNotice.tsx'), 'utf8');
  assert.match(source, /action: notice\.action \? \{ label: notice\.action\.label, onClick: \(\) => \{/);
  assert.match(source, /\} \} : undefined,/);
});
