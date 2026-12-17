// P587 (approved design: mail sent by a Session shows that Session's AI): `oysterun mail send` inside a Session posts
// /mail/send with that Session's live capability and no session_id; the Host records the sending Session and agent
// from the verified capability, never from the body, and refuses a body naming another Session. Dashboard and Scheduler
// sends keep their own rules.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { applyLiveSessionMailSender } from "./mail-session-attribution.mjs";
import { MailStore } from "./mail-store.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const session = { id: "session-codex-1", agentId: "p587-mailer" };
// What /mail/send builds for a non-Scheduler caller before attribution (buildDashboardMailCreateInputFromBody).
const baseInput = (body) => ({
  title: body.title,
  summary: body.summary || "",
  bodyFormat: "html",
  bodyHtml: "<p>body</p>",
  sourceType: "cli",
  sourceName: "Oysterun CLI",
  agentId: body.agent_id || "",
  sessionId: body.session_id || "",
  actorType: "runtime_capability",
  actorId: session.id,
});

test("a live Session's own send (no session_id in the body) is stored with that Session and agent", () => {
  const body = { title: "Own send", summary: "From the Session's CLI" };
  const input = applyLiveSessionMailSender(baseInput(body), body, session);
  assert.equal(input.sessionId, "session-codex-1");
  assert.equal(input.agentId, "p587-mailer");
  const configDir = mkdtempSync(join(tmpdir(), "p587-mail-sender-"));
  const store = new MailStore({ configDir });
  try {
    const { mail } = store.createMailItem(input);
    assert.equal(mail.session_id, "session-codex-1");
    assert.equal(mail.agent_id, "p587-mailer");
  } finally {
    store.close?.();
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("a body naming the same Session is accepted; another Session or agent is refused as a scope mismatch", () => {
  const same = { title: "Same", session_id: "session-codex-1", agent_id: "p587-mailer" };
  assert.equal(applyLiveSessionMailSender(baseInput(same), same, session).sessionId, "session-codex-1");
  for (const [body, field] of [
    [{ title: "Other", session_id: "session-other" }, "session_id"],
    [{ title: "Other agent", agent_id: "someone-else" }, "agent_id"],
  ]) {
    assert.throws(
      () => applyLiveSessionMailSender(baseInput(body), body, session),
      (error) => error.code === "mail_capability_scope_mismatch" && error.message === `${field} does not match capability grant`
    );
  }
  assert.throws(() => applyLiveSessionMailSender(baseInput({ title: "x" }), { title: "x" }, null), /sender is unknown/);
});

test("/mail/send applies the Session sender only for a live-Session capability; dashboard and Scheduler unchanged", () => {
  const server = readFileSync(join(here, "server.mjs"), "utf8");
  const start = server.indexOf('if (req.method === "POST" && path === "/mail/send") {');
  assert.ok(start > 0);
  const route = server.slice(start, server.indexOf("mailStore.createMailItem(", start));
  // Scheduler: grant-bound input (schedule, run and bound Session from the grant), as before.
  assert.match(route, /auth\.grant\?\.grant_kind === "scheduler_run"\s*\?\s*buildMailCreateInputFromBody\(body, auth\.grant\)/);
  // Dashboard: body-supplied fields, as before; only a live-Session capability is re-attributed.
  assert.match(route, /buildDashboardMailCreateInputFromBody\(\s*body,\s*actor\.actorId,\s*actor\.actorType\s*\)/);
  assert.match(
    route,
    /if \(auth\.mode === "runtime_capability" && auth\.grant\?\.grant_kind === "live_session"\) \{\s*createInput = applyLiveSessionMailSender\(createInput, body, auth\.actorSession\);/
  );
  // The mismatch error is answered by the existing Mail error mapping (403).
  assert.match(server, /if \(err\?\.code === "mail_capability_scope_mismatch"\) return 403;/);
});
