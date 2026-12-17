#!/usr/bin/env node

// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { planLimitFailure } from "./plan-limit-service.mjs";

const source = (relativePath) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");
const setup = source("../dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx");
const preferences = source("../dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx");
const usage = source("../dev/client/web-chat/src/oysterun/surfaces/usage/UsageSurface.tsx");
const scheduler = source("../dev/client/web-chat/src/oysterun/surfaces/scheduler/SchedulerSurface.tsx");
const sessions = source("../dev/client/web-chat/src/oysterun/surfaces/sessions/SessionsSurface.tsx");
const folderSessions = source("../dev/client/web-chat/src/oysterun/surfaces/sessions/FolderSessionsSurface.tsx");
const renderer = source("../dev/client/web-chat/src/oysterun/OysterunSemanticRenderer.tsx");
const server = source("./server.mjs");
const cli = source("./cli/product-cli.mjs");

test("P425 Setup and Preferences use installation state without deleting saved defaults", () => {
  assert.match(setup, /const availableProviders = providers\.filter\(\(entry\) => providerInstalled\(entry\)\)/);
  assert.match(setup, /resume && !providerInstalled\(entry\)/);
  assert.match(setup, /' \(not installed\)'/);
  assert.match(setup, /Installed: version/);
  assert.match(preferences, /Save to check this path\./);
  assert.match(preferences, /installation\?\.state === 'update_required'/);
  assert.match(preferences, /savedDefaultInstallation\?\.state === 'not_installed'/);
  assert.match(preferences, /\['not_found', 'invalid_configured_path'\]/);
  assert.match(preferences, /title="Grok Runtime Defaults"/);
  assert.doesNotMatch(preferences, /Authentication is provider-owned: run grok login/);
});

test("P425 Usage filters every provider surface and keeps old Grok usage visible", () => {
  assert.match(usage, /provider\.installation\.state === 'installed' \|\| provider\.installation\.state === 'update_required'/);
  assert.match(usage, /<PlanLimits data=\{plan\} now=\{now\} providers=\{visibleProviders\}/);
  assert.match(usage, /<UsageChart[^>]*providers=\{providers\}/);
  assert.match(usage, /providers\.map\(\(provider\) =>/);
  assert.match(usage, /Could not check providers\. Reopen this page to check again\./);
});

test("P425 login guidance is send-scoped, provider-specific, and has a friendly heading", () => {
  const startSlice = server.slice(
    server.indexOf('path === "/session/start"'),
    server.indexOf('path === "/session/send"')
  );
  const sendSlice = server.slice(
    server.indexOf('path === "/session/send"'),
    server.indexOf('path === "/session/terminal-command"')
  );
  const restartSlice = server.slice(
    server.indexOf('path === "/session/restart"'),
    server.indexOf('path === "/session/status"')
  );
  assert.doesNotMatch(startSlice, /writeProviderAuthRequiredChatMessage\(/);
  assert.match(sendSlice, /writeProviderAuthRequiredChatMessage\(\s*session,\s*providerDelivery\.message_id/);
  assert.doesNotMatch(restartSlice, /writeProviderAuthRequiredChatMessage\(/);
  assert.match(renderer, /semanticType === 'control\.outcome'/);
  assert.match(renderer, /semanticType === 'session_lifecycle'/);
  assert.match(renderer, /payload\.error_scope === 'provider_authentication'/);
  assert.match(renderer, /payload\.failure_classification === 'provider_session_authentication_failed'/);
  const reminderRender = renderer.slice(
    renderer.indexOf("} else if (isProviderAuthRequiredReminder(semanticType, payload))"),
    renderer.indexOf(
      "  } else {",
      renderer.indexOf("} else if (isProviderAuthRequiredReminder(semanticType, payload))")
    )
  );
  assert.match(reminderRender, /<strong>Login required<\/strong>/);
  assert.doesNotMatch(
    reminderRender,
    /<strong>\{semanticType\}<\/strong>|>session_lifecycle<|>control\.outcome</,
    "provider login reminders must not render an internal semantic code"
  );
});

test("P425 names providers consistently and never guesses an unknown provider as Claude", () => {
  assert.match(scheduler, /claude: 'Claude'/);
  assert.match(scheduler, /xai: 'Grok'/);
  assert.match(scheduler, /PROVIDER_LABELS\[providerId\] \|\| providerId/);
  assert.doesNotMatch(scheduler, /Grok \(xAI\)/);
  assert.match(sessions, /: runtime \|\| 'Provider'/);
  assert.doesNotMatch(folderSessions, /row\.runtime \|\| 'claude'/);
});

test("P425 quota and CLI errors preserve the accepted reason boundaries", () => {
  assert.equal(planLimitFailure({ code: "auth_required" }).reason, "authentication_required");
  assert.equal(planLimitFailure({ code: 403, message: "forbidden credential" }).reason, "provider_query_failed");
  assert.match(cli, /"provider_error_message"/);
  assert.match(cli, /provider_startup_reason=/);
  assert.match(server, /err\.statusCode \|\| 503/);
});
