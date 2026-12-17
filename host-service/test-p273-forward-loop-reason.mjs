// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from '../dev/client/web-chat/node_modules/typescript/lib/typescript.js';
import vm from 'node:vm';

const sourceUrl = new URL(
  '../dev/client/web-chat/src/oysterun/surfaces/loop/loopModel.ts',
  import.meta.url
);
const source = readFileSync(sourceUrl, 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
  },
  fileName: sourceUrl.pathname,
});
const loaded = { exports: {} };
vm.runInNewContext(compiled.outputText, {
  Error,
  exports: loaded.exports,
  module: loaded,
  Number,
  String,
});

const { loopReasonLabel } = loaded.exports;

test('Loop reason labels preserve the original exact enum mapping', () => {
  assert.equal(
    loopReasonLabel('checking_definition_availability'),
    'Checking the shared Loop definition. Enabled intent is preserved.'
  );
  assert.equal(
    loopReasonLabel('definition_unavailable_confirmed'),
    'Definition unavailable. This Loop is suspended without changing enabled intent.'
  );
});

test('normal disabled, unknown, empty, null, and absent reasons do not become unavailable', () => {
  for (const reason of ['owner_disabled', 'disabled_by_default', 'future_reason', '', null, undefined]) {
    assert.equal(loopReasonLabel(reason), '', String(reason));
  }
});
