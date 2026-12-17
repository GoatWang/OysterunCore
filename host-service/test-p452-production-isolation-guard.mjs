// P452: the production-isolation guard runs before any Host module is imported.
import {
  assertInsideTestRoot,
  assertTestProductionIsolation,
  findProductionIsolationViolations,
  productionIsolationRoots,
  testStorageEnv,
} from "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// Every production path below is a made-up string under a fake account home;
// the guard compares strings only, so nothing real is read, stat'ed or opened.
const REAL_HOME = "/p452-fake-account-home";
const SCRATCH_HOME = "/p452-fake-scratch-home";
const SCRATCH = "/p452-fake-scratch";
const isolatedEnv = {
  OYSTERUN_CONFIG_DIR: `${SCRATCH}/host`,
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: `${SCRATCH}/matrix/homeserver.db`,
  OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: `${SCRATCH}/matrix/media`,
};
const violations = (env, home = SCRATCH_HOME) => findProductionIsolationViolations({ env, home, realHome: REAL_HOME });

test("P452 an isolated test environment passes", () => {
  assert.deepEqual(violations(isolatedEnv), []);
  // Without any OYSTERUN_* path the Host defaults to $HOME/.oysterun; a scratch HOME is isolated.
  assert.deepEqual(violations({}), []);
});

test("P452 the guard refuses every production config, Matrix and media path", () => {
  for (const [name, value] of [
    ["OYSTERUN_CONFIG_DIR", `${REAL_HOME}/.oysterun`],
    ["OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH", `${REAL_HOME}/.oysterun/data/matrix/homeserver.db`],
    ["OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT", `${REAL_HOME}/.oysterun/data/matrix/media`],
    ["OYSTERUN_ROUTEC_STACK_ROOT", `${REAL_HOME}/.oysterun/stacks/production`],
    ["OYSTERUN_NODE_NPM_IDENTITY_PATH", `${REAL_HOME}/.oysterun/node-npm-runtime-identity.json`],
  ]) {
    const found = violations({ ...isolatedEnv, [name]: value });
    assert.equal(found.length, 1, name);
    assert.match(found[0], new RegExp(`^${name} resolves inside the production location ${REAL_HOME}/\\.oysterun`));
  }
  // The default paths derived from a production config dir are refused too.
  assert.equal(violations({ OYSTERUN_CONFIG_DIR: `${REAL_HOME}/.oysterun` }).length, 3);
});

test("P452 the guard refuses the real home's default config when only $HOME is inherited", () => {
  const found = violations({}, REAL_HOME);
  assert.ok(found.some((reason) => reason.startsWith("the default config dir ($HOME/.oysterun) resolves inside")));
  assert.ok(found.some((reason) => reason.startsWith("the default Matrix path resolves inside")));
});

test("P452 the guard refuses an installed oysterun package as the repo root", () => {
  for (const repo of [
    `${REAL_HOME}/.local/lib/node_modules/oysterun`,
    `${REAL_HOME}/.local/npm/lib/node_modules/oysterun/host-service`,
    "/opt/homebrew/lib/node_modules/oysterun",
    "/usr/local/lib/node_modules/oysterun",
  ]) {
    assert.equal(violations({ ...isolatedEnv, OYSTERUN_REPO_ROOT: repo }).length, 1, repo);
  }
  assert.deepEqual(violations({ ...isolatedEnv, OYSTERUN_REPO_ROOT: "/p452-fake-worktree/Oysterun-p452" }), []);
});

test("P452 the guard refuses the production port and stack, and relative paths", () => {
  assert.deepEqual(violations({ ...isolatedEnv, OYSTERUN_PORT: "8802" }), ["OYSTERUN_PORT is the production port 8802"]);
  assert.deepEqual(violations({ ...isolatedEnv, OYSTERUN_PORT: "39090" }), []);
  for (const name of ["OYSTERUN_ROUTEC_STACK_NAME", "OYSTERUN_STACK", "OYSTERUN_RELEASE_STACK"]) {
    assert.deepEqual(violations({ ...isolatedEnv, [name]: "production" }), [`${name} is the production stack`]);
    assert.deepEqual(violations({ ...isolatedEnv, [name]: "p452_unit" }), []);
  }
  assert.match(violations({ ...isolatedEnv, OYSTERUN_CONFIG_DIR: ".oysterun" })[0], /not an absolute path/);
});

