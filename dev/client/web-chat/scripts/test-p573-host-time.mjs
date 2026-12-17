// P573 (Owner 2026-11-15): Loop and Scheduler times on screen use the Host's time zone (P031, the zone schedules run
// in), named, also when the browser is in another zone. The real OysterunHostTime module reads the zone the Host
// injects into the page (#host-system-timezone-json); the Scheduler's own run-time formatter is taken from its source.
// (The Loop page's Last/Next case is in LoopSurface.component.test.tsx.)
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>');
globalThis.document = dom.window.document;
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const src = new URL('../src/oysterun/', import.meta.url).pathname;
const built = await esbuild.build({ entryPoints: [`${src}OysterunHostTime.ts`], bundle: true, platform: 'node', format: 'esm', write: false });
const bundlePath = new URL('./.p573-host-time.bundle.mjs', import.meta.url);
writeFileSync(bundlePath, built.outputFiles[0].text);
let hostTime;
try {
  hostTime = await import(bundlePath.href);
} finally {
  rmSync(bundlePath, { force: true });
}

const machineZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const HOST_ZONE = machineZone === 'Pacific/Honolulu' ? 'Asia/Tokyo' : 'Pacific/Honolulu';
function setHostZone(zone) {
  document.getElementById('host-system-timezone-json')?.remove();
  const field = document.createElement('script');
  field.id = 'host-system-timezone-json';
  field.type = 'application/json';
  field.textContent = JSON.stringify(zone);
  document.head.append(field);
}
const inZone = (value, zone) =>
  `${new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value))} (${zone})`;

test('a stored time is shown in the Host zone the page carries, named, not in the browser zone', () => {
  setHostZone(HOST_ZONE);
  const value = '2026-11-15T01:00:00.000Z';
  assert.notEqual(HOST_ZONE, machineZone, 'the test browser zone differs from the Host zone');
  assert.equal(hostTime.formatOysterunHostTime(value), inZone(value, HOST_ZONE));
  assert.notEqual(hostTime.formatOysterunHostTime(value), inZone(value, machineZone));
  assert.equal(hostTime.formatOysterunHostTime('2026-11-15T13:00:00.000Z', 'Asia/Taipei'), 'Nov 15, 09:00 PM (Asia/Taipei)');
});

test('no time, or an unreadable one, shows -- without needing the zone', () => {
  document.getElementById('host-system-timezone-json')?.remove();
  assert.equal(hostTime.formatOysterunHostTime(null), '--');
  assert.equal(hostTime.formatOysterunHostTime(''), '--');
  assert.equal(hostTime.formatOysterunHostTime('soon'), '--');
  assert.throws(() => hostTime.formatOysterunHostTime('2026-11-15T01:00:00.000Z'), /Missing host system timezone/);
});

test('Scheduler End time and run times (its formatRunTimestamp) use the Host zone', () => {
  setHostZone(HOST_ZONE);
  const file = new URL('../src/oysterun/surfaces/scheduler/SchedulerSurface.tsx', import.meta.url);
  const text = readFileSync(file, 'utf8');
  const ast = ts.createSourceFile('SchedulerSurface.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn;
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'formatRunTimestamp') fn = node.initializer.getText(ast);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.ok(fn, 'SchedulerSurface has formatRunTimestamp');
  const run = vm.runInNewContext(
    `(${ts.transpileModule(`(${fn})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText.replace(/;\s*$/, '')})`,
    { formatOysterunHostTime: hostTime.formatOysterunHostTime, Intl, Date, Number, String }
  );
  const value = '2026-11-15T01:00:00.000Z';
  assert.equal(run(value), inZone(value, HOST_ZONE));
  assert.equal(run(''), '--');
});
