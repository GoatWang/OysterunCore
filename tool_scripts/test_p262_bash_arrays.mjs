// Supplemental shell-language regression only. Does not invoke the installer,
// an Oysterun CLI, npm, or a service; real VM qualification is a separate gate.
// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const source = readFileSync(new URL('../static/site_source/downloads/install.sh', import.meta.url), 'utf8');
const commandLine = source.split('\n').find(line => line.trimStart().startsWith('onboard_command=('));
const pathLoop = source.split('\n').find(line => line.trimStart().startsWith('for candidate_dir in '));
assert.ok(commandLine && pathLoop, 'test must bind actual installer expressions');
const shell = '/bin/bash';
function run(script) {
  // No inherited BASH_ENV, startup hooks, PATH, or Oysterun environment.
  return spawnSync(shell, ['--noprofile', '--norc', '-eu', '-c', script], {
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }, encoding: 'utf8',
  });
}
for (const flags of [[], ['--update-required'], ['--repair-required'], ['--package-changed']]) {
  test(`actual onboarding command preserves argv with ${flags.length ? flags[0] : 'empty mode (reinstall/no-op)'}`, () => {
    const result = run(`
config_dir='/isolated/config with spaces'
node_bin='/isolated/node'
onboard_cli_module='/isolated/driver with spaces.mjs'
selected_channel=beta
onboard_mode=(${flags.join(' ')})
${commandLine}
printf '%s\\0' "\${onboard_command[@]}"
`);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.split('\0').slice(0, -1), [
      'env', 'OYSTERUN_CONFIG_DIR=/isolated/config with spaces', '/isolated/node',
      '/isolated/driver with spaces.mjs', 'onboard', '--channel', 'beta', ...flags,
    ]);
  });
}
for (const path of ['', '/usr/bin:/bin', '/directory with spaces:/opt/homebrew/bin']) {
  test(`actual launcher PATH iteration handles ${JSON.stringify(path)}`, () => {
    const result = run(`
inherited_path='${path}'
IFS=':' read -r -a inherited_path_parts <<< "$inherited_path"
${pathLoop}
  printf '%s\\0' "$candidate_dir"
done
`);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.split('\0').slice(0, -1), path ? path.split(':') : []);
  });
}
