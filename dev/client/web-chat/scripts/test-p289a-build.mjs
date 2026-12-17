import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const webChatRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

for (const [label, entry, args] of [
  ['Vite production build', 'vite/bin/vite.js', ['build']],
]) {
  const executable = resolve(webChatRoot, 'node_modules', entry);
  const result = spawnSync(process.execPath, [executable, ...args], {
    cwd: webChatRoot,
    encoding: 'utf8',
    env: process.env,
  });
  assert.equal(
    result.status,
    0,
    `${label} failed\n${result.stdout}\n${result.stderr}`
  );
  console.log(`PASS P289-A ${label}`);
}
