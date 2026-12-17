import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { transformSync } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const policyPath = join(root, 'src/oysterun/device/OysterunDevicePolicy.ts');
const policySource = readFileSync(policyPath, 'utf8');
const compiled = transformSync(policySource, { loader: 'ts', format: 'esm', target: 'es2022' }).code;
const policy = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

assert.equal(policy.getOysterunLayoutTier(599, 900), 'phone');
assert.equal(policy.getOysterunLayoutTier(600, 900), 'tablet');
assert.equal(policy.getOysterunLayoutTier(924, 900), 'tablet');
assert.equal(policy.getOysterunLayoutTier(925, 900), 'desktop');
assert.equal(policy.getOysterunLayoutTier(1200, 479), 'phone');
assert.equal(policy.getOysterunLayoutTier(1200, 480), 'desktop');
// P770: dedicated pinned-sidebar threshold (660px, height > 479px) and responsive pinned width (300px vs 360px).
assert.equal(policy.OYSTERUN_PINNED_SIDEBAR_MIN_WIDTH, 660);
assert.equal(policy.OYSTERUN_DESKTOP_MIN_WIDTH, 925);
assert.equal(policy.isOysterunPinnedSidebarLayout(466, 678), false);
assert.equal(policy.isOysterunPinnedSidebarLayout(599, 900), false);
assert.equal(policy.isOysterunPinnedSidebarLayout(659, 900), false);
assert.equal(policy.isOysterunPinnedSidebarLayout(660, 479), false);
assert.equal(policy.isOysterunPinnedSidebarLayout(660, 480), true);
assert.equal(policy.isOysterunPinnedSidebarLayout(660, 900), true);
assert.equal(policy.isOysterunPinnedSidebarLayout(669, 951), true);
assert.equal(policy.isOysterunPinnedSidebarLayout(744, 1133), true);
assert.equal(policy.isOysterunPinnedSidebarLayout(791, 820), true);
assert.equal(policy.isOysterunPinnedSidebarLayout(924, 900), true);
assert.equal(policy.isOysterunPinnedSidebarLayout(925, 900), true);
assert.equal(policy.isOysterunPinnedSidebarLayout(951, 669), true);
assert.equal(policy.isOysterunPinnedSidebarLayout(1280, 860), true);
assert.equal(policy.getOysterunPinnedSidebarWidth(659, 900), null);
assert.equal(policy.getOysterunPinnedSidebarWidth(660, 479), null);
assert.equal(policy.getOysterunPinnedSidebarWidth(660, 900), 300);
assert.equal(policy.getOysterunPinnedSidebarWidth(669, 951), 300);
assert.equal(policy.getOysterunPinnedSidebarWidth(744, 1133), 300);
assert.equal(policy.getOysterunPinnedSidebarWidth(924, 900), 300);
assert.equal(policy.getOysterunPinnedSidebarWidth(925, 900), 360);
assert.equal(policy.getOysterunPinnedSidebarWidth(951, 669), 360);
assert.equal(policy.getOysterunPinnedSidebarWidth(1280, 860), 360);
assert.equal(policy.isOysterunTouchPlatformValue({ userAgent: 'iPad', platform: 'MacIntel', maxTouchPoints: 5 }), true);
assert.equal(policy.isOysterunTouchPlatformValue({ userAgent: 'Desktop', platform: 'MacIntel', maxTouchPoints: 0 }), false);
assert.equal(policy.isOysterunTouchPlatformValue({ userAgent: 'Windows', platform: 'Win32', maxTouchPoints: 10, primaryPointerCoarse: true }), true);
assert.equal(policy.isOysterunTouchPlatformValue({ userAgent: 'Windows', platform: 'Win32', maxTouchPoints: 10, primaryPointerCoarse: false }), false);
assert.equal(policy.isMouseContextMenuEventValue('mouse', 'touch'), true);
assert.equal(policy.isMouseContextMenuEventValue('touch', 'touch'), false);
assert.equal(policy.isMouseContextMenuEventValue(undefined, 'touch', true), true);

