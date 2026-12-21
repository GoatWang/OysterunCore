// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const server = read('./server.mjs');
const entry = read('../dev/client/web-chat/src/index.tsx');
const matrixEntry = read('../dev/client/web-chat/src/matrix-entry.tsx');
const router = read('../dev/client/web-chat/src/app/pages/Router.tsx');
const auth = read('../dev/client/web-chat/src/oysterun/OysterunHostAuthBoundary.tsx');
const sessions = read('../dev/client/web-chat/src/oysterun/surfaces/sessions/SessionsSurface.tsx');
const setup = read('../dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx');
const scheduler = read('../dev/client/web-chat/src/oysterun/surfaces/scheduler/SchedulerSurface.tsx');
const usage = read('../dev/client/web-chat/src/oysterun/surfaces/usage/UsageSurface.tsx');
const sharedFrame = read('../dev/client/web-chat/src/oysterun/surfaces/shared/SharedHostFrame.tsx');
const folder = read(
  '../dev/client/web-chat/src/oysterun/surfaces/sessions/FolderSessionsSurface.tsx'
);
const voice = read(
  '../dev/client/web-chat/src/oysterun/surfaces/settings/VoiceInputUsageSurface.tsx'
);
const hostPreferences = read(
  '../dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx'
);
const webChrome = read(
  '../dev/client/web-chat/src/oysterun/surfaces/standalone/OriginalStandaloneChrome.tsx'
);
const mail = read('../dev/client/web-chat/src/oysterun/surfaces/mail/MailSurface.tsx');
const functionBlock = read('../dev/client/web-chat/src/oysterun/OysterunSidebarFunctionBlock.tsx');
const sessionSwitcher = read(
  '../dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx'
);
const staleNotice = read(
  '../dev/client/web-chat/src/oysterun/OysterunStaleSessionNotice.ts'
);

test('P289-B Host serves one React document for every /app/* path', () => {
  assert.match(server, /path\.startsWith\("\/app\/"\)[\s\S]*?serveWebChatAppDocument\(req, res\)/);
  const appDispatch = server.slice(
    server.indexOf('// Every product route uses one React document.'),
    server.indexOf('// ── GET /.well-known/matrix/client')
  );
  assert.doesNotMatch(appDispatch, /serveDashboardHtml/);
  // P681: index.tsx -> the sign-in entry (auth-entry.tsx), which renders the one React tree with the app body
  // (matrix-entry.tsx) inside the sign-in check.
  assert.match(entry, /import\('\.\/auth-entry'\)/);
  assert.doesNotMatch(entry, /sharedHostPath|createRoot/);
  const authEntry = read('../dev/client/web-chat/src/auth-entry.tsx');
  assert.match(authEntry, /import\('\.\/matrix-entry'\)/);
  assert.match(authEntry, /<OysterunHostAuthBoundary>/);
  assert.doesNotMatch(matrixEntry, /createRoot/);
});

