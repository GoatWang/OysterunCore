#!/usr/bin/env node
// Retained prefix entry for the unchanged old package's canonical CLI.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { readCompatibility } from './lifecycle-compatibility.mjs';
const bound = readCompatibility(join(dirname(fileURLToPath(import.meta.url)), 'descriptor.json'));
const d = bound.descriptor;
const child = spawnSync(d.node_realpath, [join(d.package_root, 'bin/oysterun.mjs'), ...process.argv.slice(2)], {
  env: { ...process.env, NODE_OPTIONS: d.preload }, stdio: 'inherit',
});
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