// P775: only the Android App takes over a Chat message link's drag/context menu.
const messageSource = readFileSync(join(root, 'src/app/features/room/message/Message.tsx'), 'utf8');
assert.match(messageSource, /routeCChatShell && isOysterunAndroidApp\(\) && target instanceof Element/);
assert.match(messageSource, /closest<HTMLAnchorElement>\('\[data-oysterun-selectable-message-content\] a\[href\]'\)/);
assert.match(messageSource, /if \(getAndroidMessageLink\(evt.target\)\) evt.preventDefault\(\)/);
assert.match(messageSource, /const link = getAndroidMessageLink\(evt.target\);\s*if \(link\) \{\s*evt.preventDefault\(\);\s*setLinkToCopy\(link.href\);\s*setMenuAnchor/);
assert.match(messageSource, /writeOysterunRouteCMessageTextToClipboard\(linkToCopy, \{ copyRoot \}\)[\s\S]*?>Copy link<\/Text>/);
assert.doesNotMatch(messageSource, /onClickCapture=.*getAndroidMessageLink/);

const screenSource = readFileSync(join(root, 'src/app/hooks/useScreenSize.ts'), 'utf8');
assert.match(screenSource, /getOysterunLayoutTier\(width, height\)/);
const terminalSource = readFileSync(join(root, 'src/oysterun/surfaces/terminal/TerminalSurface.tsx'), 'utf8');
assert.match(terminalSource, /const \[touch\] = useState\(isOysterunTouchPlatform\)/);
assert.match(terminalSource, /\{touch && terminal && !failureVisible && \(\s*<div className=\{`terminal-keys-wrap/);
const composerSource = readFileSync(join(root, 'src/oysterun/OysterunComposerInputPolicy.ts'), 'utf8');
// P598 item 12: the Android App follows the same physical-keyboard rule as the iOS App.
assert.match(composerSource, /if \(isOysterunNativeApp\(\)\) return !hardwareKeyboard/);
const nativeSource = readFileSync(join(root, 'ios/App/App/OysterunKeyboardPlugin.swift'), 'utf8');
assert.match(nativeSource, /isHardwareKeyboardInputExpected/);
assert.match(nativeSource, /GCKeyboard\.coalesced/);
assert.match(nativeSource, /handleFixedMoment\(_ notification: Notification\)[\s\S]*?DispatchQueue\.main\.async/);
assert.doesNotMatch(nativeSource, /Timer|asyncAfter/);
const runtimeSource = readFileSync(join(root, 'src/oysterun/device/OysterunDevice.ts'), 'utf8');
assert.match(runtimeSource, /matchMedia\('\(pointer: coarse\)'\)\.matches/);
assert.match(runtimeSource, /Keyboard\.status\(\)[\s\S]*?\.catch\(\(\) => undefined\)/, 'an old App without the plugin must silently keep the default');
// P492: one shared value and native listener for every composer; test-p492-app-return.mjs runs it.
assert.match(runtimeSource, /hardwareKeyboardSubscribers\.delete\(setHardwareKeyboard\)/, 'an unmounted composer stops receiving the shared value');
for (const relative of [
  '../web/src/styles.css',
  'src/oysterun/surfaces/search/OysterunMessageSearch.css',
  'src/oysterun/surfaces/scheduler/SchedulerSurface.tsx',
]) {
  const cssSource = readFileSync(join(root, relative), 'utf8');
  assert.doesNotMatch(cssSource, /max-width: (720|750)px|innerWidth <= 720/);
}
const schedulerSource = readFileSync(join(root, 'src/oysterun/surfaces/scheduler/SchedulerSurface.tsx'), 'utf8');
assert.match(schedulerSource, /getOysterunLayoutTier\(window\.innerWidth, window\.innerHeight\) === 'phone'/);
const legacyStyles = readFileSync(join(root, '../web/src/styles.css'), 'utf8');
assert.equal((legacyStyles.match(/@media \(min-width:600px\) and \(min-height:480px\)/g) ?? []).length >= 2, true);
assert.match(legacyStyles, /@media \(max-height:479px\)\{[\s\S]*?\.scheduler-picker-grabber\{display:none\}/);

const switcherStyles = readFileSync(join(root, 'src/oysterun/OysterunSessionSwitcher.css.ts'), 'utf8');
assert.match(switcherStyles, /'\(max-width: 924px\)':\s*\{\s*width: 300,/);
assert.match(switcherStyles, /'\(max-width: 924px\)':\s*\{\s*gridTemplateColumns: '300px minmax\(0, 1fr\)',/);

console.log('ok - P458 unified device and input policy');
