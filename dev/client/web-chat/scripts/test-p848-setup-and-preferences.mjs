#!/usr/bin/env node
import "../../../../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const webChatRoot = resolve(__dirname, "..");

const readSrc = (rel) => readFileSync(join(webChatRoot, "src", rel), "utf8");

// 1. /app/setup surface contract: 4 questions, default-ON telemetry (Override 2),
// Step 2 localhost ZERO QR, Step 2A download QR + Back/Skip ZERO Step 2B QR.
const setupSrc = readSrc("oysterun/surfaces/setup/OysterunSetupSurface.tsx");
assert.match(setupSrc, /useState\(true\)/, "Step 1 telemetry toggle must default ON (Override 2)");
assert.match(setupSrc, /setup-display-name/, "Step 1 must include Host name field");
assert.match(setupSrc, /setup-browse-root/, "Step 1 must include Default project browse root field");
assert.match(setupSrc, /setup-password/, "Step 1 must include Host password field");
assert.match(setupSrc, /setup-telemetry-toggle/, "Step 1 must include Help improve Oysterun? toggle");
assert.match(setupSrc, /setup-choose-localhost-btn/, "Step 2 must include localhost choice");
assert.match(setupSrc, /https:\/\/oysterun\.com\/download/, "Step 2A must link to smart download URL");
assert.match(setupSrc, /setup-phone-back-btn/, "Step 2A must include Back button");
assert.match(setupSrc, /setup-phone-skip-btn/, "Step 2A must include Skip & Open Oysterun button");
assert.match(setupSrc, /\/auth\/bootstrap-token/, "Step 2B must use /auth/bootstrap-token when remote_ready");
assert.doesNotMatch(setupSrc, /\/dev\/login-qr/, "Step 2B must not call nonexistent /dev/login-qr");
assert.match(setupSrc, /public\/res\/oysterun\/avatars\/oysterun\.png/, "Setup header logo must import bundled oysterun.png asset");
assert.doesNotMatch(setupSrc, /\/static\/oysterun_logo_v5\.PNG/, "Setup header logo must not reference unserved /static/oysterun_logo_v5.PNG");

// 2. Router & AuthBoundary include /app/setup cleanly.
const routerSrc = readSrc("app/pages/Router.tsx");
assert.match(routerSrc, /path="\/app\/setup"/, "Router must register /app/setup");
const authBoundarySrc = readSrc("oysterun/OysterunHostAuthBoundary.tsx");
assert.match(
  authBoundarySrc,
  /import\s*\{[^}]*\bisOysterunNativeApp\b[^}]*\}\s*from\s*['"]\.\/device\/OysterunDevice['"]/,
  "AuthBoundary must import isOysterunNativeApp from ./device/OysterunDevice (prevents unauthenticated /app/setup ReferenceError)"
);
assert.match(authBoundarySrc, /\/setup\/status/, "AuthBoundary must check /setup/status for uninitialized /app/setup");
assert.match(authBoundarySrc, /setState\('setup'\)/, "AuthBoundary must allow uninitialized /app/setup without LoginScreen");

// 3. Single layered Host Preferences (2 groups, default expanded, Local only hiding, zero Stop Host on Web).
const hpSrc = readSrc("oysterun/surfaces/settings/HostPreferencesSurface.tsx");
assert.match(hpSrc, /group: 'host-management'/, "TOC must include Host Management group");
assert.match(hpSrc, /group: 'advanced-ai'/, "TOC must include Advanced & AI group");
assert.match(hpSrc, /label: 'Account & Remote'/, "TOC must rename Account to Account & Remote");
assert.match(hpSrc, /label: 'Connection & QR'/, "TOC must rename Connection to Connection & QR");
assert.match(hpSrc, /label: 'Host Identity & Folder'/, "TOC must rename Host Identity to Host Identity & Folder");
assert.match(hpSrc, /tocUpdateSectionIds\.add\(HOST_PREFERENCES_UPDATE_SECTION_ID\)/, "TOC must show update dot on Host Update");
assert.match(hpSrc, /isLocalOnly/, "Host Preferences must conditionally hide remote-only rows in Local only");
assert.match(hpSrc, /host-connection-enable-remote-btn/, "Local only Connection & QR must show clickable Enable Remote Access");
assert.doesNotMatch(hpSrc, /Stop Oysterun Host|Stop Host/, "Web Host Preferences must NOT render a Stop Host button");

