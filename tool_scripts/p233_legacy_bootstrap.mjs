#!/usr/bin/env node
// One-time 1.5.7 -> reviewed beta adapter. This is intentionally not exposed
// through oysterun's public command table or Host Preferences.
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  continuityDigest, continuityFailure, continuityReceiptPath, prepareContinuity,
  bindFreshContinuityBaseline, readContinuity, writeContinuityAtomic, recordContinuityRecovery,
  qualifyContinuitySessions,
} from "../host-service/lifecycle-continuity.mjs";
import { digestContinuityPackage, finalizeContinuityAssets } from "../host-service/lifecycle-continuity-assets.mjs";
import { createContinuityProbeGrant, fetchContinuityObservation } from "../host-service/lifecycle-continuity-probe.mjs";
import { resolveNodeNpmRuntimeIdentity, buildNodeNpmChildEnvironment } from "../host-service/node-npm-runtime-identity.mjs";
import { buildServiceRenderBundle, getServiceDefinitionIdentity } from "../host-service/lifecycle-service-render-bundle.mjs";
import { assertServiceMigrationInvariants, commitServiceDefinitionMigration, renderServiceDefinition } from "../host-service/service-definition-migration.mjs";
import { readHostRuntimeMetadata } from "../host-service/host-runtime-diagnostics.mjs";
import { readHostRestartRestoreState } from "../host-service/restart-restore-state.mjs";
import { readUpdateOperationState, writeUpdateOperationState } from "../host-service/update-reminder-state.mjs";
import { installOysterunUpdate } from "./install_oysterun_update.mjs";
import { runServiceCommand } from "./oysterun_update_restart_runner.mjs";
import { inspectContinuityListener, runContinuityTransaction } from "./oysterun_continuity_transaction.mjs";
import { compareOysterunSemver } from "../host-service/npm-update-policy.mjs";

const SCRIPT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fail = (check, message) => { throw continuityFailure("legacy_bootstrap", check, message); };
const inside = (parent, child) => { const r = relative(parent, child); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };
function privateJson(path, { requirePrivate = true } = {}) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || (requirePrivate && (stat.mode & 0o077))) fail("private_plan", "Plan and authentication input must be private regular files.");
  return JSON.parse(readFileSync(path, "utf8"));
}

