import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '..');
const sourcePath = path.join(root, 'src/oysterun/surfaces/scheduler/SchedulerNotices.ts');

const notices = [];
const resolved = [];
const compiled = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
  },
}).outputText;
const module = { exports: {} };
vm.runInNewContext(compiled, {
  module,
  exports: module.exports,
  require(id) {
    if (id === '../../OysterunShellNotice') {
      return {
        resolveOysterunShellNotice: (key) => resolved.push(key),
        showOysterunShellNotice: (message, options) => notices.push({ message, options }),
      };
    }
    throw new Error(`Unexpected dependency: ${id}`);
  },
});

const { showSchedulerSaveSuccess, showSchedulerSaveValidationNotice } = module.exports;

test('successful save clears its earlier prompt validation error and publishes created notice', () => {
  notices.length = 0;
  resolved.length = 0;

  showSchedulerSaveValidationNotice('Prompt to run is required');
  showSchedulerSaveSuccess('Schedule created.');

  assert.equal(notices.length, 2);
  assert.equal(notices[0].message, 'Prompt to run is required');
  assert.equal(notices[0].options.error, true);
  assert.equal(notices[0].options.dedupeKey, 'scheduler:save-validation');
  assert.equal(notices[1].message, 'Schedule created.');
  assert.equal(notices[1].options, undefined);
  // P538: showing a validation error first clears the visible one, then success clears it.
  assert.deepEqual(resolved, ['scheduler:save-validation', 'scheduler:save-validation']);
});

test('direct successful save publishes created notice and resolves only the Scheduler validation key', () => {
  notices.length = 0;
  resolved.length = 0;

  showSchedulerSaveSuccess('Schedule created.');

  assert.deepEqual(notices, [{ message: 'Schedule created.', options: undefined }]);
  assert.deepEqual(resolved, ['scheduler:save-validation']);
});

test('Scheduler save path uses the scoped validation lifecycle after the Host accepts the save', () => {
  const surface = fs.readFileSync(
    path.join(root, 'src/oysterun/surfaces/scheduler/SchedulerSurface.tsx'),
    'utf8'
  );
  assert.match(surface, /showSchedulerSaveValidationNotice\(message\)/);
  assert.match(surface, /await loadRows\(\);[\s\S]*showSchedulerSaveSuccess\(savedStatus\)/);
  assert.match(surface, /error && error !== saveValidationNotice\.current\?\.message/);
});
