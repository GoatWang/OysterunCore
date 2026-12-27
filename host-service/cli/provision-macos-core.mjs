#!/usr/bin/env node
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  provisionStandaloneMacCore,
  resolveDefaultMacConfigDir,
  resolveMacOsCoreRoot,
} from "../macos-core-target.mjs";

// P879 §01-03: CLI entrypoint invoked by OysterunHostApp and install.sh to
// atomically seed/adopt ~/Library/Application Support/Oysterun/Core/ (0700/0600)
// without downgrading an already-active newer compatible Core version.

function parseArgs(argv) {
  const out = {
    coreRoot: null,
    sourceRuntimeDir: null,
    sourceLauncherBin: null,
    configDir: null,
    localHostId: null,
    channel: null,
    appBundlePath: null,
    serviceLabel: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    if (arg === "--core-root") out.coreRoot = next();
    else if (arg === "--source-runtime") out.sourceRuntimeDir = next();
    else if (arg === "--source-launcher") out.sourceLauncherBin = next();
    else if (arg === "--config-dir") out.configDir = next();
    else if (arg === "--local-host-id") out.localHostId = next();
    else if (arg === "--channel") out.channel = next();
    else if (arg === "--app-bundle") out.appBundlePath = next();
    else if (arg === "--service-label") out.serviceLabel = next();
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

try {
  const opts = parseArgs(process.argv.slice(2));
  const coreRoot = resolveMacOsCoreRoot({ coreRoot: opts.coreRoot });
  const configDir = opts.configDir
    ? resolve(opts.configDir)
    : process.env.OYSTERUN_CONFIG_DIR
      ? resolve(process.env.OYSTERUN_CONFIG_DIR)
      : resolveDefaultMacConfigDir();
  if (!opts.sourceRuntimeDir) {
    throw new Error("--source-runtime is required");
  }
  const sourceRuntimeDir = resolve(opts.sourceRuntimeDir);
  const sourceLauncherBin = opts.sourceLauncherBin ? resolve(opts.sourceLauncherBin) : null;
  if (sourceLauncherBin && !existsSync(sourceLauncherBin)) {
    throw new Error(`Source launcher binary not found: ${sourceLauncherBin}`);
  }
  const result = provisionStandaloneMacCore({
    coreRoot,
    sourceRuntimeDir,
    sourceLauncherBin,
    configDir,
    localHostId: opts.localHostId,
    channel: opts.channel,
    appBundlePath: opts.appBundlePath,
    serviceLabel: opts.serviceLabel,
  });
  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        provisioned: result.provisioned,
        adopted_existing: result.adoptedExisting,
        core_root: result.coreRoot,
        launcher_bin: result.launcherBin,
        opaque_host_id: result.opaqueHostId,
        digest: result.digest,
        version: result.version,
        channel: result.channel,
        node_bin: result.versionPaths.nodeBin,
        cli_path: result.versionPaths.cliPath,
        app_dir: result.versionPaths.appDir,
        catalog_generation: result.catalogGeneration,
      },
      null,
      2
    )}\n`
  );
} catch (error) {
  process.stderr.write(
    `${JSON.stringify({ ok: false, code: error?.code || "provision_failed", error: error?.message || String(error) })}\n`
  );
  process.exit(1);
}