export function validateP233BootstrapPlan(path, sha256, { controllerRoot = SCRIPT_ROOT } = {}) {
  if (!isAbsolute(path) || !/^[a-f0-9]{64}$/.test(sha256 || "") || continuityDigest(readFileSync(path)) !== sha256) fail("plan_hash", "The exact reviewed plan hash is required.");
  const p = privateJson(path);
  if (p.schema !== "oysterun.p233.legacy_bootstrap.v1" || p.source_version !== "1.5.7" ||
      !/^1\.6\.0-beta\.\d+$/.test(p.target_version || "") || compareOysterunSemver(p.target_version, "1.6.0-beta.2") !== 1) fail("version_boundary", "P233 only migrates 1.5.7 to the exact newly reviewed 1.6.0 beta.");
  for (const key of ["prefix", "config_dir", "browser_root", "controller_root", "artifact_path", "credential_path", "node_bin", "npm_cli", "service_definition_path"]) {
    if (!isAbsolute(p[key] || "")) fail("absolute_geometry", `The reviewed ${key} must be absolute.`);
  }
  if (!/^[A-Za-z0-9-]+$/.test(p.operation_id || "") || !Number.isInteger(p.port) || p.port < 1 || p.port > 65535) fail("operation_geometry", "Operation identity or exact port is invalid.");
  if (resolve(controllerRoot) !== p.controller_root || inside(p.prefix, p.controller_root) || inside(p.prefix, p.artifact_path) ||
      inside(p.prefix, path) || inside(p.prefix, p.credential_path)) fail("external_control_plane", "Controller, plan, artifact and authentication input must remain outside the active npm prefix.");
  if (p.mode === "production") {
    if (p.prefix !== "/opt/homebrew" || p.port !== 8802 || p.stack !== "production" ||
        p.node_bin !== "/opt/homebrew/opt/node@22/bin/node" ||
        p.npm_cli !== "/opt/homebrew/opt/node@22/lib/node_modules/npm/bin/npm-cli.js" ||
        p.config_dir !== join(p.owner_home, ".oysterun") || p.production_release !== "OWNER_RELEASED_P233_EXACT_ARTIFACT" ||
        p.legacy_maintenance_window?.session_lifecycle_quiesced !== true) fail("production_boundary", "Production requires the exact reviewed legacy geometry, released artifact plan and an exclusive Session lifecycle maintenance window.");
  } else if (p.mode === "task_owned") {
    const owner = privateJson(p.ownership_path);
    if (owner.task !== "P233" || p.port === 8802 || p.stack === "production" ||
        !inside(owner.task_root, p.prefix) || !inside(owner.task_root, p.config_dir) || !inside(owner.task_root, p.browser_root) ||
        owner.prefix !== p.prefix || owner.config_dir !== p.config_dir || owner.port !== p.port || owner.stack !== p.stack ||
        owner.service_definition !== p.service_definition_path) fail("task_ownership", "Rehearsal must bind only fresh P233 task-owned resources.");
  } else fail("mode", "The plan must explicitly select production or task_owned.");
  const service = getServiceDefinitionIdentity({ stackName: p.stack, configDir: p.config_dir, homeDir: p.owner_home });
  if (service.definitionPath !== p.service_definition_path || service.serviceLabel !== p.service_label) fail("definition_geometry", "The service definition does not match the canonical stack geometry.");
  if (continuityDigest(readFileSync(p.artifact_path)) !== p.artifact_sha256 || digestContinuityPackage(p.controller_root) !== p.controller_tree_sha256) fail("artifact_hash", "Reviewed artifact or immutable external controller changed.");
  const manifest = spawnSync("/usr/bin/tar", ["-xOf", p.artifact_path, "package/package.json"], { encoding: "utf8" });
  if (manifest.status !== 0 || JSON.parse(manifest.stdout).version !== p.target_version) fail("artifact_version", "Artifact manifest does not match the exact reviewed target.");
  const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: p.node_bin, npmCli: p.npm_cli });
  if (!/^v22\./.test(identity.node_version) || identity.toolchain_identity_digest !== p.runtime_identity_digest ||
      realpathSync(process.execPath) !== identity.node_realpath) fail("node22_identity", "Controller and Host require the exact reviewed Node 22/npm runtime identity.");
  const rawConfig = JSON.parse(readFileSync(join(p.config_dir, "config.json"), "utf8"));
  // Historical setup writes this existing identity with its own mode. Do not
  // reconfigure the Host merely to read it; new control inputs stay private.
  const cloudIdentity = privateJson(join(p.config_dir, "cloud_identity.json"), { requirePrivate: false });
  const config = { ...rawConfig, device_id: cloudIdentity.host_id || cloudIdentity.device_id || rawConfig.device_id };
  if (config.device_id !== p.device_id || realpathSync(config.default_browse_path) !== p.browser_root ||
      config.managed_endpoint !== p.managed_endpoint || !p.managed_endpoint?.startsWith("https://")) fail("host_identity", "Existing device, Browser Root or managed route differs from the reviewed plan.");
  return { plan: p, identity, config, path, sha256 };
}

