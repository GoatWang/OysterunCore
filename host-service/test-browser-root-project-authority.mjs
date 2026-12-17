// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const read = (relativePath) =>
  readFileSync(join(hostServiceDir, relativePath), "utf8");

const server = read("server.mjs");
const migration = read("agent-config-migration.mjs");
const transcript = read("transcript-store.mjs");
const scheduler = read("portable-scheduler-definitions.mjs");
const browserIndex = read("browser-root-project-index.mjs");
const setupSurface = read("../dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx");
const profileSurface = read("../dev/client/web-chat/src/oysterun/surfaces/profile/ProfileSurface.tsx");
const websiteSurface = read("../dev/client/web-chat/src/oysterun/surfaces/standalone/WebsiteSurface.tsx");
const sharedConfigWriter = server.slice(
  server.indexOf("function applySharedConfigUpdates"),
  server.indexOf("function applyLocalConfigUpdates")
);

assert.equal(existsSync(join(hostServiceDir, "agent-registry.mjs")), false);
for (const identityField of [
  "project_id",
  "agent_id",
  "agent_folder",
  "cwd",
  "session_id",
  "session_name",
]) {
  assert.equal(
    sharedConfigWriter.includes(`"${identityField}"`),
    false,
    `canonical shared config writer retained identity field ${identityField}`
  );
}
for (const marker of [
  "getAgentFolder(",
  "setAgentFolder(",
  "updateAgentSession(",
  "readAgentRegistry(",
]) {
  assert.equal(server.includes(marker), false, `server retained ${marker}`);
  assert.equal(transcript.includes(marker), false, `transcript retained ${marker}`);
  assert.equal(migration.includes(marker), false, `migration retained ${marker}`);
}

