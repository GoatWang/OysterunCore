import assert from 'node:assert/strict';
import fs from 'node:fs';
const sessions = fs.readFileSync(new URL('../src/oysterun/surfaces/sessions/SessionsSurface.tsx', import.meta.url), 'utf8');
const migrated = sessions.match(/const relativeTime = \(value: string \| null\): string => \{[\s\S]*?\n\};/)?.[0];
assert.ok(migrated);
const format = new Function(`${migrated.replace('(value: string | null): string', '(value)')}; return relativeTime;`)();
const now = new Date();
for (const hour of [0, 11, 12, 13, 23]) {
  const value = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 6).toISOString();
  const date = new Date(value);
  const period = date.getHours() >= 12 ? 'PM' : 'AM';
  assert.equal(format(value), `${period} ${date.getHours() % 12 || 12}:06`);
}
assert.equal(format(null), 'Not used yet');
assert.equal(format('invalid timestamp'), 'invalid timestamp');
const older = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 13, 6);
assert.equal(format(older.toISOString()), `${older.getMonth()+1}/${older.getDate()}`);
console.log('PASS React Sessions formatter: legacy prefix clock boundaries, prior-day, empty/invalid.');
