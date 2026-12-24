// P226 render-bundle construction, extracted without changing its invariants.
import { readFileSync, realpathSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { getNodeNpmRuntimeIdentityPath } from "./node-npm-runtime-identity.mjs";
import {
  extractNonProductionServiceIsolation,
  serviceDefinitionLaunchPathEntries,
} from "./service-definition-migration.mjs";

export function getServiceDefinitionIdentity({ stackName, configDir: inputConfigDir, homeDir = homedir() }) {
  const production = stackName === "production";
  const configDir = resolve(inputConfigDir);
  const stackRoot = production ? configDir : dirname(configDir);
  const logDir = production ? join(configDir, "logs") : join(stackRoot, "logs");
  const serviceLabel = production ? "com.oysterun.host" : `com.oysterun.host.${stackName}`;
  const stackKind = stackName === "production"
    ? "preset"
    : "custom";
  return {
    production,
    configDir,
    stackRoot,
    logDir,
    hostLog: join(logDir, stackKind === "custom" ? `oysterun-host-${stackName}.log` : "oysterun-host.log"),
    serviceLabel,
    stackKind,
    definitionPath: join(homeDir, "Library", "LaunchAgents", `${serviceLabel}.plist`),
  };
}

export function buildServiceRenderBundle({
  toolchain,
  stackName,
  registry,
  packageRoot, packageVersion, configDir, configPath, port,
  environment = process.env, homeDir = homedir(), identityPath = getNodeNpmRuntimeIdentityPath(configDir),
}) {
  const identity = getServiceDefinitionIdentity({ stackName, configDir, homeDir });
  const manifestRaw = readFileSync(join(packageRoot, "package.json"), "utf8");
  const manifest = JSON.parse(manifestRaw);
  const versionOwned = manifest.oysterun_service_definition || {};
  const isolation = extractNonProductionServiceIsolation(environment, {
    production: identity.production,
    stackKind: identity.stackKind,
  });
  return {
    schema_version: 1,
    artifact: {
      package_root: resolve(packageRoot),
      package_realpath: realpathSync(packageRoot),
      package_version: packageVersion,
      integrity_sha256: createHash("sha256").update(manifestRaw).digest("hex"),
    },
    host: {
      launch_domain: `gui/${process.getuid?.() ?? 0}`,
      user: environment.USER || "unknown",
      stack_name: stackName,
      port,
      config_dir: identity.configDir,
      stack_root: identity.stackRoot,
      log_dir: identity.logDir,
      host_log: identity.hostLog,
      service_label: identity.serviceLabel,
      stack_kind: identity.stackKind,
      production: identity.production,
    },
    runtime: {
      identity_path: identityPath,
      node_path: toolchain.node_path,
      node_realpath: toolchain.node_realpath,
      node_version: toolchain.node_version,
      node_abi: toolchain.node_abi,
      npm_cli_path: toolchain.npm_cli_path,
      npm_cli_realpath: toolchain.npm_cli_realpath,
      npm_version: toolchain.npm_version,
      platform: toolchain.platform,
      architecture: toolchain.architecture,
      toolchain_identity_digest: toolchain.toolchain_identity_digest,
    },
    update: {
      registry_authority: registry.source,
      registry_url: registry.override_active ? registry.url : null,
      state_path: environment.OYSTERUN_UPDATE_REGISTRY_STATE_PATH || null,
    },
    ...(isolation ? { isolation } : {}),
    provider_resolution: {
      // P659: provider folders are resolved at launch, never frozen here.
      path_entries: serviceDefinitionLaunchPathEntries(toolchain.node_path),
      environment: {},
    },
    version_owned: {
      environment: versionOwned.environment || {},
      top_level: versionOwned.top_level || {},
      run_at_load: versionOwned.run_at_load ?? true,
      keep_alive: versionOwned.keep_alive ?? true,
      throttle_interval: versionOwned.throttle_interval ?? 10,
    },
  };
}

