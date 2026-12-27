import { hostStoragePath } from "./storage-layout.mjs";
import { getHostRuntimeMetadataPath } from "./host-runtime-diagnostics.mjs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { constants, accessSync, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { userInfo } from "node:os";
import { resolveNodeNpmRuntimeIdentity, buildNodeNpmChildEnvironment, assertNodeNpmRuntimeIdentityMatches } from "./node-npm-runtime-identity.mjs";
import { pruneUnusedPrivateTmuxRuntimes } from "./private-tmux-runtime.mjs";
import {
  acquireOrderedOperationLocks,
  computeMacHostServiceLabel,
  computeMacLoginTriggerLabel,
  getMacCoreLayoutPaths,
  inspectMacCoreUninstallCoexistence,
  isMacCoreInstallRoot,
  pruneUnreferencedCoreVersions,
  readLocalHostIdFromConfigDir,
  readMacCoreCatalog,
  resolveMacOsCoreRoot,
  writeMacCoreCatalog,
} from "./macos-core-target.mjs";
import { markMacLoginServiceInstalled, reconcileMacLoginAgents } from "./macos-login-preference.mjs";

function inside(parent, child) {
  const r = relative(parent, child);
  return !r || (!r.startsWith("..") && !isAbsolute(r));
}
function canonical(path) {
  if (!isAbsolute(path) || /[\r\n\t\0]/u.test(path)) throw new Error("Uninstall requires exact absolute paths without control characters.");
  if (existsSync(path)) return realpathSync(path);
  return join(canonical(dirname(path)), path.slice(dirname(path).length + 1));
}
function checkedRun(spawn, command, args, options) {
  const r = spawn(command, args, { encoding: "utf8", ...options });
  if (r.error || r.status !== 0) throw new Error(`${command}: ${r.error?.message || String(r.stderr || r.stdout || `exit ${r.status}`).trim()}`);
  return String(r.stdout || "").trim();
}
function writableRemoval(path, uid) {
  if (!existsSync(path)) return;
  if (statSync(path).uid !== uid) throw new Error(`Selected removal target is not owned by the running OS user: ${path}`);
  accessSync(dirname(path), constants.W_OK | constants.X_OK);
}

// npm enables Node's compile cache even for --version. Keep this policy local
// to identity/resolver probes; lifecycle and the actual npm uninstall retain
// the caller's normal child environment.
export function buildUninstallProbeEnvironment(env) {
  const probeEnv = { ...env, NODE_DISABLE_COMPILE_CACHE: "1" };
  delete probeEnv.NODE_COMPILE_CACHE;
  return probeEnv;
}

