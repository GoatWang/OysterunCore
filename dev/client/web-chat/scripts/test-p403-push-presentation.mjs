// P403 D2: native unit test of the App's foreground push presentation
// decision (dev/client/web-chat/ios/App/App/OysterunPushPresentation.swift).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const webChat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = mkdtempSync(path.join(tmpdir(), 'p403-push-presentation-'));
try {
  const binary = path.join(out, 'push-presentation-test');
  execFileSync(
    '/usr/bin/xcrun',
    [
      'swiftc',
      '-module-cache-path',
      path.join(out, 'module-cache'),
      path.join(webChat, 'ios/App/App/OysterunPushPresentation.swift'),
      path.join(webChat, 'ios/tests/OysterunPushPresentationTest/main.swift'),
      '-o',
      binary,
    ],
    { stdio: 'inherit' }
  );
  execFileSync(binary, [], { stdio: 'inherit' });
} finally {
  rmSync(out, { recursive: true, force: true });
}