test('P289-B React owns password login, exact return URL, and stale Session fallback', () => {
  assert.match(auth, /fetch\('\/auth\/status'/);
  assert.match(auth, /fetch\('\/auth\/login'/);
  assert.match(auth, /localStorage\.setItem\('oysterun_token'/);
  assert.match(auth, /queueOysterunStaleSessionNotice\(\)/);
  assert.match(auth, /window\.dispatchEvent\(new PopStateEvent\('popstate'\)\)/);
  assert.match(staleNotice, /oysterun_pending_stale_session_notice/);
  assert.match(staleNotice, /This session is no longer live\. Use Resume from history to continue\./);
  // Strict navigation inventory (aligned with test-p270-auth-recovery.mjs): ONLY the P827 Cloud account-login
  // redirect and the narrowly scoped P849/Case-1 Managed Web revocation exit to trusted Cloud My Hosts.
  // Password login, return paths, local/direct hosts, and regular expiry NEVER reload or redirect off-origin.
  assert.doesNotMatch(auth, /window\.location\.reload\s*\(/);
  assert.deepEqual(
    auth.match(/window\.location\.(?:assign|replace)\([^)]*\)/g) || [],
    [
      'window.location.replace(targetUrl)',
      'window.location.assign(payload.login_url)',
    ]
  );
  const revocationRedirectMatch = auth.match(
    /function redirectManagedWebToTrustedMyHostsAfterRevocation\([^)]*\): boolean \{[\s\S]*?\n\}/
  );
  assert.ok(
    revocationRedirectMatch,
    'redirectManagedWebToTrustedMyHostsAfterRevocation helper must exist'
  );
  assert.match(revocationRedirectMatch[0], /if \(isOysterunCapacitorAppRuntime\(\)\) return false;/);
  assert.match(revocationRedirectMatch[0], /const targetUrl = resolveTrustedWebMyHostsExitUrl\(\{ code \}\);/);
  assert.match(revocationRedirectMatch[0], /if \(!targetUrl\) return false;/);
  assert.match(revocationRedirectMatch[0], /window\.location\.replace\(targetUrl\);/);
  assert.equal(
    (auth.match(/redirectManagedWebToTrustedMyHostsAfterRevocation\(/g) || []).length,
    4,
    'redirectManagedWebToTrustedMyHostsAfterRevocation must only be defined once and called from the three remote_revoked paths'
  );
  assert.match(
    auth,
    /if \(reason === 'remote_revoked'\) \{[\s\S]*?if \(redirectManagedWebToTrustedMyHostsAfterRevocation\(code\)\) \{/
  );
  assert.match(
    auth,
    /result\.status === 'remote_revoked'\s*&&\s*redirectManagedWebToTrustedMyHostsAfterRevocation\(result\.code\)/
  );
  assert.match(
    auth,
    /isRemoteRevoked\s*&&\s*redirectManagedWebToTrustedMyHostsAfterRevocation\(decision\.code\)/
  );
  assert.match(auth, /data-oysterun-react-login="true"/);
});

test('P289-B Router owns aliases, proof pages, catch-all, and persistent Chat', () => {
  assert.match(router, /path="\/app\/sessions\/:sessionId"/);
  assert.match(router, /encodeURIComponent\(params\.sessionId \|\| ''\)\}\/chat/);
  assert.match(router, /path="\/app\/folder-sessions" element={<FolderSessionsSurface \/>}/);
  assert.match(router, /path="\/app\/host-preferences\/voice-input-usage"/);
  assert.match(router, /<Route path="\/app\/\*" element={<OysterunPageNotFound \/>} \/>/);
  // R1027-OW12: the mounted workspace is remembered across the Chat client's
  // Session-switch remount.
  assert.match(router, /oysterunChatWorkspaceMounted && location\.pathname\.startsWith\('\/app\/'\)/);
  assert.match(router, /data-oysterun-session-workspace-chat-mounted="true"/);
  assert.match(router, /<OysterunHostPageNotifications \/>/);
  // R1027-OW5: cold Host pages own the favicon dot until a Chat mounts.
  assert.equal((router.match(/<OysterunUnreadFavicon \/>/g) || []).length, 1);
});

test('P289 migrated Host pages are owned by React surfaces and a shared frame', () => {
  assert.match(sharedFrame, /styles\.css\?raw/);
  // R1027-OW6: nested under the shell class; WebKit ignores @scope for form controls.
  assert.match(sharedFrame, /\.oysterun-shared-host-shell \{\n\$\{sharedHostStyles\.rules\}/);
  assert.doesNotMatch(sharedFrame, /@scope \(/);
  assert.match(sessions, /data-oysterun-sessions-frontend="react"/); // P421: the Sessions entry
  assert.match(setup, /data-oysterun-session-setup-frontend="react"/);
  assert.match(scheduler, /export function SchedulerSurface/);
  assert.match(scheduler, /\/scheduler\/schedules/);
  assert.match(usage, /export function UsageSurface/);
  assert.match(usage, /\/usage\/plan-limits/);
  assert.match(hostPreferences, /useBlocker/);
  assert.match(hostPreferences, /UNSAVED_MESSAGE/);
  assert.match(hostPreferences, /beforeunload/);
  assert.match(router, /<OysterunHostPageNotifications \/>/);
});

test('P289-B Folder Sessions and Voice Input Usage are React proof pages', () => {
  assert.match(folder, /data-oysterun-folder-sessions-frontend="react"/);
  assert.match(folder, /\/dev\/folders\/validate/);
  // P817: Folder Sessions queries folder-specific retained history instead of /sessions/collection?view=all.
  assert.match(folder, /\/sessions\/history\?folder=/);
  assert.match(folder, /kind:\s*'history'/);
  assert.match(folder, /No previous Sessions in this folder\./);
  assert.match(
    folder,
    /source_session_id=\$\{encodeURIComponent\([\s\S]*?row\.session_id(?: \|\| '')?[\s\S]*?\)\}&resume=1/
  );
  assert.doesNotMatch(folder, /resume_session_id|duplicate_session_id/);
  assert.match(voice, /data-oysterun-voice-input-usage-frontend="react"/);
  assert.match(voice, /\/dev\/preferences\/voice-input\/usage/);
  assert.match(voice, /Requests not included in cost/);
  // beta.32 formatVoiceInputUsageCost: an absent cost renders US$0.000000.
  assert.match(voice, /`US\$\$\{\(Number\.isFinite\(normalized\) \? Math\.max\(0, normalized\) \/ 1_000_000_000 : 0\)\.toFixed\(6\)\}`/);
});

// P421: Web and Mail start with the sidebar toggle; the sidebar block and its
// header ☰ menu (Change Password, Logout) replace their menus and bottom tabs.
test('P289-B Web and Mail use the sidebar and navigation stays in-app', () => {
  for (const source of [webChrome, mail]) {
    assert.match(source, /<OysterunPageSidebarToggle \/>/);
    assert.doesNotMatch(source, /SHARED_HOST_MENU_ITEMS|bottom-nav/);
    assert.doesNotMatch(source, /Refresh Page/);
    assert.doesNotMatch(source, /window\.location\.(?:assign|reload)\(/);
  }
  assert.match(functionBlock, /SHARED_HOST_MENU_ITEMS/);
  assert.match(functionBlock, /logoutOysterunHost/);
  assert.doesNotMatch(functionBlock, /<a href=|window\.location\.assign/);
  assert.match(sessionSwitcher, /const navigate = useNavigate\(\)/);
  assert.match(sessionSwitcher, /navigate\(path\);/);
  assert.doesNotMatch(sessionSwitcher, /window\.location\.assign\(path\)/);
});