export function resolveLaunchingCli({ cliPath, env = process.env, spawn = spawnSync } = {}) {
  const cli = realpathSync(cliPath);
  const root = dirname(dirname(cli));
  const osUser = userInfo();
  if (process.getuid() !== osUser.uid || process.geteuid() !== osUser.uid) {
    throw new Error("Running OS user identity is ambiguous; run uninstall as the installation owner without escalation.");
  }
  // P879 §09.1: Standalone per-account macOS Core CLI installation support without relaxing global npm prefix guard.
  if (isMacCoreInstallRoot(root, { env }) && cli === join(root, "bin", "oysterun.mjs")) {
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const bin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.oysterun;
    if (manifest.name !== "oysterun" || bin !== "bin/oysterun.mjs") {
      throw new Error("Launching standalone macOS Core package identity disagrees; repair before uninstalling.");
    }
    const coreRoot = resolveMacOsCoreRoot({ env, allowRoot: true });
    const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath, env: buildUninstallProbeEnvironment(env), spawnSyncFn: spawn });
    const childEnv = buildNodeNpmChildEnvironment(identity, env);
    const probeEnv = buildUninstallProbeEnvironment(childEnv);
    writableRemoval(root, osUser.uid);
    return {
      installMode: "macos_standalone_core",
      coreRoot,
      cli,
      root,
      prefix: coreRoot,
      manifestSha256: createHash("sha256").update(readFileSync(join(root, "package.json"))).digest("hex"),
      bin: cli,
      identity,
      childEnv,
      probeEnv,
      user: { uid: osUser.uid, name: osUser.username },
      npmArgs: [],
    };
  }
  const prefix = dirname(dirname(dirname(root)));
  if (root !== join(prefix, "lib", "node_modules", "oysterun") || cli !== join(root, "bin", "oysterun.mjs")) {
    throw new Error("Complete uninstall requires the installed global Oysterun CLI, not a checkout or npm link. Run the exact installed prefix/bin/oysterun.");
  }
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const bin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.oysterun;
  if (manifest.name !== "oysterun" || bin !== "bin/oysterun.mjs" || canonical(join(prefix, "bin", "oysterun")) !== cli) {
    throw new Error("Launching Oysterun package/bin identity disagrees; repair this exact global installation before uninstalling.");
  }
  const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath, env: buildUninstallProbeEnvironment(env), spawnSyncFn: spawn });
  const childEnv = buildNodeNpmChildEnvironment(identity, env);
  const probeEnv = buildUninstallProbeEnvironment(childEnv);
  // The removal arguments remain unchanged. Read-only npm root must also avoid
  // cache directory creation, log cleanup, timing output and update checks.
  // /dev/null is a non-directory on the supported Unix global-install layout.
  const npmArgs = ["--global", "--prefix", prefix, "--ignore-scripts", "--logs-max=0", "--no-audit", "--no-fund"];
  const modules = checkedRun(spawn, identity.node_path, [identity.npm_cli_path, "root", ...npmArgs, "--cache=/dev/null", "--logs-dir=/dev/null", "--update-notifier=false", "--timing=false"], { env: probeEnv });
  if (canonical(modules) !== canonical(join(prefix, "lib", "node_modules")) || canonical(join(modules, "oysterun")) !== root) {
    throw new Error("Matching npm does not address the launching Oysterun prefix; no service or config was changed.");
  }
  writableRemoval(root, osUser.uid);
  accessSync(join(prefix, "bin"), constants.W_OK | constants.X_OK);
  return { installMode: "global_npm", cli, root, prefix, manifestSha256: createHash("sha256").update(readFileSync(join(root, "package.json"))).digest("hex"), bin: join(prefix, "bin", "oysterun"), identity, childEnv, probeEnv, user: { uid: osUser.uid, name: osUser.username }, npmArgs };
}

