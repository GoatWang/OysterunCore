// P452: production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { FETCH_ROUTE } from "./cli-test-route.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  BUG_REPORT_AFFECTED_SURFACES,
  BUG_REPORT_DIAGNOSTICS_SCHEMA,
  BugReportStore,
  MAX_BUG_REPORT_FILE_BYTES,
  MAX_BUG_REPORT_FILES,
  ORPHAN_UPLOAD_TTL_MS,
  buildSanitizedBugDiagnostics,
  sanitizeRouteTemplate,
  validateBugReportAttachmentBuffer,
} from "./bug-report-store.mjs";
import {
  DEFAULT_HOST_PRODUCT_CAPABILITIES,
  HOST_PRODUCT_CAPABILITY_BACKED_API,
} from "./runtime-capability-catalog.mjs";
import { PRODUCT_CLI_MODULES, formatProductCliUsage, runProductCli } from "./cli/product-cli.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_BYTES = Buffer.from("RIFF\x12\x00\x00\x00WEBP", "latin1");
const MP4_BYTES = Buffer.from("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00", "latin1");
const WEBM_BYTES = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]);
const LOG_BYTES = Buffer.from("2026-12-18T10:00:00Z ws_reconnect_backoff elapsed=142ms\n", "utf8");

test("P835 BugReportStore: single draft lifecycle, incremental Agent merge, replace, clear & orphan pruning", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oysterun-p835-store-"));
  try {
    const store = new BugReportStore({ configDir: dir });
    assert.equal(store.getDraft(), null);

    // User uploads a screenshot and auto-saves draft
    const userImg = store.saveUpload({
      filename: "iphone-screenshot.png",
      buffer: PNG_BYTES,
      uploadedBy: "user",
    });
    assert.equal(userImg.uploaded_by, "user");
    assert.equal(userImg.mime_type, "image/png");

    const manualDraft = store.updateDraft(
      {
        title: "Composer gap on iOS Safari",
        affected_surface: "Chat",
        what_happened: "48px gap after returning from tab switcher",
        attachments: [userImg.upload_id],
      },
      { actor: "user" }
    );
    assert.equal(manualDraft.source, "manual");
    assert.equal(manualDraft.contact_email, "");
    assert.equal(manualDraft.attachments.length, 1);

    // Agent uploads a log and incrementally merges (must preserve user screenshot & title!)
    const agentLog = store.saveUpload({
      filename: "host-ws-reconnect.log",
      buffer: LOG_BYTES,
      uploadedBy: "agent",
    });
    assert.equal(agentLog.uploaded_by, "agent");

    const mergedDraft = store.updateDraft(
      {
        steps_to_reproduce: "1. Open Chat\n2. Switch tabs\n3. Return",
        environment_notes: "WebKit 26.0",
        attachments: [agentLog.upload_id],
      },
      { actor: "agent", sessionName: "Web Chat Triage", sessionId: "sess-1" }
    );
    assert.equal(mergedDraft.source, "agent");
    assert.equal(mergedDraft.drafted_by_session_name, "Web Chat Triage");
    assert.equal(mergedDraft.title, "Composer gap on iOS Safari");
    assert.equal(mergedDraft.environment_notes, "WebKit 26.0");
    assert.deepEqual(
      mergedDraft.attachments.map((a) => a.upload_id),
      [userImg.upload_id, agentLog.upload_id]
    );

    // Active draft attachments must NEVER be pruned even after >24h; unreferenced orphan IS pruned
    const orphan = store.saveUpload({
      filename: "orphan.txt",
      buffer: LOG_BYTES,
      uploadedBy: "user",
    });
    const futureNow = Date.now() + ORPHAN_UPLOAD_TTL_MS + 60_000;
    const pruned = store.pruneOrphanedUploads(futureNow);
    assert.equal(pruned, 1);
    assert.throws(() => store.readUploadContent(orphan.upload_id), /not found/i);
    assert.equal(store.readUploadContent(userImg.upload_id).buffer.length, PNG_BYTES.length);
    assert.equal(store.readUploadContent(agentLog.upload_id).buffer.length, LOG_BYTES.length);

    // Replace mode overwrites fields and deletes dropped attachments
    const replacementDraft = store.updateDraft(
      {
        title: "Fresh report",
        what_happened: "Clean repro",
        attachments: [agentLog.upload_id],
      },
      { actor: "agent", sessionName: "Fresh Agent", replace: true }
    );
    assert.equal(replacementDraft.title, "Fresh report");
    assert.equal(replacementDraft.steps_to_reproduce, "");
    assert.deepEqual(
      replacementDraft.attachments.map((a) => a.upload_id),
      [agentLog.upload_id]
    );
    assert.throws(() => store.readUploadContent(userImg.upload_id), /not found/i);

    // Clear removes draft & staged attachment
    const cleared = store.clearDraft();
    assert.equal(cleared.cleared, true);
    assert.equal(cleared.removed_attachments, 1);
    assert.equal(store.getDraft(), null);
    assert.throws(() => store.readUploadContent(agentLog.upload_id), /not found/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P835 attachment validator: allowed formats, magic bytes spoofing, 25 MiB & 5-file limits", () => {
  assert.equal(validateBugReportAttachmentBuffer("a.png", PNG_BYTES).mime_type, "image/png");
  assert.equal(validateBugReportAttachmentBuffer("b.jpg", JPEG_BYTES).mime_type, "image/jpeg");
  assert.equal(validateBugReportAttachmentBuffer("c.webp", WEBP_BYTES).mime_type, "image/webp");
  assert.equal(validateBugReportAttachmentBuffer("d.mp4", MP4_BYTES).mime_type, "video/mp4");
  assert.equal(validateBugReportAttachmentBuffer("e.webm", WEBM_BYTES).mime_type, "video/webm");
  assert.equal(validateBugReportAttachmentBuffer("f.log", LOG_BYTES).mime_type, "text/plain");
  assert.equal(validateBugReportAttachmentBuffer("g.json", Buffer.from('{"ok":true}')).mime_type, "application/json");
  assert.equal(validateBugReportAttachmentBuffer("h.md", Buffer.from("# Notes\n")).mime_type, "text/markdown");

  // Spoofed magic bytes rejected
  assert.throws(
    () => validateBugReportAttachmentBuffer("spoof.png", Buffer.from("not a png")),
    /does not match/i
  );
  assert.throws(
    () => validateBugReportAttachmentBuffer("binary.log", PNG_BYTES),
    /does not match/i
  );
  assert.throws(
    () => validateBugReportAttachmentBuffer("xss.svg", Buffer.from("<svg/>")),
    /Unsupported file type/i
  );
  assert.throws(
    () => validateBugReportAttachmentBuffer("huge.log", Buffer.alloc(MAX_BUG_REPORT_FILE_BYTES + 1, 0x61)),
    /25 MiB/i
  );

  // 5-file cap enforced
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oysterun-p835-cap-"));
  try {
    const store = new BugReportStore({ configDir: dir });
    const ids = [];
    for (let i = 0; i < MAX_BUG_REPORT_FILES; i += 1) {
      ids.push(store.saveUpload({ filename: `f${i}.log`, buffer: LOG_BYTES }).upload_id);
    }
    store.updateDraft({ title: "Five", what_happened: "Five files", attachments: ids }, { actor: "user" });
    assert.throws(
      () => store.saveUpload({ filename: "f6.log", buffer: LOG_BYTES }),
      /Maximum of 5/i
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P835 sanitized diagnostics v1: strict whitelist, route anonymization, zero secrets/paths", () => {
  assert.equal(
    sanitizeRouteTemplate("/app/sessions/680c636c-9423-4e41-a156-8adc6499a183/chat?focus_event_id=%24abc"),
    "/app/sessions/:id/chat"
  );
  assert.equal(
    sanitizeRouteTemplate("/app/sessions/my-secret-session/file-preview?path=%2FUsers%2Falice%2Fsecret.env"),
    "/app/sessions/:id/file-preview"
  );

  const diag = buildSanitizedBugDiagnostics({
    hostVersion: "1.6.0-beta.60",
    connectivityPath: "managed_tunnel_direct",
    client: {
      surface: "/app/sessions/sess-secret-123/chat?token=bad",
      viewport: "390x844@3x",
      platform: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/605.1.15",
      sidebar_state: "drawer_open",
    },
    recentErrorCodes: [
      { code: "ws_reconnect_backoff", count: 2 },
      { code: "INVALID /Users/alice/path", count: 1 },
    ],
  });

  assert.equal(diag.schema, BUG_REPORT_DIAGNOSTICS_SCHEMA);
  assert.equal(diag.client.surface, "/app/sessions/:id/chat");
  assert.equal(diag.client.platform, "iOS Safari / WebKit");
  assert.equal(diag.recent_error_codes.length, 1);
  assert.equal(diag.recent_error_codes[0].code, "ws_reconnect_backoff");
  const raw = JSON.stringify(diag);
  assert.ok(!raw.includes("alice"), "must not leak usernames/paths");
  assert.ok(!raw.includes("sess-secret-123"), "must not leak session IDs");
  assert.ok(!raw.includes("token=bad"), "must not leak query tokens");
  assert.equal(BUG_REPORT_AFFECTED_SURFACES.length, 11);
});

test("P835 CLI & runtime capability contract: no submit command, confirm gate on clear, repeatable --attach", async () => {
  assert.equal(PRODUCT_CLI_MODULES.has("bug-report"), true);
  assert.equal(HOST_PRODUCT_CAPABILITY_BACKED_API["bug_report:read"], true);
  assert.equal(HOST_PRODUCT_CAPABILITY_BACKED_API["bug_report:draft"], true);
  assert.equal(HOST_PRODUCT_CAPABILITY_BACKED_API["bug_report:submit"], undefined);
  assert.equal(DEFAULT_HOST_PRODUCT_CAPABILITIES["bug_report:read"], true);
  assert.equal(DEFAULT_HOST_PRODUCT_CAPABILITIES["bug_report:draft"], true);

  const usage = formatProductCliUsage("bug-report");
  assert.match(usage, /oysterun bug-report get/);
  assert.match(usage, /oysterun bug-report upload/);
  assert.match(usage, /oysterun bug-report draft/);
  assert.match(usage, /oysterun bug-report clear/);
  assert.doesNotMatch(usage, /oysterun bug-report submit/);

  // `bug-report submit` fails closed
  let out = "";
  let errOut = "";
  const submitExit = await runProductCli({
    argv: ["bug-report", "submit", "--json"],
    env: {
      OYSTERUN_HOST_ORIGIN: "http://127.0.0.1:9999",
      OYSTERUN_CAPABILITY_TOKEN: "cap-test-token",
    },
    stdout: { write: (s) => { out += s; } },
    stderr: { write: (s) => { errOut += s; } },
  });
  assert.equal(submitExit, 2);
  assert.match(out + errOut, /does not support submit/i);

  // `bug-report clear` requires --confirm or --dry-run
  out = "";
  errOut = "";
  const clearNoConfirmExit = await runProductCli({
    argv: ["bug-report", "clear", "--json"],
    env: {
      OYSTERUN_HOST_ORIGIN: "http://127.0.0.1:9999",
      OYSTERUN_CAPABILITY_TOKEN: "cap-test-token",
    },
    stdout: { write: (s) => { out += s; } },
    stderr: { write: (s) => { errOut += s; } },
  });
  assert.equal(clearNoConfirmExit, 2);
  assert.match(out + errOut, /--confirm/i);

  // `bug-report draft` with two repeatable --attach files sends multipart Buffer + PUT /bug-reports/draft
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oysterun-p835-cli-"));
  try {
    const f1 = path.join(tmpDir, "shot.png");
    const f2 = path.join(tmpDir, "trace.log");
    fs.writeFileSync(f1, PNG_BYTES);
    fs.writeFileSync(f2, LOG_BYTES);

    const seenRequests = [];
    let uploadSeq = 0;
    const fakeFetch = async (urlStr, init) => {
      const u = new URL(urlStr);
      seenRequests.push({
        method: init.method,
        path: u.pathname,
        contentType: init.headers["Content-Type"],
        isBuffer: Buffer.isBuffer(init.body),
        body: Buffer.isBuffer(init.body) ? init.body : String(init.body || ""),
        capHeader: init.headers["X-Oysterun-Capability-Auth"],
      });
      if (u.pathname === "/bug-reports/uploads") {
        uploadSeq += 1;
        return new Response(
          JSON.stringify({
            status: "bug_report_upload_saved",
            upload: { upload_id: `11111111-1111-1111-1111-11111111111${uploadSeq}`, filename: `f${uploadSeq}` },
          }),
          { status: 201, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.pathname === "/bug-reports/draft" && init.method === "PUT") {
        return new Response(
          JSON.stringify({
            status: "bug_report_draft_saved",
            draft: JSON.parse(init.body),
            delivery: "opened_in_browser",
            active_browser_tabs: 1,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", { status: 404 });
    };

    out = "";
    errOut = "";
    const draftExit = await runProductCli({
      argv: [
        "bug-report",
        "draft",
        "--title",
        "Spinner stuck",
        "--surface",
        "Sidebar & Sessions",
        "--what-happened",
        "Stays refreshing",
        "--attach",
        f1,
        "--attach",
        f2,
        "--open",
        "--json",
      ],
      env: {
        OYSTERUN_HOST_ORIGIN: "http://127.0.0.1:9999",
        OYSTERUN_CAPABILITY_TOKEN: "cap-test-token",
        OYSTERUN_SESSION_ID: "sess-123",
      },
      fetchFn: fakeFetch,
      transport: FETCH_ROUTE,
      stdout: { write: (s) => { out += s; } },
      stderr: { write: (s) => { errOut += s; } },
    });
    assert.equal(draftExit, 0, errOut || out);
    const parsed = JSON.parse(out);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.result.delivery, "opened_in_browser");
    assert.equal(seenRequests.length, 3);
    assert.equal(seenRequests[0].path, "/bug-reports/uploads");
    assert.equal(seenRequests[0].isBuffer, true, "multipart upload must serialize to Buffer for local TLS-pinned sockets");
    assert.match(seenRequests[0].contentType, /^multipart\/form-data; boundary=/);
    assert.equal(seenRequests[1].path, "/bug-reports/uploads");
    assert.equal(seenRequests[2].path, "/bug-reports/draft");
    const putPayload = JSON.parse(seenRequests[2].body);
    assert.equal(putPayload.open, true);
    assert.equal(putPayload.attachments.length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P835 server.mjs & Skill wiring: 403 agent submit guard, P816 bell record, WS events, revision/origin/stale-seq, Skill index", () => {
  const serverSource = fs.readFileSync(path.join(__dirname, "server.mjs"), "utf8");
  assert.match(serverSource, /path === "\/bug-reports\/submit"/);
  assert.match(serverSource, /bug_report_agent_submit_forbidden/);
  assert.match(serverSource, /notificationHistoryStore\.record\([\s\S]*Bug report submitted/);
  assert.match(serverSource, /notifyBugReportEvent\("bug_report\.draft_ready"/);
  assert.match(serverSource, /notifyBugReportEvent\("bug_report\.draft_cleared"/);
  assert.match(serverSource, /notifyBugReportEvent\("bug_report\.submitted"/);
  assert.match(serverSource, /bug_report_draft_stale_ignored/);
  assert.match(serverSource, /origin_client_id:\s*clientId/);
  assert.match(serverSource, /updated_fields:\s*updatedFields/);
  assert.match(serverSource, /Content-Security-Policy": "default-src 'none'; sandbox"/);

  const skillIndex = fs.readFileSync(path.join(repoRoot, "skills/Oysterun/SKILL.md"), "utf8");
  assert.match(skillIndex, /modules\/oysterun-bug-report\/SKILL\.md/);
  const skillDoc = fs.readFileSync(path.join(repoRoot, "skills/oysterun-bug-report/SKILL.md"), "utf8");
  assert.match(skillDoc, /Human-in-the-Loop/i);
  assert.match(skillDoc, /403/);
});

test("Shared draft engine Host guard: monotonic revision, stale client_seq rejection, and post-Clear/Submit non-resurrection", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oysterun-p835-rev-"));
  try {
    const store = new BugReportStore({ configDir: dir });
    assert.equal(store.currentRevision(), 0);

    // Save #1 -> revision 1
    const r1 = store.updateDraftWithMeta(
      { title: "First", what_happened: "Detail 1" },
      { actor: "user", clientId: "tab-A", clientSeq: 1 }
    );
    assert.equal(r1.stale, false);
    assert.equal(r1.revision, 1);
    assert.equal(r1.draft.revision, 1);
    assert.ok(r1.updatedFields.includes("title"));

    // Save #2 (seq 3) -> revision 2
    const r2 = store.updateDraftWithMeta(
      { title: "Newer", what_happened: "Detail 2" },
      { actor: "user", clientId: "tab-A", clientSeq: 3 }
    );
    assert.equal(r2.stale, false);
    assert.equal(r2.revision, 2);
    assert.equal(r2.draft.title, "Newer");

    // Delayed out-of-order PUT (seq 2 < 3) from same clientId -> stale no-op, disk & revision untouched
    const stalePut = store.updateDraftWithMeta(
      { title: "Stale older edit", what_happened: "Old" },
      { actor: "user", clientId: "tab-A", clientSeq: 2 }
    );
    assert.equal(stalePut.stale, true);
    assert.equal(stalePut.revision, 2);
    assert.equal(stalePut.draft.title, "Newer");
    assert.equal(store.getDraft().title, "Newer");

    // Clear with seq 4 -> revision advances to 3 (never resets)
    const cleared = store.clearDraft({ clientId: "tab-A", clientSeq: 4 });
    assert.equal(cleared.cleared, true);
    assert.equal(cleared.revision, 3);
    assert.equal(store.getDraft(), null);

    // Delayed pre-Clear/pre-Submit PUT (seq 3 <= 4) must NOT resurrect cleared draft!
    const lateResurrect = store.updateDraftWithMeta(
      { title: "Should not resurrect", what_happened: "Ghost" },
      { actor: "user", clientId: "tab-A", clientSeq: 3 }
    );
    assert.equal(lateResurrect.stale, true);
    assert.equal(lateResurrect.revision, 3);
    assert.equal(lateResurrect.draft, null);
    assert.equal(store.getDraft(), null);

    // Next fresh save (seq 5) -> revision advances to 4 (strictly monotonic past Clear)
    const r4 = store.updateDraftWithMeta(
      { title: "After clear", what_happened: "Fresh" },
      { actor: "user", clientId: "tab-A", clientSeq: 5 }
    );
    assert.equal(r4.stale, false);
    assert.equal(r4.revision, 4);
    assert.equal(r4.draft.revision, 4);

    // Upload delete advances revision and records clientSeq
    const img = store.saveUpload({ filename: "a.png", buffer: PNG_BYTES, uploadedBy: "user" });
    const r5 = store.updateDraftWithMeta(
      { title: "With img", attachments: [img.upload_id] },
      { actor: "user", clientId: "tab-A", clientSeq: 6 }
    );
    assert.equal(r5.revision, 5);
    const del = store.deleteUpload(img.upload_id, { clientId: "tab-A", clientSeq: 7 });
    assert.equal(del.deleted, true);
    assert.equal(del.revision, 6);
    assert.deepEqual(del.updatedFields, ["attachments"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