test("P452 the refusal names every reason and points to the isolation runner", () => {
  assert.throws(() => assertTestProductionIsolation({ env: { OYSTERUN_PORT: "8802", OYSTERUN_STACK: "production" },
    home: SCRATCH_HOME, realHome: REAL_HOME }), (error) => error.code === "P452_PRODUCTION_ISOLATION_REFUSED" &&
    /production port 8802/.test(error.message) && /OYSTERUN_STACK is the production stack/.test(error.message) &&
    /run_isolated_suite\.py/.test(error.message));
});

test("P452 a test deletes only inside its own temp root", () => {
  assert.equal(assertInsideTestRoot("/p452-fake-root", "/p452-fake-root/matrix/homeserver.db", { realHome: REAL_HOME }),
    "/p452-fake-root/matrix/homeserver.db");
  assert.throws(() => assertInsideTestRoot("/p452-fake-root", `${REAL_HOME}/.oysterun/data/matrix/homeserver.sqlite`, { realHome: REAL_HOME }), /outside the test root/);
  assert.throws(() => assertInsideTestRoot("/p452-fake-root", "/p452-fake-root/../other/homeserver.db", { realHome: REAL_HOME }), /outside the test root/);
  assert.throws(() => assertInsideTestRoot(`${REAL_HOME}/.oysterun`, `${REAL_HOME}/.oysterun/data/x`, { realHome: REAL_HOME }), /overlaps the production location/);
  assert.throws(() => assertInsideTestRoot(REAL_HOME, `${REAL_HOME}/scratch/x`, { realHome: REAL_HOME }), /overlaps the production location/);
  assert.throws(() => assertInsideTestRoot("relative-root", "relative-root/x", { realHome: REAL_HOME }), /root and target are required/);
  assert.throws(() => assertInsideTestRoot(undefined, "/p452-fake-root/x", { realHome: REAL_HOME }), /root and target are required/);
});

test("P452 the explicit storage env stays inside the test root", () => {
  const env = testStorageEnv({ root: "/p452-fake-root", configDir: "/p452-fake-root/host" });
  assert.deepEqual(env, {
    OYSTERUN_CONFIG_DIR: "/p452-fake-root/host",
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: "/p452-fake-root/matrix/homeserver.db",
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: "/p452-fake-root/matrix/media",
  });
  assert.throws(() => testStorageEnv({ root: "/p452-fake-root", configDir: "/elsewhere/host" }), /outside the test root/);
  assert.ok(productionIsolationRoots({ realHome: REAL_HOME }).includes(`${REAL_HOME}/.oysterun`));
});

test("P452 the guard does no file IO: it never imports node:fs", () => {
  const source = readFileSync(new URL("./production-isolation-test-guard.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /from "node:fs"|require\("node:fs"\)|from "fs"/);
});

test("P452 a test file stops at the guard import, before any later module runs", (t) => {
  const root = mkdtempSync(join(tmpdir(), "p452-import-order-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const marker = join(root, "later-module-ran");
  const later = join(root, "later.mjs");
  writeFileSync(later, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\n`);
  const entry = join(root, "entry.mjs");
  const guard = new URL("./production-isolation-test-guard.mjs", import.meta.url).href;
  writeFileSync(entry, `import ${JSON.stringify(guard)};\nimport ${JSON.stringify(new URL(`file://${later}`).href)};\n`);
  const env = { PATH: process.env.PATH, HOME: root, TMPDIR: root, ...{
    OYSTERUN_CONFIG_DIR: join(root, "host"),
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(root, "matrix/homeserver.db"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(root, "matrix/media"),
  } };
  const refused = spawnSync(process.execPath, [entry], { env: { ...env, OYSTERUN_PORT: "8802" }, encoding: "utf8" });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /P452_PRODUCTION_ISOLATION_REFUSED|Refusing to run/);
  assert.equal(existsSync(marker), false, "the module after the guard never ran");
  const allowed = spawnSync(process.execPath, [entry], { env, encoding: "utf8" });
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(existsSync(marker), true);
});