// P555 (B29): the website installer writes a small launcher that runs this CLI
// (~/.local/bin/oysterun, and /usr/local/bin or /opt/homebrew/bin when that is
// on PATH). Only a regular file with the installer's marker that runs exactly
// this installation's CLI belongs to it; anything else is never touched.
export const INSTALLER_LAUNCHER_MARKER = "# Managed by Oysterun installer. Do not edit.";
export function findInstallerLaunchers({ home, cliModulePaths, uid, candidates = null }) {
  const paths = candidates || [join(home, ".local", "bin", "oysterun"), "/usr/local/bin/oysterun", "/opt/homebrew/bin/oysterun"];
  const found = [];
  for (const path of paths) {
    let stat;
    try { stat = lstatSync(path); } catch (error) { if (error.code === "ENOENT") continue; throw error; }
    if (!stat.isFile()) continue;
    const text = readFileSync(path, "utf8");
    if (!text.split("\n").includes(INSTALLER_LAUNCHER_MARKER)) continue;
    if (!cliModulePaths.some((module) => text.includes(`"${module}"`))) continue;
    let writable = stat.uid === uid;
    if (writable) { try { accessSync(dirname(path), constants.W_OK | constants.X_OK); } catch { writable = false; } }
    found.push({ path, removable: writable });
  }
  return found;
}
// Folders Oysterun created that hold nothing once the service and config are
// gone; each is removed only when it is empty, so no content is ever deleted.
function removeIfEmpty(path) {
  try { rmdirSync(path); return true; }
  catch (error) { if (["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) return false; throw error; }
}
// Runs after the CLI package is gone: the installer's launchers for it, then
// the stacks folder when no other stack remains in it.
export function removeInstallerLeftovers(plan, { remove = rmSync } = {}) {
  const removed = [];
  const needsAdmin = [];
  for (const launcher of plan.launchers || []) {
    if (!launcher.removable) { needsAdmin.push(launcher.path); continue; }
    remove(launcher.path, { force: true });
    if (existsSync(launcher.path)) throw new Error(`Launcher remains: ${launcher.path}`);
    removed.push(launcher.path);
  }
  // Only when no other stack remains: shared/ then serves no one.
  if (plan.stacksDir && existsSync(plan.stacksDir) && readdirSync(plan.stacksDir).every(name => name === "shared")) {
    for (const dir of [join(plan.stacksDir, "shared", "backend"), join(plan.stacksDir, "shared"), plan.stacksDir]) removeIfEmpty(dir);
  }
  return { removed, needsAdmin };
}
// This only reads the canonical service resolver; it never executes lifecycle.
export function resolveUninstallServices({ repoRoot, stack, env, spawn = spawnSync }) {
  const stacks = stack === "all" ? ["production"] : [stack];
  const source = `source "$1"; shift
for target in "$@"; do
  STACK_NAME="$target"; configure_stack_runtime
  printf '%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$STACK_NAME" "$CONFIG_DIR" "$HOST_LABEL" "$HOST_PORT" "$HOST_PID_FILE" "$HOST_ORIGIN_FILE" "$HOME/Library/LaunchAgents/$HOST_LABEL.plist"
done`;
  const raw = checkedRun(spawn, "/bin/bash", ["--noprofile", "--norc", "-eu", "-c", source, "--", join(repoRoot, "tool_scripts", "oysterun_service_common.sh"), ...stacks], { env, cwd: repoRoot });
  const targets = raw.split("\n").map(line => {
    const [name, config, label, port, pidFile, originFile, plist] = line.split("\t");
    if (!name || !config || !label || !pidFile || !originFile || !plist) throw new Error("Canonical service resolver returned an incomplete uninstall target.");
    return { name, config: canonical(config), label, port, pidFile, originFile, plist,
      pid: existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8").trim()) : null };
  });
  if (targets.length !== stacks.length || targets.some((t, i) => t.name !== stacks[i])) throw new Error("Canonical uninstall stack selection drifted.");
  return targets;
}

export function preflightCompleteUninstall({ cliPath, configDir, stack, env = process.env, spawn = spawnSync, resolveServices = resolveUninstallServices }) {
  const installation = resolveLaunchingCli({ cliPath, env, spawn });
  const services = resolveServices({ repoRoot: installation.root, stack, env: { ...installation.probeEnv, OYSTERUN_NODE_BIN: installation.identity.node_path }, spawn });
  const config = canonical(resolve(configDir));
  if (installation.installMode === "macos_standalone_core") {
    const coexistence = inspectMacCoreUninstallCoexistence({
      coreRoot: installation.coreRoot,
      configDir: config,
      uid: installation.user.uid,
    });
    if (!coexistence.allowed) {
      throw new Error(coexistence.reason);
    }
    installation.coreCoexistence = coexistence;
  }
  if (!services.some(t => t.config === config)) throw new Error("Selected config does not match the selected service stack(s); set OYSTERUN_CONFIG_DIR and --stack/OYSTERUN_RELEASE_STACK to the same installation. No changes made.");
  writableRemoval(config, installation.user.uid);
  const protectedPaths = [installation.prefix, installation.root, installation.identity.node_realpath, installation.identity.npm_cli_realpath, canonical(userInfo().homedir)];
  const ownedInputs = new Set([
    ...["config.json", "session-history.json", "loops.json", "desired-open-sessions.json", "restart-restore-state.json", "session_loop_lifecycle.json"].map(filename => hostStoragePath(config, filename)),
    ...["config.json", "session-history.json", "loops.json"].map(filename => join(config, filename)),
  ]);
  for (const path of ownedInputs) {
    if (!existsSync(path)) continue;
    const raw = JSON.parse(readFileSync(path, "utf8"));
    const collect = value => {
      if (!value || typeof value !== "object") return;
      for (const [key, item] of Object.entries(value)) {
        if (["default_browse_path", "agent_folder", "start_folder", "cwd"].includes(key) && typeof item === "string" && item) protectedPaths.push(canonical(resolve(item)));
        else if (item && typeof item === "object") collect(item);
      }
    };
    collect(raw);
  }
  if (protectedPaths.some(p => inside(config, p)) || protectedPaths.slice(5).some(p => inside(installation.root, p))) throw new Error("Config removal overlaps the CLI/toolchain, user home, Default Browse Root or Agent/project data. Move the protected data outside this config before complete uninstall; no changes made.");
  for (const service of services) {
    // all preserves both service selections; only the selected config must
    // belong to the launching package, since only that config is deleted.
    if (service.config === config) {
      const runtimePath = getHostRuntimeMetadataPath(config);
      if (existsSync(runtimePath)) {
        const runtime = JSON.parse(readFileSync(runtimePath, "utf8"));
        if (canonical(runtime.config_dir) !== config || canonical(runtime.repo_root) !== installation.root || (runtime.stack_name ?? "production") !== service.name) throw new Error("Selected Host runtime belongs to another package/config/stack; no changes made.");
      }
      if (process.platform === "darwin" && existsSync(service.plist)) {
        const plist = JSON.parse(checkedRun(spawn, "/usr/bin/plutil", ["-convert", "json", "-o", "-", service.plist], { env: installation.probeEnv }));
        const args = plist.ProgramArguments || []; const pe = plist.EnvironmentVariables || {};
        if (installation.installMode === "macos_standalone_core") {
          const launcherBin = getMacCoreLayoutPaths(installation.coreRoot).launcherBin;
          let parsedConfigDirArg = null;
          let configDirArgValid = true;
          for (let i = 2; i < args.length; i += 1) {
            const token = args[i];
            if (token === "--config-dir") {
              if (parsedConfigDirArg !== null || i + 1 >= args.length || typeof args[i + 1] !== "string" || !args[i + 1].trim()) {
                configDirArgValid = false;
                break;
              }
              parsedConfigDirArg = canonical(resolve(args[i + 1].trim()));
              i += 1;
            } else if (typeof token === "string" && token.startsWith("--config-dir=")) {
              const rawVal = token.slice("--config-dir=".length).trim();
              if (parsedConfigDirArg !== null || !rawVal) {
                configDirArgValid = false;
                break;
              }
              parsedConfigDirArg = canonical(resolve(rawVal));
            }
          }
          const envConfigDir =
            typeof pe.OYSTERUN_CONFIG_DIR === "string" && pe.OYSTERUN_CONFIG_DIR.trim()
              ? canonical(resolve(pe.OYSTERUN_CONFIG_DIR.trim()))
              : null;
          const defaultUserConfigDir = canonical(resolve(join(userInfo().homedir, ".oysterun")));
          const configBindingMatches =
            configDirArgValid &&
            (parsedConfigDirArg === null || parsedConfigDirArg === config) &&
            (envConfigDir === null || envConfigDir === config) &&
            (parsedConfigDirArg !== null || envConfigDir !== null || config === defaultUserConfigDir) &&
            (!pe.HOME || canonical(pe.HOME) === canonical(userInfo().homedir));
          const matchesStandaloneLauncher =
            canonical(args[0] || "") === canonical(launcherBin) &&
            args[1] === "run-host" &&
            configBindingMatches;
          const matchesLegacyScript =
            canonical(args[0] || "") === join(installation.root, "tool_scripts", "run_oysterun_host.sh") &&
            args[args.indexOf("--stack") + 1] === service.name &&
            (!pe.OYSTERUN_CONFIG_DIR || canonical(pe.OYSTERUN_CONFIG_DIR) === config);
          if (plist.Label !== service.label || (!matchesStandaloneLauncher && !matchesLegacyScript)) {
            throw new Error("Selected service definition belongs to another package/config/user; no changes made.");
          }
        } else if (plist.Label !== service.label || canonical(args[0] || "") !== join(installation.root, "tool_scripts", "run_oysterun_host.sh") || args[args.indexOf("--stack") + 1] !== service.name ||
            ![installation.root, join(installation.root, "host-service")].includes(canonical(plist.WorkingDirectory || "")) ||
            (pe.OYSTERUN_CONFIG_DIR && canonical(pe.OYSTERUN_CONFIG_DIR) !== config) || (pe.HOME && canonical(pe.HOME) !== canonical(userInfo().homedir))) {
          throw new Error("Selected service definition belongs to another package/config/user; no changes made.");
        }
      }
    }
    if (process.platform === "darwin") writableRemoval(service.plist, installation.user.uid);
  }
  const home = userInfo().homedir;
  const standaloneLauncherBin =
    installation.installMode === "macos_standalone_core"
      ? getMacCoreLayoutPaths(installation.coreRoot).launcherBin
      : null;
  const launchers = findInstallerLaunchers({
    home,
    uid: installation.user.uid,
    cliModulePaths: [
      ...new Set([
        installation.cli,
        ...(standaloneLauncherBin ? [standaloneLauncherBin] : []),
        join(installation.prefix, "lib", "node_modules", "oysterun", "bin", "oysterun.mjs"),
      ]),
    ],
  });
  const stacksDir = env.OYSTERUN_STACKS_DIR || join(home, ".oysterun-stacks");
  const installerStaging = join(home, ".local", "share", "oysterun", "bootstrap");
  const kept = [`Node.js/npm ${installation.identity.node_realpath}`, ...(existsSync(installerStaging) ? [`installer staging copies ${installerStaging}`] : [])];
  return { ...installation, config, services, stack, launchers, stacksDir, kept };
}

export function verifyUninstallServices(plan, { spawn = spawnSync } = {}) {
  for (const t of plan.services) {
    if (existsSync(t.pidFile) || existsSync(t.originFile) || (process.platform === "darwin" && existsSync(t.plist))) throw new Error(`Service state remains for ${t.name}.`);
    if (Number.isInteger(t.pid) && t.pid > 0) {
      try { process.kill(t.pid, 0); throw new Error(`Service PID ${t.pid} remains alive.`); }
      catch (error) { if (error.code !== "ESRCH") throw error; }
    }
  }
  const source = `source "$1"; shift
for target in "$@"; do
 STACK_NAME="$target"; configure_stack_runtime
 if is_macos && launch_service_is_loaded "$HOST_LABEL"; then echo "Service remains loaded: $HOST_LABEL" >&2; exit 1; fi
 if [[ -n "$HOST_PORT" ]]; then owners="$(listener_pids_for_port "$HOST_PORT")"; [[ -z "$owners" ]] || { echo "Service port remains occupied: $HOST_PORT" >&2; exit 1; }; fi
done`;
  checkedRun(spawn, "/bin/bash", ["--noprofile", "--norc", "-eu", "-c", source, "--", join(plan.root, "tool_scripts", "oysterun_service_common.sh"), ...plan.services.map(t => t.name)], { env: buildUninstallProbeEnvironment(plan.childEnv), cwd: plan.root });
}

// P369: the Cloud registration is retired with this Host's own credential
// before the service stops and the credential is deleted. A Cloud that is
// unreachable or rejects the request does not stop the uninstall; the result
// says the registration was not retired and why.
function cloudRetirementLine(cloud) {
  if (cloud.status === "retired") return `Cloud registration: retired (Host ${cloud.host_id}).`;
  if (cloud.status === "already_retired") return "Cloud registration: already retired.";
  if (cloud.status === "not_registered") return "Cloud registration: none (this Host was not registered).";
  return `Cloud registration not retired: ${cloud.reason}`;
}

export async function executeCompleteUninstall(plan, { retireCloud, spawn = spawnSync, remove = rmSync, verifyServices = verifyUninstallServices, log = console.log } = {}) {
  if (typeof retireCloud !== "function") throw new Error("Complete uninstall requires the Cloud retirement step.");
  const steps = { cloud: "incomplete", service: "incomplete", services: Object.fromEntries(plan.services.map(t => [t.name, "incomplete"])), config: "incomplete", cli: "incomplete", launchers: "incomplete", userData: "preserved" };
  let current = "cloud";
  let cloud = null;

  // P879 §09.1–09.2: Dedicated locked standalone macOS Core removal branch.
  // NEVER invokes `npm uninstall`, NEVER deletes config before lock + coexistence recheck,
  // rechecks sibling Host references under lock before pruning Core versions, and retains
  // shared binaries/launchers referenced by sibling Hosts.
  if (plan.installMode === "macos_standalone_core") {
    const coreRoot = plan.coreRoot;
    const localHostId = readLocalHostIdFromConfigDir(plan.config);
    const expectedCatalogGeneration = plan.coreCoexistence?.catalogGeneration ?? null;
    const preflightCoexistence = inspectMacCoreUninstallCoexistence({
      coreRoot,
      configDir: plan.config,
      localHostId,
      uid: plan.user?.uid ?? null,
      expectedCatalogGeneration,
    });
    if (!preflightCoexistence.allowed) {
      log(`Complete uninstall failed at preflight: ${preflightCoexistence.reason}`);
      return { exitCode: 1, steps, cloud, error: preflightCoexistence.reason };
    }
    const lock = acquireOrderedOperationLocks(coreRoot, [
      { kind: "catalog", key: "account" },
      { kind: "host", key: preflightCoexistence.opaqueHostId },
    ]);
    try {
      current = "coexistence_recheck";
      const lockedCoexistence = inspectMacCoreUninstallCoexistence({
        coreRoot,
        configDir: plan.config,
        localHostId,
        uid: plan.user?.uid ?? null,
        expectedCatalogGeneration,
      });
      if (!lockedCoexistence.allowed) {
        throw new Error(lockedCoexistence.reason);
      }

      current = "cloud";
      cloud = await retireCloud();
      steps.cloud = cloud.status;
      log(cloudRetirementLine(cloud));

      current = "service";
      const launchAgentsDir = plan.childEnv?.OYSTERUN_MAC_LAUNCH_AGENTS_DIR
        ? resolve(plan.childEnv.OYSTERUN_MAC_LAUNCH_AGENTS_DIR)
        : join(userInfo().homedir, "Library", "LaunchAgents");
      const serviceLabel = computeMacHostServiceLabel({ configDir: plan.config, localHostId, env: plan.childEnv });
      const triggerLabel = computeMacLoginTriggerLabel(serviceLabel);
      try {
        const updatedLogin = markMacLoginServiceInstalled({
          configDir: plan.config,
          localHostId,
          coreRoot,
          env: plan.childEnv,
          installed: false,
        });
        reconcileMacLoginAgents({ state: updatedLogin, configDir: plan.config, coreRoot, env: plan.childEnv });
      } catch {
        // Continue explicit plist cleanup below.
      }
      for (const label of [triggerLabel, serviceLabel]) {
        const plistPath = join(launchAgentsDir, `${label}.plist`);
        if (process.platform === "darwin" && plan.childEnv?.OYSTERUN_DISABLE_LIVE_LAUNCHCTL !== "1") {
          spawn("/bin/launchctl", ["bootout", `gui/${plan.user.uid}/${label}`], { encoding: "utf8", env: plan.childEnv });
        }
        if (existsSync(plistPath)) {
          remove(plistPath, { force: true });
        }
      }
      for (const target of plan.services) {
        if (Number.isInteger(target.pid) && target.pid > 0) {
          try { process.kill(target.pid, "SIGTERM"); } catch { /* already exited */ }
        }
        for (const f of [target.pidFile, target.originFile, target.plist]) {
          if (f && existsSync(f)) remove(f, { force: true });
        }
        verifyServices({ ...plan, services: [target] }, { spawn });
        steps.services[target.name] = "removed/absent";
      }
      steps.service = "removed/absent";

      // Remove this Host binding from catalog.json under lock before removing config.
      current = "config";
      const catalog = readMacCoreCatalog(coreRoot);
      const nextHosts = {};
      for (const [k, entry] of Object.entries(catalog.hosts || {})) {
        if (!entry) continue;
        if (k === lockedCoexistence.opaqueHostId || entry.config_dir === plan.config) continue;
        nextHosts[k] = entry;
      }
      const remainingHosts = Object.values(nextHosts);
      const nextDefaultDigest = remainingHosts.length > 0
        ? (remainingHosts.some((h) => h.active_version_digest === catalog.default_version_digest)
            ? catalog.default_version_digest
            : remainingHosts[0].active_version_digest || null)
        : null;
      writeMacCoreCatalog(coreRoot, {
        ...catalog,
        default_version_digest: nextDefaultDigest,
        hosts: nextHosts,
      });
      const hostMetaDir = join(getMacCoreLayoutPaths(coreRoot).hostsDir, lockedCoexistence.opaqueHostId);
      if (existsSync(hostMetaDir)) {
        remove(hostMetaDir, { recursive: true, force: true });
      }
      remove(plan.config, { recursive: true, force: true });
      if (existsSync(plan.config)) throw new Error("Selected config directory remains.");
      steps.config = "removed/absent";

      // Recheck sibling references under lock: prune ONLY unreferenced Core versions;
      // retain shared Core versions & launcher whenever any sibling Host remains.
      current = "cli";
      const siblingCoexistence = inspectMacCoreUninstallCoexistence({
        coreRoot,
        configDir: plan.config,
        localHostId,
        uid: plan.user?.uid ?? null,
      });
      const pruned = pruneUnreferencedCoreVersions(coreRoot, {
        keepDigests: siblingCoexistence.retainedDigests || [],
      });
      if (remainingHosts.length > 0 || siblingCoexistence.sharedCoreRetained) {
        steps.cli = "retained_for_sibling_host";
        steps.launchers = "retained_for_sibling_host";
      } else {
        const layout = getMacCoreLayoutPaths(coreRoot);
        if (existsSync(layout.launcherBin)) remove(layout.launcherBin, { force: true });
        steps.cli = "removed/absent";
        current = "launchers";
        const leftovers = removeInstallerLeftovers(plan, { remove });
        steps.launchers = leftovers.needsAdmin.length ? "needs administrator" : "removed/absent";
      }
      try {
        pruneUnusedPrivateTmuxRuntimes({ sharedSocketRoot: join(userInfo().homedir, ".otx") });
      } catch {
        // Best-effort post-uninstall cache prune.
      }
      log(
        `Complete standalone uninstall succeeded: service removed, configuration removed, ` +
          `Core=${steps.cli} (pruned=${pruned.removed.length}); user data preserved. ${cloudRetirementLine(cloud)}`
      );
      return {
        exitCode: 0,
        steps,
        cloud,
        standalone: {
          sharedCoreRetained: remainingHosts.length > 0,
          retainedDigests: siblingCoexistence.retainedDigests || [],
          prunedDigests: pruned.removed,
        },
      };
    } catch (error) {
      log(`Complete uninstall failed at ${current}: ${error.message}`);
      log(`Services: ${Object.entries(steps.services).map(([name, status]) => `${name}=${status}`).join("; ")}.`);
      log(`Completed/incomplete steps: Cloud registration=${steps.cloud}; service=${steps.service}; config=${steps.config}; CLI=${steps.cli}; launchers=${steps.launchers}; user data=${steps.userData}.`);
      return { exitCode: 1, steps, cloud, error: error.message };
    } finally {
      lock.release();
    }
  }

  try {
    cloud = await retireCloud();
    steps.cloud = cloud.status;
    log(cloudRetirementLine(cloud));
    current = "service";
    for (const target of plan.services) {
      checkedRun(spawn, "/bin/bash", [join(plan.root, "tool_scripts", "oysterun_release_service.sh"), "uninstall", "--stack", target.name], { env: plan.childEnv, cwd: plan.root, stdio: "inherit" });
      verifyServices({ ...plan, services: [target] }, { spawn });
      steps.services[target.name] = "removed/absent";
    }
    steps.service = "removed/absent";
    current = "config";
    remove(plan.config, { recursive: true, force: true });
    if (existsSync(plan.config)) throw new Error("Selected config directory remains.");
    steps.config = "removed/absent";
    current = "cli";
    // Recheck the exact installation after earlier work; never switch prefixes.
    if (realpathSync(plan.cli) !== plan.cli || canonical(plan.bin) !== plan.cli || realpathSync(plan.root) !== plan.root) throw new Error("Launching CLI identity changed during cleanup.");
    if (createHash("sha256").update(readFileSync(join(plan.root, "package.json"))).digest("hex") !== plan.manifestSha256) throw new Error("Launching package changed during cleanup.");
    assertNodeNpmRuntimeIdentityMatches(plan.identity, resolveNodeNpmRuntimeIdentity({ nodeBin: plan.identity.node_path, npmCli: plan.identity.npm_cli_path, env: buildUninstallProbeEnvironment(plan.childEnv), spawnSyncFn: spawn }));
    checkedRun(spawn, plan.identity.node_path, [plan.identity.npm_cli_path, "uninstall", ...plan.npmArgs, "oysterun"], { env: plan.childEnv, cwd: plan.prefix, stdio: "inherit" });
    if (existsSync(plan.root) || existsSync(plan.bin) || (() => { try { lstatSync(plan.bin); return true; } catch (e) { if (e.code === "ENOENT") return false; throw e; } })()) throw new Error("npm completed but the exact Oysterun package/bin remains.");
    steps.cli = "removed/absent";
    try {
      pruneUnusedPrivateTmuxRuntimes({ sharedSocketRoot: join(userInfo().homedir, ".otx") });
    } catch {
      // Best-effort post-uninstall cache prune; never blocks or fails completed removal.
    }
    current = "launchers";
    const leftovers = removeInstallerLeftovers(plan, { remove });
    steps.launchers = leftovers.needsAdmin.length ? "needs administrator" : "removed/absent";
    log(`Complete uninstall succeeded: service removed, configuration removed, CLI removed; user data preserved. ${cloudRetirementLine(cloud)}`);
    if (leftovers.removed.length) log(`Launchers removed: ${leftovers.removed.join(", ")}.`);
    if (leftovers.needsAdmin.length) log(`Launchers not removed (owned by an administrator; this command never uses sudo): ${leftovers.needsAdmin.join(", ")}. Remove with: sudo rm ${leftovers.needsAdmin.join(" ")}`);
    if (plan.kept?.length) log(`Kept (this command never removes them): ${plan.kept.join("; ")}.`);
    return { exitCode: 0, steps, cloud };
  } catch (error) {
    log(`Complete uninstall failed at ${current}: ${error.message}`);
    log(`Services: ${Object.entries(steps.services).map(([name, status]) => `${name}=${status}`).join("; ")}.`);
    log(`Completed/incomplete steps: Cloud registration=${steps.cloud}; service=${steps.service}; config=${steps.config}; CLI=${steps.cli}; launchers=${steps.launchers}; user data=${steps.userData}.`);
    return { exitCode: 1, steps, cloud, error: error.message };
  }
}
