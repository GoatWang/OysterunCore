// P670: the Machine tab shows a Disk card under CPU and Memory: the internal disk, each external disk, and
// Oysterun's own data; a bar turns to the warning colour below 10% free. No new button or setting.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/oysterun/surfaces/usage/MachineStats.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../web/src/styles.css', import.meta.url), 'utf8');
assert.match(source, /<div className="machine-cards"><CpuCard sample=\{sample\} \/><MemoryCard sample=\{sample\} \/><DiskCard disk=\{sample\.disk\} \/><\/div>/);
assert.match(source, /export const DISK_LOW_FREE_RATIO = 0\.1;/);
assert.match(source, /const low = volume\.available < volume\.total \* DISK_LOW_FREE_RATIO;/);
assert.match(source, /className=\{low \? 'machine-seg-disk-low' : 'machine-seg-disk'\}/);
assert.match(source, /<VolumeRow volume=\{disk\.internal\}/);
assert.match(source, /disk\.external\.map\(\(volume\) => <VolumeRow key=\{volume\.path\}/);
assert.match(source, /Oysterun data/);
assert.match(source, /Disk usage could not be read \(\{disk\.error\}\)/, 'a read failure is shown, not other numbers');
const card = source.slice(source.indexOf('function DiskCard'), source.indexOf('function Label'));
assert.doesNotMatch(card, /<button/, 'no new button');
assert.match(css, /\.machine-disk-card\{grid-column:1\/-1\}/);
assert.match(css, /\.machine-seg-disk-low\{background:#c2412d\}/);
// Decimal units like Finder: 994,662,584,320 B is 994.7 GB, not 926.4 GB.
const fn = source.slice(source.indexOf('export const diskBytes'), source.indexOf('function VolumeRow'));
assert.match(fn, /\[1e12, 'TB', 2\], \[1e9, 'GB', 1\]/);
assert.doesNotMatch(source.slice(source.indexOf('function VolumeRow'), source.indexOf('function Label')), /\bbytes\(/, 'the Disk card uses decimal units only');
// The formatter itself.
const ctx = {};
const vm = await import('node:vm');
const ts = (await import('typescript')).default;
vm.runInNewContext(ts.transpileModule(`${fn.replace('export const', 'const')}\nglobalThis.diskBytes = diskBytes;`, {}).outputText, ctx);
assert.equal(ctx.diskBytes(994662584320), '994.7 GB');
assert.equal(ctx.diskBytes(2000155533312), '2.00 TB');
assert.equal(ctx.diskBytes(24645632), '24.6 MB');
assert.equal(ctx.diskBytes(512), '512 B');
// The 10% rule itself (Owner design item 5): evaluate the card's own expression.
const lowExpr = /const low = (volume\.available < volume\.total \* DISK_LOW_FREE_RATIO);/.exec(source)[1];
const isLow = (available, total) => vm.runInNewContext(lowExpr, { volume: { available, total }, DISK_LOW_FREE_RATIO: 0.1 });
assert.equal(isLow(9, 100), true, '9% free: warning colour');
assert.equal(isLow(10, 100), false, 'exactly 10%: normal');
assert.equal(isLow(50, 100), false);
console.log('P670 disk card: ok');