export function createNormalHostReader(plan) {
  const credentials = privateJson(plan.credential_path);
  if (typeof credentials.username !== "string" || typeof credentials.password !== "string") fail("normal_login_input", "Provide normal Host username/password in the private authentication input.");
  return async (origin, pathname, { method = "GET", body } = {}) => {
    if (![new URL(plan.managed_endpoint).origin, `http://127.0.0.1:${plan.port}`].includes(origin)) fail("read_origin", "Read target is outside the retained Host routes.");
    const login = await fetch(new URL("/auth/login", origin), { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(credentials), redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (!login.ok) throw continuityFailure("authentication", "http_status", `Normal Host login returned HTTP ${login.status}.`);
    const authenticated = await login.json();
    if (!authenticated.token) fail("login_token", "Normal Host login did not issue a session token.");
    const response = await fetch(new URL(pathname, origin), { method, headers: { Authorization: `Bearer ${authenticated.token}`, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}), redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw continuityFailure("legacy_read", "http_status", `Bounded Host operation returned HTTP ${response.status}.`);
    return response.json();
  };
}

export function createP233LegacyObservation({ plan, identity, config, readNormal }) {
  return async ({ origin, retained = null }) => {
    const metadata = readHostRuntimeMetadata(plan.config_dir);
    const pids = inspectContinuityListener(plan.port);
    if (pids.length !== 1 || pids[0] !== metadata?.pid || metadata.port !== plan.port ||
        metadata.config_dir !== plan.config_dir || metadata.node_npm_identity_digest !== identity.toolchain_identity_digest) fail("legacy_runtime_identity", "Live legacy Host does not match its retained process/runtime authority.");
    const rows = (await readNormal(origin, "/sessions?include_previews=false")).sessions;
    const sessions = [];
    for (const row of rows.filter((row) => row.alive || row.ready)) {
      const id = row.sessionId || row.id;
      const status = await readNormal(origin, `/session/status?session_id=${encodeURIComponent(id)}`);
      const prior = retained?.sessions.find((entry) => entry.session_id === id);
      let anchors = prior?.history_anchors;
      if (!anchors) {
        const tail = await readNormal(origin, `/session/messages?session_id=${encodeURIComponent(id)}&agent_id=${encodeURIComponent(status.agent_id)}&recent_tail=true&limit=2`);
        anchors = tail.messages.map((message) => ({ event_id: message.matrix_event_id }));
      }
      const history = [];
      for (const anchor of anchors) {
        const context = await readNormal(origin, `/session/messages-around?session_id=${encodeURIComponent(id)}&event_id=${encodeURIComponent(anchor.event_id)}&before=0&after=0`);
        if (!context.target_found) fail("legacy_history", "A retained committed Matrix anchor is missing.");
        history.push({ event_id: anchor.event_id, sha256: continuityDigest(context.target_message) });
      }
      sessions.push({ session_id: id, agent_id: status.agent_id, agent_folder: realpathSync(status.cwd), provider: status.provider,
        provider_resume_id: status.provider_resume_id, provider_thread_id: status.provider_thread_id || status.provider_resume_id,
        alive: status.alive, ready: status.ready, history_anchors: history });
    }
    const host = { version: metadata.package_version, pid: metadata.pid, port: metadata.port, stack: plan.stack,
      package_root: metadata.repo_root,
      process_cwd: (() => {
        const cwd = spawnSync("/usr/sbin/lsof", ["-a", "-p", String(metadata.pid), "-d", "cwd", "-Fn"], { encoding: "utf8" });
        const values = cwd.stdout.split("\n").filter((line) => line.startsWith("n")).map((line) => line.slice(1));
        if (cwd.status !== 0 || values.length !== 1) fail("legacy_process_cwd", "Cannot prove the exact legacy process cwd.");
        return values[0];
      })(),
      node_version: metadata.node_version, runtime_identity_digest: metadata.node_npm_identity_digest,
      device_id: config.device_id, config_dir: plan.config_dir, host_folder: plan.config_dir, browser_root: plan.browser_root,
      managed_endpoint: plan.managed_endpoint,
      service_definition_path: plan.service_definition_path, service_definition_sha256: continuityDigest(readFileSync(plan.service_definition_path)) };
    const restore = readHostRestartRestoreState({ configDir: plan.config_dir });
    return { host, sessions, baseline: { host, sessions, captured_at: new Date().toISOString() },
      restore_result: restore?.restore_result, restart_state: restore?.state, restart_id: restore?.restart_id,
      authenticated_user_path: { pid: metadata.pid }, route: { origin, device_id: plan.device_id,
        operation_id: plan.operation_id, authenticated: true, http_status: 200, authentication: "normal_dashboard_login" } };
  };
}

export async function executeP233Bootstrap(action, reviewed) {
  if (!["forward", "recover", "rollback", "finalize"].includes(action)) fail("action", "Use exactly forward, recover, rollback or finalize.");
  const { plan: p, identity, config } = reviewed;
  const activeRoot = join(p.prefix, "lib", "node_modules", "oysterun");
  const path = continuityReceiptPath(p.config_dir, p.operation_id);
  const resultPath = join(p.config_dir, "operation_logs", `p233-${p.operation_id}-preparation.json`);
  const healthUrl = `http://127.0.0.1:${p.port}/health`;
  if (action !== "forward") {
    const retained = readContinuity(path, p.operation_id);
    if (retained.reviewed_plan_sha256 !== reviewed.sha256 || retained.controller_tree_sha256 !== p.controller_tree_sha256) fail("recovery_authority", "Every continuation, including finalize, requires the exact original reviewed plan and controller.");
  }
  Object.assign(process.env, buildNodeNpmChildEnvironment(identity, { ...process.env,
    OYSTERUN_CONFIG_DIR: p.config_dir, OYSTERUN_PORT: String(p.port), OYSTERUN_STACK: p.stack,
    OYSTERUN_RELEASE_STACK: p.stack, OYSTERUN_STACKS_DIR: p.stacks_dir,
    OYSTERUN_UPDATE_REGISTRY_URL: p.registry?.override_active ? p.registry.url : "",
    OYSTERUN_UPDATE_REGISTRY_STATE_PATH: p.registry_state_path || "",
  }));
  if (!p.registry_state_path) delete process.env.OYSTERUN_UPDATE_REGISTRY_STATE_PATH;
  if (!p.registry?.override_active) delete process.env.OYSTERUN_UPDATE_REGISTRY_URL;
  if (action === "finalize") return finalizeContinuityAssets({ path, operationId: p.operation_id, configDir: p.config_dir, activePackageRoot: activeRoot });
  const readNormal = createNormalHostReader(p);
  const legacyObserve = createP233LegacyObservation({ plan: p, identity, config, readNormal });
  const observe = async (options) => {
    const metadata = readHostRuntimeMetadata(p.config_dir);
    if (metadata?.package_version === "1.5.7") return legacyObserve({ ...options, retained: readContinuity(path, p.operation_id).baseline });
    await readNormal(options.origin, "/sessions?include_previews=false");
    return fetchContinuityObservation(options);
  };
  if (action === "forward") {
    if (existsSync(path)) fail("existing_operation", "Forward already has a durable operation; use recover with the same reviewed plan.");
    const prior = readUpdateOperationState({ configDir: p.config_dir });
    if (prior.running || prior.continuity_path && !["CLEANED", "ROLLED_BACK_HEALTHY"].includes(readContinuity(prior.continuity_path, prior.operation_id).state)) fail("operation_conflict", "Another running or retained continuity operation owns this Host; no package was changed.");
    const initial = await legacyObserve({ origin: new URL(healthUrl).origin });
    if (initial.host.version !== "1.5.7") fail("legacy_source", "This one-time adapter only starts on the exact 1.5.7 source.");
    if (initial.host.process_cwd !== join(activeRoot, "host-service")) fail("legacy_active_cwd", "Legacy Host must run from its canonical active root before bootstrap.");
    prepareContinuity({ path, operationId: p.operation_id, transactionKind: "legacy_bootstrap",
      source: { version: "1.5.7", runtime_identity_digest: p.runtime_identity_digest,
        package_tree_sha256: digestContinuityPackage(activeRoot), service_definition_sha256: initial.host.service_definition_sha256 },
      target: { version: p.target_version, runtime_identity_digest: p.runtime_identity_digest, artifact_sha256: p.artifact_sha256 }, baseline: initial.baseline,
      authority: { reviewed_plan_sha256: reviewed.sha256, controller_tree_sha256: p.controller_tree_sha256 } });
    createContinuityProbeGrant(p.config_dir, p.operation_id);
    writeContinuityAtomic(path, { ...readContinuity(path, p.operation_id), reviewed_plan_sha256: reviewed.sha256,
      controller_tree_sha256: p.controller_tree_sha256 });
    const sourceBundlePath = `${path}.source-render.json`;
    const sourceBundle = buildServiceRenderBundle({ toolchain: identity, stackName: p.stack, registry: p.registry,
      packageRoot: activeRoot, packageVersion: "1.5.7", configDir: p.config_dir,
      configPath: join(p.config_dir, "config.json"), port: p.port });
    writeContinuityAtomic(sourceBundlePath, sourceBundle);
    try {
      await installOysterunUpdate({ package_spec: p.artifact_path, expected_version: p.target_version,
        active_package_root: activeRoot, node_bin: p.node_bin, npm_cli: p.npm_cli, identity_digest: p.runtime_identity_digest,
        config_dir: p.config_dir, result_path: resultPath, operation_id: p.operation_id, retain_for_restart: "1",
        continuity_path: path, service_definition_path: p.service_definition_path,
        source_service_bundle_path: sourceBundlePath, service_definition_authority_path: join(p.config_dir, "service-definition-authority.json"),
      }, { beforeActivation: async () => {
        // The historical coordinator is asked to prepare while its source
        // package/definition still agree, before the active-root exchange.
        const prepared = await readNormal(new URL(healthUrl).origin, "/admin/restart-prepare", {
          method: "POST", body: { trigger: "p233_one_time_external_bootstrap" } });
        const fresh = await legacyObserve({ origin: new URL(healthUrl).origin });
        bindFreshContinuityBaseline(path, p.operation_id, fresh.baseline, prepared.restart_restore?.restart_id,
          readHostRestartRestoreState({ configDir: p.config_dir }));
        writeUpdateOperationState({ operation_id: p.operation_id, continuity_path: path, status: "restart_scheduled",
          transaction_kind: "update_latest_and_restart", current_version: "1.5.7", target_version: p.target_version,
          restart_id: prepared.restart_restore?.restart_id, running: true, lifecycle_owner_pid: process.pid,
          restart_attempted: false, result_path: resultPath }, { configDir: p.config_dir });
      } });
      const receipt = readContinuity(path, p.operation_id);
      const targetBundle = buildServiceRenderBundle({ toolchain: identity, stackName: p.stack, registry: p.registry,
        packageRoot: activeRoot, packageVersion: p.target_version, configDir: p.config_dir, configPath: join(p.config_dir, "config.json"), port: p.port });
      assertServiceMigrationInvariants(sourceBundle, targetBundle);
      const rendered = renderServiceDefinition(targetBundle);
      const snapshot = JSON.parse(readFileSync(receipt.resources.service_definition_snapshot_path, "utf8"));
      writeContinuityAtomic(path, { ...receipt, target: { ...receipt.target, service_definition_sha256: rendered.sha256 } });
      commitServiceDefinitionMigration({ definitionPath: p.service_definition_path, snapshot, rendered });
      writeContinuityAtomic(join(p.config_dir, "service-definition-authority.json"), {
        schema_version: 1, package_version: p.target_version, package_manifest_sha256: targetBundle.artifact.integrity_sha256,
        service_label: p.service_label, service_definition_path: p.service_definition_path,
        service_definition_sha256: rendered.sha256, runtime_identity_digest: p.runtime_identity_digest, committed_at: new Date().toISOString(),
      });
    } catch (error) { recordContinuityRecovery(path, p.operation_id, error); }
  }
  const retained = readContinuity(path, p.operation_id);
  if (retained.reviewed_plan_sha256 !== reviewed.sha256 || retained.controller_tree_sha256 !== p.controller_tree_sha256) fail("recovery_authority", "Recovery must use the exact original reviewed plan and retained controller.");
  const projection = readUpdateOperationState({ configDir: p.config_dir });
  if (projection.operation_id !== p.operation_id) {
    if (projection.running || projection.continuity_path && !["CLEANED", "ROLLED_BACK_HEALTHY"].includes(readContinuity(projection.continuity_path, projection.operation_id).state)) fail("operation_conflict", "Another retained lifecycle operation owns this Host.");
    // An interrupted PREPARED operation may precede the old coordinator's fresh
    // prepare. Rebind its projection; never mint a new continuity operation.
    writeUpdateOperationState({ operation_id: p.operation_id, continuity_path: path, running: false,
      status: "rollback_failed", transaction_kind: "update_latest_and_restart",
      current_version: "1.5.7", target_version: p.target_version, result_path: resultPath }, { configDir: p.config_dir });
  }
  return runContinuityTransaction({ operation_id: p.operation_id, continuity_path: path, result_path: resultPath,
    active_package_root: activeRoot, config_dir: p.config_dir, node_bin: p.node_bin, npm_cli: p.npm_cli,
    identity_digest: p.runtime_identity_digest, stack: p.stack, health_url: healthUrl, restart_id: retained.restart_id,
    ...(action === "rollback" ? { restore_before_restart: "1" } : {}),
  }, { observeContinuity: observe, runCanonicalService: runServiceCommand,
    beforeForwardRestart: async (receipt) => {
      // 1.5.7 has no Session admission reservation. The one-time released
      // maintenance window is mandatory; this final read also rejects any
      // observed live Sessions change after the pre-activation snapshot.
      const live = await legacyObserve({ origin: new URL(healthUrl).origin, retained: receipt.baseline });
      qualifyContinuitySessions(receipt.baseline.sessions, live.sessions, null, { requireRestore: false });
    },
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, flag, path, hashFlag, sha256, ...extra] = process.argv.slice(2);
  if (flag !== "--plan" || hashFlag !== "--sha256" || extra.length) fail("command_geometry", "Usage: node p233_legacy_bootstrap.mjs <forward|recover|rollback|finalize> --plan <absolute-private-plan> --sha256 <reviewed-plan-sha256>");
  const result = await executeP233Bootstrap(action, validateP233BootstrapPlan(path, sha256));
  process.stdout.write(`${JSON.stringify({ operation_id: result.operation_id, state: result.state, status: result.status })}\n`);
}
