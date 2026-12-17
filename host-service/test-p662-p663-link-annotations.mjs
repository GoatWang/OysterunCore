// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildLinkAnnotations } from "./link-annotations.mjs";

// P662: a Markdown link to this Host's own page ([Scheduler](/app/scheduler)) was marked as a missing local file and
// drawn as the plain path. P663: a path inside a fenced code block opened in a list item (ROUND_20261120 walk case 7,
// fence indented five spaces) was marked as a file-preview link, so the code block showed and copied Markdown link text.

const folder = mkdtempSync(join(tmpdir(), "oysterun-p662-p663-"));
let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

try {
  const file = join(folder, "dashboard.dev.json");
  writeFileSync(file, "{}");
  mkdirSync(join(folder, ".oysterun", "site"), { recursive: true });
  writeFileSync(join(folder, ".oysterun", "site", "index.html"), "<p>site</p>");
  writeFileSync(
    join(folder, ".oysterun", "config.json"),
    JSON.stringify({ web: { root: ".oysterun/site", access: "owner_only" } })
  );
  const annotate = (text) => buildLinkAnnotations({ text, agentId: "fixture", agentRoot: folder });
  const inside = (text, annotation, needle) => {
    const start = text.indexOf(needle);
    return annotation.start_utf16 < start + needle.length && annotation.end_utf16 > start;
  };

  check("P663 walk case 7: a fence indented five spaces under a list item hides its path", () => {
    const code = `     \`\`\`\n     cat "${file}"\n     \`\`\``;
    const text = `2. **環境**：\n   - 密碼：在終端機執行下面這行。\n${code}\n3. 下一步`;
    assert.deepEqual(annotate(text).filter((annotation) => inside(text, annotation, code)), []);
  });

  check("P663: a fence opened on the list item line, and a tilde fence, hide their paths", () => {
    for (const code of [`1. \`\`\`bash\n   cat ${file}\n   \`\`\``, `- ~~~\n  ${file}\n  ~~~`, `\t\`\`\`\n\t${file}\n\t\`\`\``]) {
      const text = `${code}\nafter`;
      assert.deepEqual(annotate(text).filter((annotation) => inside(text, annotation, code)), [], code);
    }
  });

  check("P663: inline code and top-level fences stay unannotated; the same path outside code is still a link", () => {
    const text = `\`cat ${file}\`\n\`\`\`\n${file}\nhttps://example.com/in-code\n\`\`\`\nOpen ${file} now`;
    const annotations = annotate(text);
    assert.equal(annotations.length, 1);
    assert.equal(annotations[0].kind, "file_preview_link");
    assert.equal(annotations[0].start_utf16, text.lastIndexOf(file));
  });

  check("P662: a Markdown link to a Host app page is left to the Chat as an app link", () => {
    for (const href of ["/app/scheduler", "/app/mail?item=1", "/app", "/app/not-a-page", "/app/sessions/b/chat"]) {
      assert.deepEqual(annotate(`[Page](${href})`), [], href);
    }
  });

  check("P662: a missing real local path is still an unsupported local path", () => {
    const annotations = annotate(`[note](${join(folder, "missing.md")})`);
    assert.equal(annotations.length, 1);
    assert.equal(annotations[0].kind, "unsupported_local_path");
  });

  check("P662: an existing local file and a Host file-preview link keep today's file preview", () => {
    assert.equal(annotate(`[creds](${file})`)[0].kind, "file_preview_link");
    const preview = buildLinkAnnotations({
      text: `[creds](/app/file-preview?path=${encodeURIComponent(file)})`,
      agentId: "fixture",
      agentRoot: folder,
      includeAppFilePreviewMarkdown: true,
    });
    assert.equal(preview[0].kind, "file_preview_link");
  });

  check("P662: /sites/ links: an existing page is a browser link; a missing one is left to the Chat", () => {
    assert.equal(annotate("[Site](/sites/fixture/index.html)")[0].kind, "browser_link");
    assert.deepEqual(annotate("[Site](/sites/fixture/missing.html)"), []);
  });

  // P662 scope extension (Owner 2026-11-24 "Do both"): AttentionManager wrote a whole bold line ending in a URL.
  check("P662: Markdown emphasis marks after a URL are not part of it", () => {
    const url = "https://attention.oysterun.com/speculative-decoding/";
    for (const [text, prefix] of [
      [`**新文章：${url}**`, "**新文章："],
      [`*${url}*`, "*"],
      [`_${url}_`, "_"],
      [`~~${url}~~`, "~~"],
    ]) {
      const annotations = annotate(text).filter((entry) => entry.source === "plain_http");
      assert.equal(annotations.length, 1, text);
      assert.equal(annotations[0].target, url, text);
      assert.equal(annotations[0].display_text, url, text);
      assert.equal(annotations[0].start_utf16, prefix.length, text);
      assert.equal(annotations[0].end_utf16, prefix.length + url.length, text);
    }
  });

  check("P662: a \"_\" or \"~\" inside a URL stays part of it", () => {
    for (const url of ["https://example.com/snake_case/page_one.html", "https://example.com/~user/a_b?x=y_z", "https://example.com/a**b/c"]) {
      const annotations = annotate(`see ${url} now`).filter((entry) => entry.source === "plain_http");
      assert.equal(annotations[0].target, url, url);
    }
  });

  console.log(`P662/P663 Host link annotations: ${passed} passed`);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
