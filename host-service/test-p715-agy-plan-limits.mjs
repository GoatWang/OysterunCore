import './production-isolation-test-guard.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPlanLimitReaders } from './plan-limit-readers.mjs';
import { normalizePlanLimits, PlanLimitService } from './plan-limit-service.mjs';

const group = { name: 'Gemini Models', buckets: [
  { id: 'g-week', window: 'weekly', remaining_fraction: 0.72, reset_time: '2026-12-08T13:56:24Z' },
  { id: 'g-5h', window: '5h', remaining_fraction: 0.962, reset_time: 'invalid' },
] };
const other = { name: 'Claude and GPT models', buckets: [
  { id: 'c-week', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
  { id: 'c-5h', window: '5h', remaining_fraction: 0 },
] };
const data = { groups: [group, other] };
const success = { status: 'SUCCESS', num_turns: 0, command: { name: 'usage', data } };

test('retains group and period, computes used percentage, and preserves unknown reset', () => {
  const result = normalizePlanLimits('agy', data);
  assert.equal(result.status, 'available');
  assert.deepEqual(result.windows.map(w => [w.id,w.label,w.used_percent,w.window_duration_mins,w.resets_at]), [
    ['g-week','Gemini Models · Weekly',28,10080,'2026-12-08T13:56:24.000Z'],
    ['g-5h','Gemini Models · 5-hour',4,300,null],
    ['c-week','Claude and GPT models · Weekly',0,10080,null],
    ['c-5h','Claude and GPT models · 5-hour',100,300,null],
  ]);
  const buckets = [null, {}, ...[null,'0.5',-0.01,1.01,NaN,Infinity].map(remaining_fraction =>
    ({ ...group.buckets[0], remaining_fraction })), { ...group.buckets[0], window: 'other' }];
  assert.equal(normalizePlanLimits('agy', { groups: [null,{ ...group, buckets }] }).status, 'no_data');
  assert.equal(normalizePlanLimits('agy', { groups: [{...group, buckets:[...buckets,group.buckets[0]]}] }).windows.length, 1);
});

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'p715-quota-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const executable = join(cwd, 'agy');
  const file = name => join(cwd, name);
  writeFileSync(file('calls'), '');
  // The fake CLI accepts precisely the product command and requires automatic updates to be disabled.
  writeFileSync(executable, `#!/bin/sh
set -eu
cd "$(dirname "$0")"
test "$AGY_CLI_DISABLE_AUTO_UPDATE" = true
if test "$#" = 1 && test "$1" = --version; then cat version; exit; fi
test "$#" = 4 && test "$1" = -p && test "$2" = /usage && test "$3" = --output-format && test "$4" = json
echo usage >>calls
if test -f hang; then sleep 20; fi
cat reply
exit "$(cat code)"
`, { mode: 0o700 });
  return {
    service(version, reply, code = 0, hang = false) {
      writeFileSync(file('version'), version);
      writeFileSync(file('reply'), typeof reply === 'string' ? reply : JSON.stringify(reply));
      writeFileSync(file('code'), String(code));
      if (hang) writeFileSync(file('hang'), '');
      const readers = createPlanLimitReaders({ cwd, getConfig: () => ({ agy_command: executable }), timeoutMs: hang ? 600 : 4000 });
      return new PlanLimitService({ readers, wait: async () => {} });
    },
    calls: () => readFileSync(file('calls'), 'utf8').trim().split('\n').filter(Boolean).length,
  };
}

test('supported versions share a single zero-turn command for concurrent and cached reads', async t => {
  const f = fixture(t);
  for (const version of ['1.5.1','1.5.9','1.5.18','1.5.22']) {
    const before = f.calls();
    const svc = f.service(version, success);
    const [a,b] = await Promise.all([svc.get('agy'), svc.get('agy')]);
    assert.deepEqual(a,b); assert.equal(a.windows.length,4);
    assert.deepEqual(await svc.get('agy'),a);
    assert.equal(f.calls(),before+1);
  }
});

for (const [label,version,payload,code,reason,calls] of [
  ['too old','1.5.0',success,0,'provider_method_unsupported',0],
  ['unknown version','unknown',success,0,'provider_method_unsupported',0],
  ['signed out','1.5.18',{status:'ERROR',error:'authentication failed or timed out'},1,'authentication_required',1],
  ['no quota','1.5.22',{...success,command:{name:'usage',data:{groups:[]}}},0,'provider_did_not_report_limits',1],
  ['bad JSON','1.5.18','not JSON',0,'provider_query_failed',2],
  ['nonzero exit','1.5.18',success,2,'provider_query_failed',2],
  ['unexpected model turn','1.5.18',{...success,num_turns:1},0,'provider_query_failed',2],
  ['oversized','1.5.18','x'.repeat(270000),0,'provider_query_failed',2],
  ['timeout','1.5.18',success,0,'provider_timeout',1],
]) {
  test(label, async t => {
    const f = fixture(t);
    const svc = f.service(version,payload,code,label==='timeout');
    const row = await svc.get('agy');
    assert.equal(row.reason,reason);
    assert.deepEqual(row.windows,[]);
    assert.deepEqual(await svc.get('agy'),row);
    assert.equal(f.calls(),calls);
  });
}
