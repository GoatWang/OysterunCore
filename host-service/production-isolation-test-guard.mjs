// P452 (Owner 2026-11-02, RCA prevention B): the shared guard for tests that
// touch Host storage, lifecycle, update or installer code.
//
// Import it FIRST, before any module that fixes a Host path at import time
// (config.mjs, routec-matrix-storage-adapter.mjs, routec-matrix-media-store.mjs,
// server.mjs, ...):
//
//   import "./production-isolation-test-guard.mjs";
//
// ES modules evaluate their imports in order, so this check runs before those
// modules read OYSTERUN_CONFIG_DIR or the Matrix paths. When the effective
// config, Matrix or media path, or a stack/repo/identity path, resolves inside
// the real ~/.oysterun or an installed oysterun package, or the port/stack name
// is the production 8802 Host, the test refuses to run.
//
// The check only compares path strings. It never reads, stats or opens any
// file, so it refuses before any IO on production data.
import { homedir, userInfo } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";

const PATH_VARIABLES = [
  "OYSTERUN_CONFIG_DIR",
  "OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH",
  "OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT",
  "OYSTERUN_ROUTEC_STACK_ROOT",
  "OYSTERUN_NODE_NPM_IDENTITY_PATH",
  "OYSTERUN_REPO_ROOT",
];
const PRODUCTION_PORT = "8802";
const PRODUCTION_STACK_VARIABLES = ["OYSTERUN_ROUTEC_STACK_NAME", "OYSTERUN_STACK", "OYSTERUN_RELEASE_STACK"];

function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function inside(root, candidate) {
  const path = resolve(candidate);
  return path === root || path.startsWith(`${root}${sep}`);
}

/**
 * Production locations this machine must never let a test touch.
 * `realHome` is the account's home from the user database, not $HOME, so a
 * test that only changed $HOME still sees the real ~/.oysterun.
 */
export function productionIsolationRoots({ realHome = userInfo().homedir } = {}) {
  const home = resolve(realHome);
  return [
    join(home, ".oysterun"),
    join(home, ".local", "lib", "node_modules", "oysterun"),
    join(home, ".local", "npm", "lib", "node_modules", "oysterun"),
    "/usr/local/lib/node_modules/oysterun",
    "/opt/homebrew/lib/node_modules/oysterun",
  ];
}

/** Every reason this environment would let a test reach production; [] when isolated. */
export function findProductionIsolationViolations({ env = process.env, home = homedir(), realHome = userInfo().homedir } = {}) {
  const roots = productionIsolationRoots({ realHome });
  const violations = [];
  const check = (label, value) => {
    const path = text(value);
    if (!path) return;
    if (!isAbsolute(path)) {
      violations.push(`${label} is not an absolute path (${path}); a test must use an absolute path inside its own temp root`);
      return;
    }
    const root = roots.find((candidate) => inside(candidate, path));
    if (root) violations.push(`${label} resolves inside the production location ${root} (${resolve(path)})`);
  };
  // The same defaults the Host modules use when a variable is not set.
  const configDir = text(env.OYSTERUN_CONFIG_DIR) || join(home, ".oysterun");
  check(text(env.OYSTERUN_CONFIG_DIR) ? "OYSTERUN_CONFIG_DIR" : "the default config dir ($HOME/.oysterun)", configDir);
  check(text(env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH) ? "OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH" : "the default Matrix path",
    text(env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH) || join(configDir, "data", "matrix", "homeserver.db"));
  check(text(env.OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT) ? "OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT" : "the default Matrix media root",
    text(env.OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT) || join(configDir, "data", "matrix", "media"));
  for (const name of PATH_VARIABLES.slice(3)) check(name, env[name]);
  if (text(env.OYSTERUN_PORT) === PRODUCTION_PORT) violations.push(`OYSTERUN_PORT is the production port ${PRODUCTION_PORT}`);
  for (const name of PRODUCTION_STACK_VARIABLES) {
    if (text(env[name]).toLowerCase() === "production") violations.push(`${name} is the production stack`);
  }
  return violations;
}

export function assertTestProductionIsolation(options = {}) {
  const violations = findProductionIsolationViolations(options);
  if (!violations.length) return;
  const error = new Error([
    "Refusing to run: this test environment points at production Oysterun data (P452).",
    ...violations.map((reason) => `- ${reason}`),
    "Run tests only through tool_scripts/production_isolation_runner/run_isolated_suite.py (OysterunTeam).",
  ].join("\n"));
  error.code = "P452_PRODUCTION_ISOLATION_REFUSED";
  throw error;
}

/**
 * A test deletes or rewrites a file only inside its own temp root. Pure path
 * comparison; returns the resolved path.
 */
export function assertInsideTestRoot(root, path, { realHome = userInfo().homedir } = {}) {
  const base = text(root);
  const target = text(path);
  if (!base || !isAbsolute(base) || !target) {
    throw new Error(`P452: a test root and target are required (root=${base || "<none>"}, target=${target || "<none>"})`);
  }
  const resolvedRoot = resolve(base);
  const production = productionIsolationRoots({ realHome }).find((candidate) => inside(candidate, resolvedRoot) || inside(resolvedRoot, candidate));
  if (production) throw new Error(`P452: test root ${resolvedRoot} overlaps the production location ${production}`);
  if (!inside(resolvedRoot, target)) throw new Error(`P452: ${resolve(target)} is outside the test root ${resolvedRoot}`);
  return resolve(target);
}

/**
 * The explicit Host storage env for code under test: config, Matrix and media
 * all inside the test's own temp root (never "unset", which falls back to
 * $HOME/.oysterun).
 */
export function testStorageEnv({ root, configDir = join(root, "host") }) {
  return {
    OYSTERUN_CONFIG_DIR: assertInsideTestRoot(root, configDir),
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: assertInsideTestRoot(root, join(root, "matrix", "homeserver.db")),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: assertInsideTestRoot(root, join(root, "matrix", "media")),
  };
}

assertTestProductionIsolation();