assert.match(server, /browserRootProjectIndex\.resolveProjectFolder/);
assert.match(server, /function resolveSessionWebsiteProject\(session\)/);
assert.doesNotMatch(
  server,
  /project\.project_id\s*!==\s*(?:agentId|session\?\.agentId)/,
  "Website authority must not compare project_id with Session agent_id"
);
assert.match(
  server,
  /function persistBrowserRootWebsiteSettings\(\{/,
  "Website mutations must have one Browser Root owner"
);
assert.match(
  server,
  /const websiteMutation = hasWebsiteRequest\s*\? persistBrowserRootWebsiteSettings\(\{/,
  "Session Profile must delegate Website fields to the Browser Root owner"
);
assert.match(server, /function assertWebsiteConfigPersisted\(/);
assert.match(
  server,
  /assertWebsiteConfigPersisted\(folder, \{/,
  "Website Save must read back the Browser Root config before reporting success"
);
assert.match(
  server,
  /if \(hasSessionFolderConfigRequest\) \{\s*persistAgentConfigUpdates\(\s*session\.cwd,\s*\{/,
  "non-Website Session Profile fields must remain bound to the selected session folder"
);
assert.match(server, /const splitConfig = splitWebsiteConfigUpdates\(normalizedConfigPayload\)/);
assert.match(
  server,
  /websiteMutation = persistBrowserRootWebsiteSettings\(\{\s*projectId: buildFolderWebsiteMetadataForClaims\(folder\)\.project_id/,
  "Session Setup config persistence must delegate Website fields to Browser Root"
);
assert.equal(
  (server.match(/persistBrowserRootWebsiteSettings\(\{/g) || []).length >= 5,
  true,
  "Profile, Setup config, and P86 must share Website mutation ownership"
);
for (const route of [
  'path === "/session/start"',
  'path === "/session/resume"',
]) {
  const routeStart = server.indexOf(route);
  const nextRoute = server.indexOf("// ──", routeStart + route.length);
  const routeSource = server.slice(
    routeStart,
    nextRoute > routeStart ? nextRoute : undefined
  );
  assert.notEqual(routeStart, -1, `missing lifecycle route ${route}`);
  assert.doesNotMatch(
    routeSource,
    /persistBrowserRootWebsiteSettings\(/,
    `${route} must not own Browser Root Website mutation`
  );
}
assert.match(
  server,
  /browserRootProjectIndex\.resolveWebsiteProjectForFolder\(\s*sessionFolder/
);
assert.match(
  server,
  /const entryPath = normalizedProjectId\s+\? buildAgentSiteBasePath\(normalizedProjectId\)\s+: null;/,
  "unresolved Session Website metadata must not emit a synthetic /sites/null/ route"
);
assert.doesNotMatch(`${setupSurface}\n${profileSurface}`, /projectAgentId|websiteAgentId/);
assert.match(setupSurface, /folderConfig\?\.websiteEligible !== true/);
assert.match(server, /session_folder_outside_browser_root/);
assert.match(setupSurface, /Website is available only for agents in the Browser Root\./);
assert.match(
  setupSurface,
  /className="field-hint field-warning"/,
  "outside-Browser-Root Website guidance must use the warning color"
);
assert.doesNotMatch(
  setupSurface.slice(setupSurface.indexOf("const payload:"), setupSurface.indexOf("try {", setupSurface.indexOf("const payload:"))),
  /web_enabled|web_access|web_password/,
  "Session lifecycle payload must not include Website mutation fields"
);
for (const retiredMarker of [
  "websiteAccessOverride",
  "websiteEnabledOverride",
  "applySessionWebsiteAccessRequest",
  "ensureRequestedWebsiteScaffoldBeforeSession",
  "requireRuntimeWebsiteFolderMatchesSession",
  "live_session_access_override",
  "live_session_enabled_override",
]) {
  assert.equal(server.includes(retiredMarker), false, `server retained ${retiredMarker}`);
}
assert.equal(
  server.includes("mkdirSync(layers.sitePath, { recursive: true })"),
  false,
  "generic config persistence must not create a Website site directory"
);
const websiteResolverStart = server.indexOf(
  "function resolveP86WebsiteAgentFolder"
);
const websiteResolverEnd = server.indexOf(
  "function resolveAgentOperationFolder",
  websiteResolverStart
);
const websiteResolver = server.slice(websiteResolverStart, websiteResolverEnd);
assert.match(websiteResolver, /browserRootProjectIndex\.resolveProjectFolder/);
assert.match(
  websiteResolver,
  /browserRootProjectIndex\.resolveWebsiteProjectForFolder/,
  "P86 Website status/url must accept an initializable Browser Root direct child when an exact folder is supplied"
);
assert.match(
  server,
  /function resolveP86WebsiteAgentFolderFromSearchParams[\s\S]*searchParams\?\.get\("agent_folder"\)[\s\S]*resolveP86WebsiteAgentFolder\([\s\S]*agent_folder: requestedFolder/,
  "P86 Website status/url query must route the exact folder through Browser Root Website authority"
);
assert.match(
  server,
  /req\.method === "GET" && path === "\/website\/status"[\s\S]*resolveP86WebsiteAgentFolderFromSearchParams\([\s\S]*url\.searchParams/,
  "GET /website/status must consume the CLI agent_folder query for an initializable direct child"
);
assert.doesNotMatch(
  websiteResolver,
  /runtimeSessionFolder|runtimeSession\.cwd/,
  "in-session Website CLI must not substitute an outside-root session folder"
);
// P690: one explanation page (website-error-page.mjs) replaced the text helpers.
assert.match(
  server,
  /function respondWebsiteError\(res, status, reason/,
  "unknown Website routes must use a friendly 404 helper"
);
assert.match(
  server,
  /return \{ error: "invalid project id" \};/,
  "malformed Website route identities must not leak parser exceptions"
);
assert.match(
  server,
  /return respondWebsiteError\(res, 404, "unknown_project", \{/,
  "unknown Website project ids must not return internal AgentFolder text"
);
assert.match(
  server,
  /return respondWebsiteError\(res, 404, "page_not_found", \{/,
  "missing Website assets must not expose local filesystem paths"
);
assert.match(
  server,
  /resolvedFolder = agent_folder\s*\? realpathSync\(agent_folder\)\s*: browserRootProjectIndex\.resolveSessionStartFolder\(agent_id\)/,
  "Session start must accept an explicit outside-Browser-Root folder without a project collision gate"
);
assert.doesNotMatch(server, /resolveProjectFolder\(agent_id, \{\s*allowInvalid: false/);
assert.match(server, /listProjects\(\{ includeConflicts: false \}\)/);
assert.match(server, /sourceRecord\.agent_folder/);
assert.match(server, /setTranscriptSiteProjectFolderResolver/);
assert.match(transcript, /resolveIndexedProjectFolderForSite/);
assert.match(scheduler, /getProjectIndexGeneration/);
assert.match(scheduler, /portable_setup_snapshot/);
assert.match(scheduler, /getBrowserRootProjects/);
assert.match(scheduler, /delete schedule\.agent_id/);
assert.match(scheduler, /delete schedule\.project_id/);
assert.doesNotMatch(
  scheduler,
  /normalizeRequiredString\(input\.agent_id/,
  "portable Scheduler must not read persisted agent_id as authority"
);
assert.doesNotMatch(scheduler, /getKnownAgentFolders/);
assert.doesNotMatch(scheduler, /normalizeKnownFolderEntry/);
assert.doesNotMatch(scheduler, /cloned_first_discovery_disabled/);
assert.match(browserIndex, /removeObsoleteAgentRegistry/);
assert.doesNotMatch(
  browserIndex,
  /session-history|sessionHistory|getSessionHistory/,
  "Browser Root collision detection must not read Session history"
);
assert.match(server, /agent_catalog_page_entry/);
assert.match(server, /scheduler_page_entry/);
assert.match(
  server,
  /entry\.project_status !== "conflict" &&\s*entry\.website\?\.configured === true &&\s*entry\.website\?\.enabled === true/,
  "Web catalog must project enabled Websites only"
);
assert.match(server, /project_registration_issues/);
assert.match(server, /buildBrowserRootProjectRegistrationIssues/);
// P786 (P449 Q-B/C04): a project ID conflict is only the page-top notice; × suppresses the same conflict.
assert.doesNotMatch(websiteSurface, /data-oysterun-project-registration-issues/);
assert.match(websiteSurface, /showOysterunShellNotice\(registrationIssues, \{\s*error: true,\s*dedupeKey: registrationIssueKey,\s*suppressAfterDismiss: true,\s*\}\)/);
assert.match(websiteSurface, /formatProjectRegistrationIssues/);
assert.match(websiteSurface, /Rename one folder to create a unique project ID/);
assert.match(
  websiteSurface,
  /requestOysterunSessionSurface\('\/agents\/catalog\?refresh_browser_root=1'\)/,
  "React Website entry must refresh the Browser Root catalog like the legacy Website page",
);
assert.match(
  profileSurface,
  /Saved Website settings to \$\{configPath\}\./
);
assert.match(
  profileSurface,
  /Couldn't confirm that Website settings were saved\. Try again\./
);

const obsoleteRegistryReferences = [server, migration, transcript].filter((source) =>
  source.includes("agent-registry.json")
);
assert.equal(obsoleteRegistryReferences.length, 0);
assert.equal(
  (browserIndex.match(/agent-registry\.json/g) || []).length,
  1,
  "obsolete registry filename must appear only in bounded delete-only cleanup"
);

console.log("browser-root-project-authority: ok");
