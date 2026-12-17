// P303: compile the shipped OysterunVoiceDraftFolder.swift with the native regression and run it on real files.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const source = join(here, '../ios/App/App/OysterunVoiceDraftFolder.swift');
const tests = join(here, 'p303-voice-draft-folder-tests.swift');
const work = mkdtempSync(join(tmpdir(), 'p303-voice-draft-'));
try {
  const binary = join(work, 'p303-voice-draft-folder-tests');
  // Top-level test code must live in main.swift when compiled with another file.
  copyFileSync(tests, join(work, 'main.swift'));
  execFileSync('/usr/bin/xcrun', ['swiftc', '-O', '-o', binary, source, join(work, 'main.swift')], { stdio: 'inherit' });
  mkdirSync(join(work, 'fixture'));
  execFileSync(binary, [join(work, 'fixture')], { stdio: 'inherit' });
} finally {
  rmSync(work, { recursive: true, force: true });
}
