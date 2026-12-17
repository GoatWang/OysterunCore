import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
const chat = createRequire(new URL('../../package.json', import.meta.url));
const host = createRequire(new URL('../../../../../host-service/package.json', import.meta.url));
assert.equal(process.version, 'v22.23.2');
assert.equal(realpathSync(process.execPath), '/opt/homebrew/Cellar/node@22/22.23.2_1/bin/node');
const Database = host('better-sqlite3');
const db = new Database(':memory:');
assert.equal(db.prepare('select 1 as n').get().n, 1);
db.close();
for (const dep of [
  'slate',
  'slate-react',
  'slate-history',
  'jsdom',
  'typescript',
  'esbuild',
  'react',
  'react-dom',
])
  chat.resolve(dep);
console.log(
  JSON.stringify({
    node: process.version,
    execPath: process.execPath,
    realpath: realpathSync(process.execPath),
    abi: process.versions.modules,
    sqlite: 'private :memory: query PASS',
    chat_dependencies: 'resolved',
    runtime: false,
  })
);