// 3b. P848 §2.3.1: 3-level Host Preferences TOC indentation (0 / 11 / 23px) at every width.
const sharedFrameSrc = readSrc("oysterun/surfaces/shared/SharedHostFrame.tsx");
const subIndentMatches = [...sharedFrameSrc.matchAll(/\.hp-toc-item-sub\s*\{\s*margin-left:\s*(\d+)px;/g)];
assert.ok(subIndentMatches.length >= 4, "SharedHostFrame must define .hp-toc-item-sub margin-left across breakpoints");
for (const m of subIndentMatches) {
  assert.equal(m[1], "23", `All .hp-toc-item-sub rules must keep 23px level-3 indent (got ${m[1]}px)`);
}

// 4. HostAccountSection supports Local only pill + clickable Enable Remote Access.
const accountSrc = readSrc("oysterun/surfaces/settings/HostAccountSection.tsx");
assert.match(accountSrc, /Account &amp; Remote|Account & Remote/, "Account section title must be Account & Remote");
assert.match(accountSrc, /Local only/, "Account section must render Local only state");
assert.match(accountSrc, /Enable Remote Access/, "Account section must offer clickable Enable Remote Access");

// 5. ManagedCustomAddress stays on localhost/LAN and emits P449 notice instead of redirecting to remote URL.
const customAddrSrc = readSrc("oysterun/surfaces/settings/ManagedCustomAddress.tsx");
assert.match(customAddrSrc, /isLocalOrLanBrowserOrigin/, "ManagedCustomAddress must detect localhost/LAN origins");
assert.match(customAddrSrc, /showOysterunShellNotice/, "ManagedCustomAddress must emit P449 shell notice on localhost/LAN");

// 6. Update reminder jumps directly to #host-preferences-update-section.
const updateRemSrc = readSrc("oysterun/OysterunUpdateReminder.tsx");
assert.match(updateRemSrc, /\/app\/settings#host-preferences-update-section/, "Update reminder must anchor to Host Update section");

// 7. SessionsSurface 3-state provider detection onboarding with Re-check (zero provider mutation)
// and single inline paragraph wrapper so "Re-check." never splits onto separate lines.
const sessionsSrc = readSrc("oysterun/surfaces/sessions/SessionsSurface.tsx");
assert.match(sessionsSrc, /\/provider-auth\/status\?provider=/, "SessionsSurface must query /provider-auth/status?provider=<id> for installed CLIs (P0-A)");
assert.match(sessionsSrc, /mergeProviderAuthStatus/, "SessionsSurface must use mergeProviderAuthStatus");
assert.match(sessionsSrc, /classifyProviderOnboarding/, "SessionsSurface must use classifyProviderOnboarding");
assert.match(sessionsSrc, /onboardingState[\s\S]*signed_out[\s\S]*missing/, "SessionsSurface must distinguish missing, signed_out, and ready providers");
assert.match(sessionsSrc, /Re-check/, "SessionsSurface must provide Re-check button");
assert.match(
  sessionsSrc,
  /<p style=\{\{\s*margin:\s*0\s*\}\}>[\s\S]*then click[\s\S]*<strong style=\{\{[^}]*display:\s*'inline'[^}]*\}\}>Re-check<\/strong>\.\s*<\/p>/,
  "0-CLI onboarding copy must keep 'then click Re-check.' inside one inline paragraph"
);

// 8. macOS menu bar icon script extracts monochrome cutout template alpha & ridge lines from white qlmanage canvas (S2 C1).
const macBuildScript = readFileSync(resolve(webChatRoot, "../../..", "tool_scripts/build_macos_desktop_app.sh"), "utf8");
assert.match(macBuildScript, /255 - sl/, "build_macos_desktop_app.sh must convert black-on-white silhouette luminance to alpha");
assert.match(macBuildScript, /lumGrid/, "build_macos_desktop_app.sh must compute full-color luminance grid for inner cavity cutout");
assert.match(macBuildScript, /Sobel luminance gradient/, "build_macos_desktop_app.sh must preserve crisp inner oyster ridge lines");
assert.match(macBuildScript, /isTemplate=true/, "build_macos_desktop_app.sh must preserve macOS template icon contract");
assert.doesNotMatch(macBuildScript, /ln -s[^\n]*\$\{RUNTIME_DIR\}\/bin\/npm/, "build_macos_desktop_app.sh must never symlink runtime/bin/npm");
assert.match(macBuildScript, /\$\{RUNTIME_DIR\}\/bin\/npm/, "build_macos_desktop_app.sh must forbid runtime/bin/npm");

// 9. macOS launcher treats exit 75 (EX_TEMPFAIL) as slow cold boot without false reinstall modal and auto-opens on periodic health poll.
const macMainSwift = readFileSync(resolve(webChatRoot, "../../..", "desktop/macos/OysterunHostApp/main.swift"), "utf8");
const termIdx = macMainSwift.indexOf("if finished.terminationStatus == 75");
assert.ok(termIdx > 0, "main.swift must handle exit code 75 (EX_TEMPFAIL) in terminationHandler");
const termBranch = macMainSwift.slice(termIdx, macMainSwift.indexOf("if finished.terminationStatus != 0", termIdx));
assert.doesNotMatch(termBranch, /reportRuntimeUnavailable/, "exit code 75 branch must NEVER trigger reportRuntimeUnavailable");
assert.match(termBranch, /self\.state\.runtimeUnavailable = false/, "exit code 75 branch must keep runtimeUnavailable=false");
assert.match(
  macMainSwift,
  /pollTimer = Timer\.scheduledTimer[\s\S]{0,220}openOnFirstReachable:\s*!self\.noAutoOpen && !self\.didAutoOpenBrowser/,
  "periodic health timer must keep auto-opening initial workspace once slow boot becomes reachable"
);

console.log("PASS test-p848-setup-and-preferences (all P848 Web UI + P0/UI/S0 regression checks)");
