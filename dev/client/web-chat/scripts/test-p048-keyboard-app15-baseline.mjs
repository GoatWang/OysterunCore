#!/usr/bin/env node

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appSourceRoot = resolve(webRoot, 'ios/App/App');
const geometrySourcePath = resolve(appSourceRoot, 'OysterunKeyboardGeometry.swift');
const coordinatorSourcePath = resolve(appSourceRoot, 'OysterunKeyboardFrameCoordinator.swift');
const mainViewControllerPath = resolve(appSourceRoot, 'MainViewController.swift');
const projectPath = resolve(webRoot, 'ios/App/App.xcodeproj/project.pbxproj');
const swiftPackagePath = resolve(webRoot, 'ios/App/CapApp-SPM/Package.swift');
const configGeneratorPath = resolve(webRoot, 'scripts/write-routec-capacitor-config.mjs');
const keyboardHelperPath = resolve(webRoot, 'src/oysterun/OysterunNativeKeyboard.ts');
const roomInputPath = resolve(webRoot, 'src/app/features/room/RoomInput.tsx');
const roomTimelinePath = resolve(webRoot, 'src/app/features/room/RoomTimeline.tsx');
const roomTimelineStylePath = resolve(webRoot, 'src/app/features/room/RoomTimeline.css.ts');
const appStylePath = resolve(webRoot, 'src/index.css');
const packagePath = resolve(webRoot, 'package.json');
const packageLockPath = resolve(webRoot, 'package-lock.json');

const mainViewControllerSource = readFileSync(mainViewControllerPath, 'utf8');
const projectSource = readFileSync(projectPath, 'utf8');
const swiftPackageSource = readFileSync(swiftPackagePath, 'utf8');
const configGeneratorSource = readFileSync(configGeneratorPath, 'utf8');
const roomInputSource = readFileSync(roomInputPath, 'utf8');
const roomTimelineSource = readFileSync(roomTimelinePath, 'utf8');
const roomTimelineStyleSource = readFileSync(roomTimelineStylePath, 'utf8');
const appStyleSource = readFileSync(appStylePath, 'utf8');
const packageSource = readFileSync(packagePath, 'utf8');
const packageLockSource = readFileSync(packageLockPath, 'utf8');

assert.doesNotMatch(configGeneratorSource, /\bKeyboard:\s*\{/);
assert.doesNotMatch(swiftPackageSource, /CapacitorKeyboard|@capacitor\/keyboard/);
assert.doesNotMatch(packageSource, /@capacitor\/keyboard/);
assert.doesNotMatch(packageLockSource, /@capacitor\/keyboard/);
assert.equal(existsSync(keyboardHelperPath), false);
assert.doesNotMatch(
  roomInputSource,
  /OysterunNativeKeyboard|prepareOysterunNativeKeyboard|hideOysterunNativeKeyboard/
);
assert.match(roomInputSource, /useOysterunVoiceInputCommittedFocus/);
assert.match(roomInputSource, /ReactEditor\.blur\(editor\)/);
assert.doesNotMatch(
  roomInputSource.slice(
    roomInputSource.indexOf('const finalizeVoiceInput'),
    roomInputSource.indexOf('const startVoiceInput')
  ),
  /requestAnimationFrame/
);
assert.doesNotMatch(mainViewControllerSource, /OysterunKeyboardFrameCoordinator/);
assert.doesNotMatch(mainViewControllerSource, /viewDidLayoutSubviews/);
assert.doesNotMatch(projectSource, /OysterunKeyboardGeometry\.swift/);
assert.doesNotMatch(projectSource, /OysterunKeyboardFrameCoordinator\.swift/);
assert.equal(existsSync(geometrySourcePath), false);
assert.equal(existsSync(coordinatorSourcePath), false);
assert.match(
  roomTimelineStyleSource,
  /export const TimelineScrollBoundary = style\(\{\s*overscrollBehaviorY: 'contain'/
);
assert.match(
  roomTimelineSource,
  /const routeCIOSScrollBoundaryContainmentEnabled =\s*routeCChatShell && isOysterunCapacitorIOSRuntime\(\)/
);
assert.match(
  roomTimelineSource,
  /routeCIOSScrollBoundaryContainmentEnabled \? css\.TimelineScrollBoundary : undefined/
);
assert.doesNotMatch(roomTimelineSource, /scrollEnabled|window\.scrollTo|document\.scroll/);
assert.doesNotMatch(appStyleSource, /position:\s*fixed/);
assert.doesNotMatch(configGeneratorSource, /scrollEnabled\s*:/);

process.stdout.write('P048 App 1.5 keyboard baseline source contract tests passed\n');
