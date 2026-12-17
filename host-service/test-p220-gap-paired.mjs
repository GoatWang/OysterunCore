// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
const before = process.argv.includes("--before");
const archive = process.argv[process.argv.indexOf("--baseline") + 1];
if (before && !process.argv.includes("--baseline"))
  throw Error("--before requires an exact frozen --baseline directory");
// Frozen baseline CLI imports unchanged validation dependencies from this
// fixture worktree; the saved source bytes remain separately hash-bound.
const temporary = new URL("./cli/.p220-before-cli.mjs", import.meta.url);
if (before)
  writeFileSync(
    temporary,
    readFileSync(archive + "/host-service/cli/product-cli.mjs")
  );
try {
  const cli = await import(
    before ? temporary : new URL("./cli/product-cli.mjs", import.meta.url)
  );
  const group = await import(
    before
      ? pathToFileURL(
          archive + "/dev/client/session-data/session-tag-groups.mjs"
        )
      : new URL(
          "../dev/client/session-data/session-tag-groups.mjs",
          import.meta.url
        )
  );
  const tagEditor = readFileSync(
    before
      ? archive + "/dev/client/web/src/index.template.html"
      : new URL(
          "../dev/client/web-chat/src/oysterun/surfaces/profile/SessionTagPicker.tsx",
          import.meta.url
        ),
    "utf8"
  );
  let failed = 0;
  for (const [name, run] of [
    [
      "CLI explicit empty opt-out",
      async () => {
        let body;
        await cli.dispatchProductCommand({
          module: "sessions",
          action: "start",
          rest: [],
          options: {
            ...cli.parseCliArgv(["--clear-tags"]).options,
            agentId: "synthetic",
            host: "https://synthetic.invalid",
            token: "synthetic",
          },
          env: {},
          fetchFn: async (u, i) => {
            body = JSON.parse(i.body);
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify({ success: true }),
            };
          },
        });
        assert.deepEqual(body.tags, []);
      },
    ],
    [
      "category stable spelling after activity reversal",
      () => {
        const rows = [
          { id: "a", tags: ["Research"] },
          { id: "b", tags: ["Ｒｅｓｅａｒｃｈ"] },
        ];
        assert.equal(
          group.groupRunningSessionsByPrimaryTag(rows).groups[0].label,
          group.groupRunningSessionsByPrimaryTag([...rows].reverse()).groups[0]
            .label
        );
      },
    ],
    [
      "existing editor accepts fifty family emoji without UTF16 cap",
      () => {
        const editor = before
          ? tagEditor.slice(
              tagEditor.indexOf("function renderSessionTagsEditor"),
              tagEditor.indexOf("function readSessionTagsEditor")
            )
          : tagEditor;
        assert(!editor.includes('maxlength="512"'));
        assert.equal("👨‍👩‍👧‍👦".repeat(50).length, 550);
      },
    ],
    [
      "obsolete bulk assertions removed",
      () => {
        const test = readFileSync(
          before
            ? archive + "/host-service/test-p220-session-tags.mjs"
            : new URL("./test-p220-session-tags.mjs", import.meta.url),
          "utf8"
        );
        assert(!test.includes('  "Expand all Session categories",'));
      },
    ],
    [
      "direct start uses authenticated parent rather than legacy missing=[]",
      () => {
        const server = readFileSync(
          before
            ? archive + "/host-service/server.mjs"
            : new URL("./server.mjs", import.meta.url),
          "utf8"
        );
        const start = server.slice(
          server.indexOf("    // ── POST /session/start"),
          server.indexOf("    // ── P203 callback")
        );
        assert(start.includes("resolveSessionStartTags(body, auth)"));
        assert(
          start.indexOf("if (!auth) return") <
            start.indexOf("resolveSessionStartTags(body, auth)")
        );
      },
    ],
  ]) {
    try {
      await run();
      console.log("PASS", name);
    } catch (e) {
      failed++;
      console.log("FAIL", name, e.message);
    }
  }
  console.log(
    JSON.stringify({
      source: before ? "dba7b64d0 frozen baseline" : "candidate",
      failed,
      checks: 5,
    })
  );
  process.exitCode = failed ? 1 : 0;
} finally {
  if (before) rmSync(temporary);
}
