import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const webChat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('P289-C web-chat production bundle builds from the generated Host template', () => {
  const output = execFileSync(
    process.execPath,
    [path.join(webChat, 'node_modules/vite/bin/vite.js'), 'build'],
    { cwd: webChat, encoding: 'utf8' }
  );
  assert.match(output, /built in/);
});
