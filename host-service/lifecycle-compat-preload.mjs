// Host-only observation; lifecycle children receive only the exact renderer
// bridge. Provider children receive neither NODE_OPTIONS nor this observer.
import { channel } from 'node:diagnostics_channel';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import childProcess from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readCompatibility, assertCompatibilityProcess } from './lifecycle-compatibility.mjs';
import { readContinuity } from './lifecycle-continuity.mjs';
import { ensureContinuityProbeGrant, fetchContinuityObservation, removeContinuityProbeGrant } from './lifecycle-continuity-probe.mjs';
import { readContinuityUserPath, recordContinuityUserPath } from './lifecycle-user-path.mjs';

export function installResponseObserver(bound, dependencies = {}) {
  const d = bound.descriptor;
  const observe = dependencies.observe || fetchContinuityObservation;
  const responseChannel = dependencies.channel || channel('http.server.response.finish');
  let active = true, inFlight = false;
  const unsubscribe = () => { active = false; responseChannel.unsubscribe(onResponse); };
  async function onResponse({ request }) {
    if (!active || inFlight || !request || /^\/(health|admin\/lifecycle-qualification)(?:\?|$)/.test(request.url || '')) return;
    inFlight = true;
    try {
      readCompatibility(bound.path); // Changed descriptor/dependencies never authorize evidence.
      const receipt = readContinuity(d.receipt_path, d.operation_id);
      const expected = readContinuityUserPath(d.receipt_path, receipt);
      if (!['COMMITTED','CLEANED','ROLLED_BACK_HEALTHY','TARGET_RETAINED'].includes(receipt.state) || !receipt.snapshot_replay_retired_at) return;
      if (expected?.status === 'verified') { removeContinuityProbeGrant(d.config_dir, d.observation_id); unsubscribe(); return; }
      if (expected?.status !== 'pending' || expected.pid !== process.pid || expected.origin !== d.origin) return;
      ensureContinuityProbeGrant(d.config_dir, d.observation_id);
      const observation = await observe({ configDir: d.config_dir, operationId: d.observation_id, origin: d.origin, timeoutMs: 5000 });
      const proof = observation.authenticated_user_path;
      const observedOrigin = new URL(observation.host.managed_endpoint || `http://127.0.0.1:${observation.host.port}`).origin;
      if (observedOrigin !== d.origin || observation.host.version !== receipt.source.version ||
          observation.host.pid !== process.pid || observation.host.config_dir !== d.config_dir ||
          observation.host.package_root !== d.package_root || observation.host.runtime_identity_digest !== d.runtime_identity_digest ||
          observation.host.service_definition_sha256 !== d.definition_sha256 || observation.route.origin !== d.origin ||
          observation.route.operation_id !== d.observation_id || !proof || proof.pid !== process.pid) return;
      // The old Host selects its configured route Map entry; no Dashboard auth
      // is performed by this request. This function only writes the sidecar.
      if (recordContinuityUserPath(d.receipt_path, d.operation_id, { ...proof, origin: d.origin })) {
        removeContinuityProbeGrant(d.config_dir, d.observation_id);
        unsubscribe();
      }
    } catch { /* One failed event stays pending. No retry timer or mutation. */ }
    finally { inFlight = false; }
  }
  responseChannel.subscribe(onResponse);
  return { unsubscribe, state: () => ({ active, inFlight }) };
}

export function installLifecycleChildBridge(bound) {
  const d = bound.descriptor;
  const allowed = new Set(['preflight_oysterun_restart.sh', 'oysterun_update_restart_runner.mjs', 'install_oysterun_update.mjs']
    .map(name => join(d.package_root, 'tool_scripts', name)));
  for (const key of ['spawn', 'spawnSync']) {
    const original = childProcess[key];
    childProcess[key] = function(command, args, options) {
      if (Array.isArray(args) && allowed.has(args[0]) && options?.cwd === d.package_root &&
          options.env?.OYSTERUN_CONFIG_DIR === d.config_dir &&
          (command === '/bin/bash' || command === d.node_realpath)) {
        readCompatibility(bound.path);
        options = { ...options, env: { ...options.env, NODE_OPTIONS: d.preload } };
      }
      return original.call(this, command, args, options);
    };
  }
  syncBuiltinESMExports();
}

if (process.env.NODE_OPTIONS?.includes(import.meta.url)) {
  const bound = readCompatibility(join(dirname(fileURLToPath(import.meta.url)), 'descriptor.json'));
  const d = bound.descriptor;
  const bridges = new Map(['service-definition-migration.mjs', 'lifecycle-continuity-projection.mjs'].map(name =>
    [pathToFileURL(join(d.package_root, 'host-service', name)).href, pathToFileURL(join(bound.root, name)).href]));
  registerHooks({ resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context);
    const bridged = bridges.get(result.url.split('?')[0]);
    if (bridged) return { ...result, url: bridged, shortCircuit: true };
    return result;
  } });
  if (resolve(process.argv[1] || '') === join(d.package_root, 'host-service/server.mjs')) {
    assertCompatibilityProcess(bound);
    delete process.env.NODE_OPTIONS;
    // fork inherits execArgv as well as env. The observer must never propagate.
    process.execArgv = process.execArgv.filter(arg => !arg.includes('lifecycle-compat-preload.mjs'));
    installLifecycleChildBridge(bound);
    installResponseObserver(bound);
  }
}
