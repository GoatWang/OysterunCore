// P796 (Owner 2026-12-11 A): [name](file:///path) written by agy becomes a file-preview or Explorer link when the
// path is a readable file or folder on this Host; anything else is an unsupported_local_path (its label as plain
// text). URL decoding (%20, spaces, Chinese) and #L<n> lines; file://localhost, other hosts, relative, Windows paths
// and bad escapes are not paths. Code stays code; bare file:/// URLs and plain paths are unchanged.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildLinkAnnotations, formatUnsupportedFileSchemeDisplayText, parseLocalFileUriHref } from "./link-annotations.mjs";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "oysterun-p796-")));
test.after(() => {
  try { chmodSync(join(folder, "locked.md"), 0o644); } catch {}
  rmSync(folder, { recursive: true, force: true });
});
writeFileSync(join(folder, "AGENTS.md"), "# agents\n");
mkdirSync(join(folder, "docs"), { recursive: true });
writeFileSync(join(folder, "docs", "notes.md"), Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n"));
writeFileSync(join(folder, "docs", "my report.md"), "report\n");
writeFileSync(join(folder, "docs", "中文說明.md"), "中文\n");
writeFileSync(join(folder, "locked.md"), "secret\n");
chmodSync(join(folder, "locked.md"), 0o000);

const annotate = (text) => buildLinkAnnotations({ text, agentId: "fixture", agentRoot: join(folder, "docs") });
const only = (text) => {
  const annotations = annotate(text);
  assert.equal(annotations.length, 1, JSON.stringify(annotations));
  return annotations[0];
};
const previewPath = (target) => new URL(target, "http://host.test").searchParams.get("path");

test("parseLocalFileUriHref: only file:/// absolute paths, decoded, with #L lines", () => {
  assert.deepEqual(parseLocalFileUriHref("file:///a/b.md"), { path: "/a/b.md", lineSuffix: "" });
  assert.deepEqual(parseLocalFileUriHref("FILE:///a/my%20b.md#L12-L20"), { path: "/a/my b.md", lineSuffix: ":12" });
  assert.deepEqual(parseLocalFileUriHref("file:///a/%E4%B8%AD.md#L3"), { path: "/a/中.md", lineSuffix: ":3" });
  assert.deepEqual(parseLocalFileUriHref("file:///a/b.md#section"), { path: "/a/b.md", lineSuffix: "" });
  for (const bad of ["file://localhost/a.md", "file://host/a.md", "file:relative.md", "file:/a.md", "file:///C:/Users/me/AGENTS.md", "file:///a/%E4.md", "file:///a/%00b", "/a/b.md", "https://x/a.md"]) {
    assert.equal(parseLocalFileUriHref(bad), null, bad);
  }
});

test("an existing file becomes a file-preview link with the Markdown label kept", () => {
  const text = `See [AGENTS.md](file://${folder}/AGENTS.md) first.`;
  const annotation = only(text);
  assert.equal(annotation.kind, "file_preview_link");
  assert.equal(annotation.source, "markdown_link");
  assert.equal(annotation.display_text, "AGENTS.md");
  assert.equal(previewPath(annotation.target), join(folder, "AGENTS.md"));
  assert.equal(annotation.raw_text, `[AGENTS.md](file://${folder}/AGENTS.md)`);
  assert.equal(text.slice(annotation.start_utf16, annotation.end_utf16), annotation.raw_text);
});

test("#L<n>-L<m> opens the preview at line n; the path itself stays the file", () => {
  const annotation = only(`[notes.md](file://${folder}/docs/notes.md#L12-L20)`);
  assert.equal(annotation.kind, "file_preview_link");
  assert.equal(previewPath(annotation.target), `${join(folder, "docs", "notes.md")}:12`);
  assert.equal(annotation.line, 12);
  assert.equal(annotation.file_path, join(folder, "docs", "notes.md"));
});

test("%20, a raw space, Chinese and percent-encoded Chinese all find the file", () => {
  for (const href of [
    `file://${folder}/docs/my%20report.md`,
    `file://${folder}/docs/my report.md`,
    `file://${folder}/docs/中文說明.md`,
    `file://${encodeURI(`${folder}/docs/中文說明.md`)}`,
  ]) {
    const annotation = only(`[name](${href})`);
    assert.equal(annotation.kind, "file_preview_link", href);
    assert.ok(["my report.md", "中文說明.md"].includes(previewPath(annotation.target).split("/").pop()), href);
  }
});

test("a folder becomes an Explorer link", () => {
  const annotation = only(`[docs](file://${folder}/docs)`);
  assert.equal(annotation.kind, "directory_link");
  assert.equal(new URL(annotation.target, "http://host.test").pathname, "/app/explorer");
  assert.equal(previewPath(annotation.target), join(folder, "docs"));
});

test("missing/unreadable valid file:/// paths show decoded full path (or label + path); non-local/invalid file: keep label only", () => {
  // Basename or path label -> decoded full path only (no #L fragment).
  const missingBasename = only(`[missing.md](file://${folder}/missing.md)`);
  assert.equal(missingBasename.kind, "unsupported_local_path");
  assert.equal(missingBasename.display_text, `${folder}/missing.md`);
  assert.equal(missingBasename.file_path, null);

  const missingWithLine = only(`[missing.md](file://${folder}/missing.md#L12-L20)`);
  assert.equal(missingWithLine.kind, "unsupported_local_path");
  assert.equal(missingWithLine.display_text, `${folder}/missing.md`);

  const missingFullLabel = only(`[${folder}/missing.md#L12-L20](file://${folder}/missing.md#L12-L20)`);
  assert.equal(missingFullLabel.kind, "unsupported_local_path");
  assert.equal(missingFullLabel.display_text, `${folder}/missing.md`);

  const lockedBasename = only(`[locked.md](file://${folder}/locked.md)`);
  assert.equal(lockedBasename.kind, "unsupported_local_path");
  assert.equal(lockedBasename.display_text, `${folder}/locked.md`);

  // Descriptive label -> "<label> (<decoded full path>)".
  const descriptive = only(`[設計文件](file://${folder}/missing.md)`);
  assert.equal(descriptive.kind, "unsupported_local_path");
  assert.equal(descriptive.display_text, `設計文件 (${folder}/missing.md)`);

  // Percent-encoded Chinese and spaces decode cleanly.
  const encodedChinese = only(`[中文缺失.md](file://${encodeURI(`${folder}/docs/中文缺失.md`)})`);
  assert.equal(encodedChinese.display_text, `${folder}/docs/中文缺失.md`);
  const encodedSpaceDesc = only(`[季度報告](file://${folder}/docs/my%20missing%20report.md)`);
  assert.equal(encodedSpaceDesc.display_text, `季度報告 (${folder}/docs/my missing report.md)`);
  assert.equal(
    formatUnsupportedFileSchemeDisplayText("設計文件", `file://${folder}/docs/my%20report.md#L5`),
    `設計文件 (${folder}/docs/my report.md)`
  );

  // Invalid / non-local file: URIs keep only the original plain label.
  for (const href of [
    `file://localhost${folder}/AGENTS.md`,
    `file://otherhost${folder}/AGENTS.md`,
    "file:///C:/Users/me/AGENTS.md",
    "file:AGENTS.md",
    `file://${folder}/%E4.md`,
  ]) {
    const annotation = only(`[label.md](${href})`);
    assert.equal(annotation.kind, "unsupported_local_path", href);
    assert.equal(annotation.source, "markdown_link");
    assert.equal(annotation.display_text, "label.md", href);
    assert.equal(annotation.file_path, null);
  }
});

test("code, bare file:/// URLs and plain Chinese paths are unchanged", () => {
  assert.deepEqual(annotate(`\`[AGENTS.md](file://${folder}/AGENTS.md)\``), []);
  assert.deepEqual(annotate(`\`\`\`\n[AGENTS.md](file://${folder}/AGENTS.md)\n\`\`\``), []);
  assert.deepEqual(annotate(`open file://${folder}/AGENTS.md now`), [], "bare file: URL");
  assert.deepEqual(annotate(`${folder}/docs/中文說明.md`), [], "plain non-ASCII path keeps P662 behaviour");
  // A normal absolute Markdown link keeps its P662 result.
  assert.equal(only(`[AGENTS.md](${folder}/AGENTS.md)`).kind, "file_preview_link");
});
