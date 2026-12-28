// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  PRODUCT_CLI_USAGE,
  dispatchProductCommand,
  parseCliArgv,
  runProductCli,
} from "./cli/product-cli.mjs";
import { resolveSessionStartTags } from "./session-tags.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");

// 1. WeakMap flag tracker: zero own-property or Symbol leakage on parseCliArgv().options
test("P890 WeakMap tag tracking preserves parseCliArgv options shape and deepEqual", () => {
  const cases = [
    [["--tags", "A"], { tags: "A" }],
    [["--tags=A,B"], { tags: "A,B" }],
    [["--clear-tags"], { clearTags: true }],
    [["--clear-tags=true"], { clearTags: "true" }],
    [["--tags", "A", "--tags", "B"], { tags: "B" }],
    [["sessions", "--help", "start"], { help: true }],
  ];
  for (const [argv, expected] of cases) {
    const parsed = parseCliArgv(argv);
    assert.deepEqual(parsed.options, expected, `deepEqual failed for ${argv.join(" ")}`);
    assert.equal(
      Object.getOwnPropertySymbols(parsed.options).length,
      0,
      `options must not carry Symbols for ${argv.join(" ")}`
    );
  }
});

// 2. Zero side effects before loginScope / getTarget / migrateSelectedLogin (plain text & --json)
test("P890 omitted tags fails with exit 2 and clear guidance in plain text and --json with zero profile writes or requests", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oysterun-p890-prof-"));
  const profilePath = join(dir, "cli-profiles.json");
  const initialProfile = JSON.stringify({
    version: 1,
    contract: "p86_cli_profile_0600_token_fallback_v1",
    profiles: {
      default: {
        origin: "https://h-synthetic.tunnel.oysterun.com",
        token: "synthetic-legacy-token",
      },
    },
  });
  writeFileSync(profilePath, initialProfile, { mode: 0o600 });

  try {
    for (const jsonMode of [false, true]) {
      let fetchCalls = 0;
      let routeCalls = 0;
      let out = "";
      let err = "";
      const argv = [
        "sessions",
        "start",
        "--agent-id",
        "demo",
        ...(jsonMode ? ["--json"] : []),
      ];
      const code = await runProductCli({
        argv,
        env: {
          OYSTERUN_CLI_PROFILE_PATH: profilePath,
          OYSTERUN_CONFIG_DIR: dir,
          OYSTERUN_CLI_HOST_BINDING: "{invalid-json",
        },
        fetchFn: async () => {
          fetchCalls += 1;
          return { ok: true, status: 200, text: async () => "{}" };
        },
        transport: {
          route: () => {
            routeCalls += 1;
            return {
              request: async () => {
                fetchCalls += 1;
                return { ok: true, status: 200, text: async () => "{}" };
              },
            };
          },
        },
        stdout: { write(s) { out += s; } },
        stderr: { write(s) { err += s; } },
      });
      assert.equal(code, 2, `exit code must be 2 (json=${jsonMode})`);
      assert.equal(out, "", `stdout must be empty on error (json=${jsonMode})`);
      assert.equal(fetchCalls, 0);
      assert.equal(routeCalls, 0);
      assert.equal(readFileSync(profilePath, "utf8"), initialProfile, "legacy profile file must not be migrated or touched");
      if (jsonMode) {
        const parsed = JSON.parse(err);
        assert.equal(parsed.ok, false);
        assert.match(parsed.error.message, /--tags/);
        assert.match(parsed.error.message, /--clear-tags/);
      } else {
        assert.match(err, /--tags/);
        assert.match(err, /--clear-tags/);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 3. Comprehensive 66+ CLI matrix covering omitted, malformed, unified invalid-list,
//    mutual exclusion, duplicates, aliases, equals forms, literals, help, resume & profile update.
test("P890 comprehensive CLI matrix (66+ cases across terminal, live, scheduler, help, resume, profile update)", async () => {
  const INVALID_LIST_RE = /--tags requires a comma-separated ordered tag list/;
  const MUTEX_RE = /mutually exclusive/;
  const REQUIRED_RE = /--tags.*--clear-tags/;
  const REPEAT_RE = /only be specified once/;

  const cliCases = [
    // Omitted across modes
    { id: "omitted_terminal", cmd: ["start"], args: [], mode: "terminal", ok: false, code: 2, errRe: REQUIRED_RE },
    { id: "omitted_live", cmd: ["start"], args: [], mode: "live", ok: false, code: 2, errRe: REQUIRED_RE },
    { id: "omitted_scheduler", cmd: ["start"], args: [], mode: "run", ok: false, code: 2, errRe: REQUIRED_RE },
    { id: "omitted_invalid_binding", cmd: ["start"], args: [], mode: "invalidBinding", ok: false, code: 2, errRe: REQUIRED_RE },
    { id: "wrong_flag_singular_tag", cmd: ["start"], args: ["--tag", "x"], mode: "terminal", ok: false, code: 2, errRe: REQUIRED_RE },
    { id: "after_double_dash", cmd: ["start"], args: ["--", "--tags=A"], mode: "terminal", ok: false, code: 2, errRe: REQUIRED_RE },
    { id: "dry_run_no_tags", cmd: ["start"], args: ["--dry-run"], mode: "terminal", ok: false, code: 2, errRe: REQUIRED_RE },
    // Negated / falsy / invalid --clear-tags
    { id: "clear_false_eq", cmd: ["start"], args: ["--clear-tags=false"], mode: "terminal", ok: false, code: 2, errRe: REQUIRED_RE },
    { id: "clear_false_sep", cmd: ["start"], args: ["--clear-tags", "false"], mode: "terminal", ok: false, code: 2, errRe: REQUIRED_RE },
    { id: "clear_0", cmd: ["start"], args: ["--clear-tags=0"], mode: "terminal", ok: false, code: 2, errRe: REQUIRED_RE },
    { id: "clear_no", cmd: ["start"], args: ["--clear-tags=no"], mode: "terminal", ok: false, code: 2, errRe: REQUIRED_RE },
    { id: "clear_off", cmd: ["start"], args: ["--clear-tags=off"], mode: "terminal", ok: false, code: 2, errRe: REQUIRED_RE },
    { id: "no_clear_tags", cmd: ["start"], args: ["--no-clear-tags"], mode: "terminal", ok: false, code: 2, errRe: REQUIRED_RE },
    { id: "clear_empty_sep", cmd: ["start"], args: ["--clear-tags", ""], mode: "terminal", ok: false, code: 2, errRe: /empty value/ },
    { id: "clear_empty_eq", cmd: ["start"], args: ["--clear-tags="], mode: "terminal", ok: false, code: 2, errRe: /must be boolean/ },
    { id: "clear_invalid_bool", cmd: ["start"], args: ["--clear-tags=nope"], mode: "terminal", ok: false, code: 2, errRe: /must be boolean/ },
    { id: "clear_extra_word", cmd: ["start"], args: ["--clear-tags", "extra"], mode: "terminal", ok: false, code: 2, errRe: /must be boolean/ },
    // Unified invalid-list error & exit code 1 for bare/empty/blank/invalid --tags
    { id: "tags_bare", cmd: ["start"], args: ["--tags"], mode: "terminal", ok: false, code: 1, errRe: INVALID_LIST_RE },
    { id: "tags_empty_sep", cmd: ["start"], args: ["--tags", ""], mode: "terminal", ok: false, code: 1, errRe: INVALID_LIST_RE },
    { id: "tags_empty_eq", cmd: ["start"], args: ["--tags="], mode: "terminal", ok: false, code: 1, errRe: INVALID_LIST_RE },
    { id: "tags_spaces", cmd: ["start"], args: ["--tags", "   "], mode: "terminal", ok: false, code: 1, errRe: INVALID_LIST_RE },
    { id: "no_tags", cmd: ["start"], args: ["--no-tags"], mode: "terminal", ok: false, code: 1, errRe: INVALID_LIST_RE },
    { id: "no_tags_eq", cmd: ["start"], args: ["--no-tags=A"], mode: "terminal", ok: false, code: 2, errRe: REQUIRED_RE },
    { id: "tags_empty_middle", cmd: ["start"], args: ["--tags", "A,,B"], mode: "terminal", ok: false, code: 1, errRe: /must not be empty/ },
    { id: "tags_nfkc_dup", cmd: ["start"], args: ["--tags", "A,Ａ"], mode: "terminal", ok: false, code: 1, errRe: /duplicates an earlier tag/ },
    { id: "tags_newline", cmd: ["start"], args: ["--tags", "A\nB"], mode: "terminal", ok: false, code: 1, errRe: /line breaks/ },
    { id: "tags_11_items", cmd: ["start"], args: ["--tags=1,2,3,4,5,6,7,8,9,10,11"], mode: "terminal", ok: false, code: 1, errRe: /at most 10 tags/ },
    { id: "tags_129_chars", cmd: ["start"], args: ["--tags=" + "x".repeat(129)], mode: "terminal", ok: false, code: 1, errRe: /at most 128/ },
    // Mixed --tags + --clear-tags (explicit mutual-exclusion error preserved)
    { id: "mix_tags_clear", cmd: ["start"], args: ["--tags", "A", "--clear-tags"], mode: "terminal", ok: false, code: 2, errRe: MUTEX_RE },
    { id: "mix_clear_tags", cmd: ["start"], args: ["--clear-tags", "--tags=A"], mode: "terminal", ok: false, code: 2, errRe: MUTEX_RE },
    { id: "mix_tags_clear_false", cmd: ["start"], args: ["--tags", "A", "--clear-tags=false"], mode: "terminal", ok: false, code: 2, errRe: MUTEX_RE },
    { id: "mix_tags_no_clear", cmd: ["start"], args: ["--tags", "A", "--no-clear-tags"], mode: "terminal", ok: false, code: 2, errRe: MUTEX_RE },
    { id: "mix_empty_tags_clear", cmd: ["start"], args: ["--tags=", "--clear-tags"], mode: "terminal", ok: false, code: 2, errRe: MUTEX_RE },
    // Repeated occurrences (same value, different value, bare/empty then value, camelCase alias)
    { id: "mix_tags_no_tags", cmd: ["start"], args: ["--tags", "A", "--no-tags"], mode: "terminal", ok: false, code: 2, errRe: REPEAT_RE },
    { id: "repeat_tags_diff", cmd: ["start"], args: ["--tags=A", "--tags=B"], mode: "terminal", ok: false, code: 2, errRe: REPEAT_RE },
    { id: "repeat_tags_same", cmd: ["start"], args: ["--tags", "A", "--tags=A"], mode: "terminal", ok: false, code: 2, errRe: REPEAT_RE },
    { id: "repeat_tags_bare_then_val", cmd: ["start"], args: ["--tags", "--tags=A"], mode: "terminal", ok: false, code: 2, errRe: REPEAT_RE },
    { id: "repeat_tags_empty_then_val", cmd: ["start"], args: ["--tags", "", "--tags", "A"], mode: "terminal", ok: false, code: 2, errRe: REPEAT_RE },
    { id: "repeat_clear_camel", cmd: ["start"], args: ["--clearTags", "--clear-tags"], mode: "terminal", ok: false, code: 2, errRe: REPEAT_RE },
    { id: "repeat_clear_twice", cmd: ["start"], args: ["--clear-tags", "--clear-tags"], mode: "terminal", ok: false, code: 2, errRe: REPEAT_RE },
    // Valid positive cases (ordered, trimmed, case-sensitive, literals, emoji, clear-tags variants, live, scheduler)
    { id: "valid_tags_pair", cmd: ["start"], args: ["--tags", "A,B"], mode: "terminal", ok: true, expectTags: ["A", "B"] },
    { id: "valid_tags_eq", cmd: ["start"], args: ["--tags=admin-site,review"], mode: "terminal", ok: true, expectTags: ["admin-site", "review"] },
    { id: "valid_tags_trim", cmd: ["start"], args: ["--tags= A , B "], mode: "terminal", ok: true, expectTags: ["A", "B"] },
    { id: "valid_tags_case_distinct", cmd: ["start"], args: ["--tags", "A,a"], mode: "terminal", ok: true, expectTags: ["A", "a"] },
    { id: "valid_literal_none", cmd: ["start"], args: ["--tags=none"], mode: "terminal", ok: true, expectTags: ["none"] },
    { id: "valid_literal_None_caps", cmd: ["start"], args: ["--tags", "None"], mode: "terminal", ok: true, expectTags: ["None"] },
    { id: "valid_literal_false", cmd: ["start"], args: ["--tags", "false"], mode: "terminal", ok: true, expectTags: ["false"] },
    { id: "valid_literal_brackets", cmd: ["start"], args: ["--tags", "[]"], mode: "terminal", ok: true, expectTags: ["[]"] },
    { id: "valid_literal_help_val", cmd: ["start"], args: ["--tags=--help"], mode: "terminal", ok: true, expectTags: ["--help"] },
    { id: "valid_emoji_128", cmd: ["start"], args: ["--tags=" + "👨‍👩‍👧‍👦".repeat(128)], mode: "terminal", ok: true, expectTags: ["👨‍👩‍👧‍👦".repeat(128)] },
    { id: "valid_tags_10_items", cmd: ["start"], args: ["--tags=1,2,3,4,5,6,7,8,9,10"], mode: "terminal", ok: true, expectTags: ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"] },
    { id: "valid_clear_bare", cmd: ["start"], args: ["--clear-tags"], mode: "terminal", ok: true, expectTags: [] },
    { id: "valid_clear_camel", cmd: ["start"], args: ["--clearTags"], mode: "terminal", ok: true, expectTags: [] },
    { id: "valid_clear_true_eq", cmd: ["start"], args: ["--clear-tags=true"], mode: "terminal", ok: true, expectTags: [] },
    { id: "valid_clear_1", cmd: ["start"], args: ["--clear-tags=1"], mode: "terminal", ok: true, expectTags: [] },
    { id: "valid_clear_yes", cmd: ["start"], args: ["--clear-tags=yes"], mode: "terminal", ok: true, expectTags: [] },
    { id: "valid_clear_on", cmd: ["start"], args: ["--clear-tags=on"], mode: "terminal", ok: true, expectTags: [] },
    { id: "valid_live_tags", cmd: ["start"], args: ["--tags=admin-site"], mode: "live", ok: true, expectTags: ["admin-site"] },
    { id: "valid_live_clear", cmd: ["start"], args: ["--clear-tags"], mode: "live", ok: true, expectTags: [] },
    { id: "valid_run_tags", cmd: ["start"], args: ["--tags=provider-compat"], mode: "run", ok: true, expectTags: ["provider-compat"] },
    { id: "valid_run_clear", cmd: ["start"], args: ["--clear-tags"], mode: "run", ok: true, expectTags: [] },
    // P337 help short-circuit + non-start invariants (resume, profile update)
    { id: "help_start", cmd: ["start"], args: ["--help"], mode: "terminal", ok: true, help: true },
    { id: "help_short_start", cmd: ["start"], args: ["-h"], mode: "terminal", ok: true, help: true },
    { id: "help_with_clear", cmd: ["start"], args: ["--clear-tags", "--help"], mode: "terminal", ok: true, help: true },
    { id: "resume_omitted", cmd: ["resume"], args: ["--session-id=s"], mode: "terminal", ok: true, expectPath: "/session/resume", expectTags: "absent" },
    { id: "resume_clear", cmd: ["resume"], args: ["--session-id=s", "--clear-tags"], mode: "terminal", ok: true, expectPath: "/session/resume", expectTags: [] },
    { id: "resume_tags", cmd: ["resume"], args: ["--session-id=s", "--tags=B,A"], mode: "terminal", ok: true, expectPath: "/session/resume", expectTags: ["B", "A"] },
    { id: "resume_repeat_tags_untouched", cmd: ["resume"], args: ["--session-id=s", "--tags=A", "--tags=B"], mode: "terminal", ok: true, expectPath: "/session/resume", expectTags: ["B"] },
    { id: "profile_update_omitted", cmd: ["profile", "update"], args: ["--session-id=s", "--session-name=Z"], mode: "terminal", ok: true, expectPath: "/session/rename", expectTags: "absent" },
    { id: "profile_update_clear", cmd: ["profile", "update"], args: ["--session-id=s", "--clear-tags"], mode: "terminal", ok: true, expectPath: "/session/profile-config", expectTags: [] },
  ];

  assert.ok(cliCases.length >= 66, `expected >= 66 CLI cases, got ${cliCases.length}`);

  for (const tc of cliCases) {
    const env =
      tc.mode === "terminal"
        ? {}
        : {
            OYSTERUN_HOST_ORIGIN: "https://synthetic.invalid",
            OYSTERUN_CAPABILITY_TOKEN: "dummy",
            ...(tc.mode === "live"
              ? { OYSTERUN_SESSION_ID: "parent" }
              : tc.mode === "run"
                ? { OYSTERUN_SCHEDULE_RUN_ID: "run-1" }
                : { OYSTERUN_CLI_HOST_BINDING: "bad-json" }),
          };
    const calls = [];
    let routes = 0;
    let out = "";
    let err = "";
    const fetchFn = async (url, init) => {
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push([
        new URL(url).pathname,
        body ? (Object.hasOwn(body, "tags") ? body.tags : "absent") : null,
      ]);
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify(
            url.includes("/sessions/history")
              ? {
                  sessions: [
                    {
                      session_id: "s",
                      agent_id: "a",
                      agent_folder: "/synthetic",
                      runtime: "codex",
                      model: "mock",
                    },
                  ],
                }
              : { success: true, session_id: "s", tags: body?.tags ?? [] }
          ),
      };
    };
    const argv = [
      "sessions",
      ...tc.cmd,
      ...(tc.mode === "terminal" ? ["--host", "https://synthetic.invalid", "--token", "dummy"] : []),
      "--agent-id",
      "a",
      "--json",
      ...tc.args,
    ];
    const code = await runProductCli({
      argv,
      env,
      fetchFn,
      transport: {
        route: () => {
          routes += 1;
          return { request: (p, i) => fetchFn("https://synthetic.invalid" + p, i) };
        },
      },
      stdout: { write(s) { out += s; } },
      stderr: { write(s) { err += s; } },
    });
    const msg = err.startsWith("{") ? JSON.parse(err).error.message : err.trim();
    if (tc.help) {
      assert.equal(code, 0, tc.id);
      assert.equal(routes, 0, tc.id);
      assert.deepEqual(calls, [], tc.id);
      assert.match(out, /sessions start .*--tags 'first,second' \| --clear-tags/, tc.id);
    } else if (tc.ok) {
      assert.equal(code, 0, `${tc.id}: unexpected error: ${msg}`);
      assert.equal(routes, 1, tc.id);
      const expectedPath = tc.expectPath || "/session/start";
      const lastCall = calls.at(-1);
      assert.equal(lastCall[0], expectedPath, tc.id);
      assert.deepEqual(lastCall[1], tc.expectTags, tc.id);
    } else {
      assert.equal(code, tc.code, `${tc.id}: expected exit ${tc.code}, got ${code} (${msg})`);
      assert.match(msg, tc.errRe, `${tc.id}: unexpected message: ${msg}`);
      assert.equal(routes, 0, `${tc.id} must open 0 routes`);
      assert.deepEqual(calls, [], `${tc.id} must send 0 HTTP requests`);
    }
  }
});

// 4. Direct dispatchProductCommand object-entry cases
test("P890 direct dispatchProductCommand enforces explicit tag choice without parseCliArgv", async () => {
  const directCases = [
    { id: "direct_omitted", options: {}, ok: false, code: 2 },
    { id: "direct_clear_false", options: { clearTags: false }, ok: false, code: 2 },
    { id: "direct_mix_tags_clear_false", options: { tags: "A", clearTags: false }, ok: false, code: 2, errRe: /mutually exclusive/ },
    { id: "direct_mix_tags_clear_true", options: { tags: "A", clearTags: true }, ok: false, code: 2, errRe: /mutually exclusive/ },
    { id: "direct_clear_empty_str", options: { clearTags: "" }, ok: false, code: 2 },
    { id: "direct_tags_undefined", options: { tags: undefined }, ok: false, code: 1 },
    { id: "direct_tags_array", options: { tags: ["A"] }, ok: false, code: 1 },
    { id: "direct_clear_true", options: { clearTags: true }, ok: true, expectTags: [] },
    { id: "direct_tags_none", options: { tags: "none" }, ok: true, expectTags: ["none"] },
    { id: "direct_tags_ordered", options: { tags: "admin-site,review" }, ok: true, expectTags: ["admin-site", "review"] },
  ];

  for (const dc of directCases) {
    let routes = 0;
    const calls = [];
    let ok = false;
    let code = 0;
    let msg = "";
    try {
      await dispatchProductCommand({
        module: "sessions",
        action: "start",
        rest: [],
        options: { host: "https://synthetic.invalid", token: "dummy", agentId: "a", ...dc.options },
        env: {},
        transport: {
          route: () => {
            routes += 1;
            return {
              request: async (p, init) => {
                const body = JSON.parse(init.body);
                calls.push([p, Object.hasOwn(body, "tags") ? body.tags : "absent"]);
                return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, session_id: "s", tags: body.tags }) };
              },
            };
          },
        },
      });
      ok = true;
    } catch (err) {
      code = err.exitCode || 1;
      msg = err.message;
    }
    assert.equal(ok, dc.ok, `${dc.id}: ${msg}`);
    if (dc.ok) {
      assert.equal(routes, 1, dc.id);
      assert.deepEqual(calls, [["/session/start", dc.expectTags]], dc.id);
    } else {
      assert.equal(code, dc.code, `${dc.id}: expected exit ${dc.code}, got ${code} (${msg})`);
      if (dc.errRe) assert.match(msg, dc.errRe, dc.id);
      assert.equal(routes, 0, dc.id);
      assert.deepEqual(calls, [], dc.id);
    }
  }
});

// 5. Host POST /session/start contract & cross-version compatibility preserved
test("P890 Host resolveSessionStartTags preserves direct HTTP and cross-version compatibility", () => {
  for (const kind of ["live_session", "scheduler_run", "dashboard"]) {
    const auth =
      kind === "dashboard"
        ? { mode: "dashboard" }
        : { grant: { grant_kind: kind }, actorSession: { sessionName: "Parent Coordinator" } };
    assert.deepEqual(
      resolveSessionStartTags({}, auth),
      kind === "live_session" ? ["Parent Coordinator"] : [],
      `${kind}: older CLI / direct HTTP omitted tags contract preserved`
    );
    assert.deepEqual(resolveSessionStartTags({ tags: [] }, auth), [], `${kind}: explicit empty tags`);
    assert.deepEqual(resolveSessionStartTags({ tags: ["none"] }, auth), ["none"], `${kind}: literal none`);
    assert.deepEqual(resolveSessionStartTags({ tags: ["admin-site", "review"] }, auth), ["admin-site", "review"], `${kind}: ordered explicit tags`);
  }
});

// 6. Help text & 4-mirror oysterun-sessions Skill guidance verification
test("P890 CLI help text and all 4 oysterun-sessions SKILL.md mirrors match requirements", () => {
  const startUsage = PRODUCT_CLI_USAGE.sessions.find(([action]) => action === "start")?.[1] || "";
  const resumeUsage = PRODUCT_CLI_USAGE.sessions.find(([action]) => action === "resume")?.[1] || "";
  const profileUpdateUsage = PRODUCT_CLI_USAGE.sessions.find(([action]) => action === "profile update")?.[1] || "";
  assert.ok(startUsage.includes("(--tags 'first,second' | --clear-tags)"), "start usage must require tag choice");
  assert.ok(resumeUsage.includes("[--tags 'first,second' | --clear-tags]"), "resume usage remains optional");
  assert.ok(profileUpdateUsage.includes("[--tags 'first,second' | --clear-tags]"), "profile update usage remains optional");

  const helpRun = spawnSync(process.execPath, [join(repoRoot, "bin/oysterun.mjs"), "--help"], {
    encoding: "utf8",
  });
  assert.equal(helpRun.status, 0);
  assert.match(helpRun.stdout, /sessions start \(--tags 'first,second' \| --clear-tags\)/);
  assert.doesNotMatch(helpRun.stdout, /Omitted start tags inside a Session copy the authenticated parent's name/);

  const skillPaths = [
    join(repoRoot, "skills/oysterun-sessions/SKILL.md"),
    join(repoRoot, "skills/Oysterun/modules/oysterun-sessions/SKILL.md"),
    join(repoRoot, "host-service/assets/product-skills/oysterun-sessions/SKILL.md"),
    join(repoRoot, "host-service/assets/product-skills/Oysterun/modules/oysterun-sessions/SKILL.md"),
  ];
  const contents = skillPaths.map((p) => readFileSync(p, "utf8"));
  for (let i = 1; i < contents.length; i += 1) {
    assert.equal(contents[i], contents[0], `mirror ${skillPaths[i]} must match source`);
  }
  const skill = contents[0];
  assert.match(skill, /\(--tags 'a,b' \\\| --clear-tags\)/);
  assert.match(skill, /--tags 'admin-site'/);
  assert.match(skill, /--tags 'bug-report'/);
  assert.match(skill, /sessions start[\s\S]*--clear-tags --json/);
  assert.match(skill, /sessions status --session-id <id> --json/);
  assert.match(skill, /sessions profile get --session-id <id> --json/);
  assert.match(skill, /--tags 'none'/);
  assert.match(skill, /--tags 'false'/);
  assert.match(skill, /--tags '\[\]'/);
  assert.match(skill, /prioritize[\s\S]*owner'?s or user'?s explicit tag\s+instructions/i);
  assert.match(skill, /sessions profile get --json/);
  assert.match(skill, /current Session'?s\s+tags[\s\S]*same scope[\s\S]*reuse the same tag/i);
  assert.match(
    skill,
    /--clear-tags.*last option[\s\S]*only when the owner explicitly specifies untagged in the[\s\S]*prompt or in an Agent file/i
  );
  assert.match(skill, /proper task(?:-relevant)? tag by default/i);
  assert.match(skill, /never automatically copy the parent/i);
});
