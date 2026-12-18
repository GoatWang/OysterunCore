import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// P661 (proposal 20261123_15): the OysterunCoreBeta archive (Release Beta) is the
// TestFlight build, signed for production APNs and App Attest and Host-free
// (Owner decision A); Xcode Run (Debug Beta) stays development.
const ios = new URL('../ios/', import.meta.url);
const read = (path) => readFileSync(new URL(path, ios), 'utf8');
const pbxproj = read('App/App.xcodeproj/project.pbxproj');

const xcconfigSettings = (name) => {
  const settings = {};
  for (const line of read(name).split('\n')) {
    const include = line.match(/^#include "(.+)"$/);
    if (include) Object.assign(settings, xcconfigSettings(include[1]));
    const setting = line.match(/^([A-Z_]+) = (.*)$/);
    if (setting) settings[setting[1]] = setting[2].trim();
  }
  return settings;
};

const appTargetConfigurationBase = (configuration) => {
  const blocks = [...pbxproj.matchAll(/\/\* (.+?) \*\/ = \{\n\t\t\tisa = XCBuildConfiguration;\n\t\t\tbaseConfigurationReference = [0-9A-F]+ \/\* (.+?) \*\/;\n\t\t\tbuildSettings = \{([\s\S]*?)\n\t\t\t\};/g)]
    .filter((match) => match[1] === configuration && match[3].includes('CODE_SIGN_ENTITLEMENTS = App/App.entitlements;'));
  assert.equal(blocks.length, 1, `one App target ${configuration} configuration`);
  return blocks[0][2];
};

test('Release Beta archives with production APNs and App Attest', () => {
  assert.equal(appTargetConfigurationBase('Release Beta'), 'beta-testflight.xcconfig');
  const settings = xcconfigSettings('beta-testflight.xcconfig');
  assert.equal(settings.OYSTERUN_CAPACITOR_APP_ID, 'com.example.oysteruncore.beta');
  assert.equal(settings.OYSTERUN_APS_ENVIRONMENT, 'production');
  assert.equal(settings.OYSTERUN_APP_ATTEST_ENVIRONMENT, 'production');
});

test('Debug Beta (Xcode Run) stays development', () => {
  assert.equal(appTargetConfigurationBase('Debug Beta'), 'beta.xcconfig');
  const settings = xcconfigSettings('beta.xcconfig');
  assert.equal(settings.OYSTERUN_APS_ENVIRONMENT, 'development');
  assert.equal(settings.OYSTERUN_APP_ATTEST_ENVIRONMENT, 'development');
});

test('the App reports its signed APNs environment to the web layer', () => {
  assert.match(
    read('App/App/Info.plist'),
    /<key>OysterunAPSEnvironment<\/key>\s*<string>\$\(OYSTERUN_APS_ENVIRONMENT\)<\/string>/
  );
  assert.match(read('App/App/OysterunAppAttestPlugin.swift'), /jsName = "OysterunAppBuild"/);
  assert.match(read('App/App/MainViewController.swift'), /registerPluginInstance\(OysterunAppBuildPlugin\(\)\)/);
});

test('the Release Beta build phase requires the Host-free bundle', () => {
  assert.match(pbxproj, /\\"\$\{CONFIGURATION\}\\" == \\"Release Beta\\" \]\]; then\\n {2}\\"\$\{NODE_BIN\}\\" [^\n]*--require-empty-default/);
});

test('P839 Release xcconfig uses production APNs/App Attest and all 4 xcconfigs include sync + local overrides', () => {
  assert.equal(appTargetConfigurationBase('Release'), 'release.xcconfig');
  const releaseSettings = xcconfigSettings('release.xcconfig');
  assert.equal(releaseSettings.OYSTERUN_APS_ENVIRONMENT, 'production');
  assert.equal(releaseSettings.OYSTERUN_APP_ATTEST_ENVIRONMENT, 'production');
  for (const name of ['debug.xcconfig', 'beta.xcconfig', 'beta-testflight.xcconfig', 'release.xcconfig']) {
    const content = read(name);
    assert.match(content, /^#include\? "oysterun\.sync\.xcconfig"$/m, `${name} must include oysterun.sync.xcconfig`);
    assert.match(content, /^#include\? "oysterun\.local\.xcconfig"$/m, `${name} must include oysterun.local.xcconfig`);
  }
  assert.match(read('oysterun.local.xcconfig.example'), /^OYSTERUN_DEVELOPMENT_TEAM\s*=/m);
  assert.match(
    read('App/App/Info.plist'),
    /<key>OysterunAppTeamId<\/key>\s*<string>\$\(OYSTERUN_DEVELOPMENT_TEAM\)<\/string>/
  );
  assert.match(read('App/App/OysterunAppAttestPlugin.swift'), /payload\["teamId"\] = teamId/);
});
