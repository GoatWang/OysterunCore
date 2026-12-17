import ts from 'typescript';
import { execFileSync } from 'node:child_process';
import { dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const repo = resolve(root, '../../..');
const configPath = resolve(root, 'tsconfig.json');
const config = ts.readConfigFile(configPath, ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
const files = new Set(
  execFileSync(
    'git',
    [
      'ls-tree',
      '-r',
      '--name-only',
      'ee1bfbac5b3946ae248437a9f49a89446ae102e6',
      '--',
      'dev/client/web-chat',
    ],
    { cwd: repo, encoding: 'utf8' }
  )
    .trim()
    .split('\n')
);
const cache = new Map();
function run(before) {
  const host = ts.createCompilerHost(parsed.options);
  const original = host.readFile;
  host.readFile = (path) => {
    const rel = relative(repo, path);
    if (before && files.has(rel) && !rel.startsWith('../')) {
      if (!cache.has(rel))
        cache.set(
          rel,
          execFileSync('git', ['show', `ee1bfbac5:${rel}`], { cwd: repo, encoding: 'utf8' })
        );
      return cache.get(rel);
    }
    return original(path);
  };
  const roots = before
    ? parsed.fileNames.filter((path) => files.has(relative(repo, path)))
    : parsed.fileNames;
  const program = ts.createProgram(roots, parsed.options, host);
  return ts
    .getPreEmitDiagnostics(program)
    .map((d) => ({
      file: d.file ? relative(root, d.file.fileName) : '',
      code: d.code,
      message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
    }));
}
const before = run(true),
  after = run(false);
const counts = (rows) => {
  const map = new Map();
  for (const row of rows) {
    const key = JSON.stringify(row);
    map.set(key, (map.get(key) || 0) + 1);
  }
  return map;
};
const old = counts(before),
  now = counts(after);
const introduced = [...now].flatMap(([key, count]) =>
  Array.from({ length: Math.max(0, count - (old.get(key) || 0)) }, () => JSON.parse(key))
);
const result = {
  base: 'ee1bfbac5b3946ae248437a9f49a89446ae102e6',
  baseline: before.length,
  candidate: after.length,
  introduced,
  before,
  after,
};
writeFileSync(process.argv[2], JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ baseline: before.length, candidate: after.length, introduced }));
process.exitCode = introduced.length ? 1 : 0;
