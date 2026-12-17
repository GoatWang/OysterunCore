// Receipt-bound executable dependency for a restored pre-P267 Host. The pointer
// selects an immutable descriptor; it is never an active mutation operation.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, mkdirSync, writeFileSync, rmSync, symlinkSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readContinuity, continuityReceiptPath, prepareContinuity, writeContinuityAtomic, writeContinuityBytesAtomic } from './lifecycle-continuity.mjs';
import { createContinuityProbeGrant } from './lifecycle-continuity-probe.mjs';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => { throw new Error(`p267_compatibility: ${message}`); };
export const compatibilityPointer = config => join(resolve(config), 'lifecycle-compatibility.json');
const legacyNames = ['lifecycle-compatibility.mjs', 'lifecycle-compat-preload.mjs', 'lifecycle-compat-cli.mjs',
  'service-definition-migration.mjs', 'lifecycle-continuity.mjs', 'lifecycle-continuity-probe.mjs',
  'lifecycle-user-path.mjs', 'lifecycle-continuity-projection.mjs', 'restart-restore-state.mjs', 'npm-update-policy.mjs', 'lifecycle-diagnostics.mjs'];
const storageLayoutNames = [...legacyNames, 'storage-layout.mjs', 'atomic-file.mjs'];
const names = [...storageLayoutNames, 'lifecycle-operation-limit.mjs', 'lifecycle-progress.mjs'];
function bytes(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink()) fail('dependency must be a regular file');
  return readFileSync(path);
}
export function readCompatibility(path, seen = new Set()) {
  if (seen.has(path)) fail('cyclic predecessor');
  seen.add(path);
  const descriptor = JSON.parse(bytes(path));
  const d = descriptor;
  if (d.schema !== 'oysterun.lifecycle_compatibility.v1' ||
      path !== join(resolve(d.config_dir), 'lifecycle-compat', d.operation_id, 'descriptor.json') ||
      d.receipt_path !== continuityReceiptPath(d.config_dir, d.operation_id)) fail('descriptor geometry');
  const receipt = readContinuity(d.receipt_path, d.operation_id);
  if (receipt.compatibility?.descriptor_path !== path || receipt.compatibility.sha256 !== hash(bytes(path)) ||
      receipt.source.service_definition_sha256 !== d.source_definition_sha256 ||
      receipt.baseline.host.package_root !== d.package_root || receipt.baseline.host.config_dir !== d.config_dir ||
      receipt.baseline.host.stack !== d.stack || receipt.source.runtime_identity_digest !== d.runtime_identity_digest)
    fail('descriptor receipt binding');
  if (lstatSync(dirname(path)).isSymbolicLink()) fail('dependency directory symlink');
  const inventory = Object.keys(d.files).sort().join();
  // Older receipt-bound inventories remain readable, but new descriptors use names.
  const inventories = [names, storageLayoutNames, legacyNames,
    legacyNames.filter(name => name !== 'lifecycle-continuity-projection.mjs')];
  if (!inventories.some(files => [...files, 'compatible-definition.json'].sort().join() === inventory))
    fail('dependency inventory');
  for (const [name, digest] of Object.entries(d.files)) if (hash(bytes(join(dirname(path), name))) !== digest) fail(`changed dependency ${name}`);
  if (d.predecessor) {
    const prior = readCompatibility(d.predecessor.descriptor_path, seen);
    if (hash(bytes(prior.path)) !== d.predecessor.sha256 || prior.descriptor.config_dir !== d.config_dir ||
        prior.descriptor.definition_sha256 !== d.source_definition_sha256) fail('predecessor binding');
  }
  const definition = JSON.parse(bytes(join(dirname(path), 'compatible-definition.json')));
  if (hash(definition.bytes) !== d.definition_sha256 || definition.sha256 !== d.definition_sha256) fail('definition identity');
  return { descriptor: d, receipt, definition, path, root: dirname(path) };
}
export function readInstalledCompatibility(configDir) {
  const pointer = compatibilityPointer(configDir);
  if (!existsSync(pointer)) return null;
  const selected = JSON.parse(bytes(pointer));
  const bound = readCompatibility(selected.descriptor_path);
  if (bound.descriptor.config_dir !== resolve(configDir) || hash(bytes(bound.path)) !== selected.sha256) fail('installed pointer binding');
  return bound;
}
export function compatibilityRender(base, bundle) {
  const bound = readInstalledCompatibility(bundle.host.config_dir);
  if (!bound || bundle.artifact.package_root !== bound.descriptor.package_root ||
      bundle.artifact.integrity_sha256 !== bound.descriptor.manifest_sha256) return base;
  if (base.sha256 !== bound.descriptor.source_render_sha256 ||
      bundle.runtime.toolchain_identity_digest !== bound.descriptor.runtime_identity_digest ||
      bundle.host.stack_name !== bound.descriptor.stack) fail('canonical source render changed');
  return bound.definition;
}
export function prepareCompatibility({ path, operationId, render }) {
  let receipt = readContinuity(path, operationId);
  if (receipt.compatibility) return readCompatibility(receipt.compatibility.descriptor_path);
  if (['COMMITTED','CLEANED','ROLLED_BACK_HEALTHY','TARGET_RETAINED'].includes(receipt.state)) fail('cannot add authority after closeout');
  if (!receipt.resources || !receipt.source.definition_snapshot_digest) return null;
  const source = existsSync(receipt.resources.previous_package_root) ? receipt.resources.previous_package_root : receipt.resources.active_package_root;
  if (existsSync(join(source, 'host-service/lifecycle-user-path.mjs'))) return null;
  const snapshot = JSON.parse(bytes(receipt.resources.service_definition_snapshot_path));
  if (!snapshot.existed) return null; // No installed service dependency to extend.
  const bundle = JSON.parse(bytes(receipt.resources.source_service_render_bundle_path));
  const original = render(bundle, { compatibility: false });
  const installed = readInstalledCompatibility(receipt.baseline.host.config_dir);
  if ((original.sha256 !== snapshot.sha256 && installed?.definition.sha256 !== snapshot.sha256) ||
      snapshot.sha256 !== receipt.source.service_definition_sha256) fail('source render/snapshot differs');
  const config = receipt.baseline.host.config_dir;
  const root = join(config, 'lifecycle-compat', operationId);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const files = {};
  for (const name of names) {
    const data = bytes(join(dirname(fileURLToPath(import.meta.url)), name));
    writeFileSync(join(root, name), data, { mode: name === 'lifecycle-compat-cli.mjs' ? 0o700 : 0o600 });
    files[name] = hash(data);
  }
  const preload = `--import=${pathToFileURL(join(root, 'lifecycle-compat-preload.mjs')).href}`;
  if (bundle.version_owned.environment.NODE_OPTIONS) fail('source already has Node loader options');
  const definition = render({ ...bundle, version_owned: { ...bundle.version_owned,
    environment: { ...bundle.version_owned.environment, NODE_OPTIONS: preload } } }, { compatibility: false });
  const defBytes = JSON.stringify(definition);
  writeFileSync(join(root, 'compatible-definition.json'), defBytes, { mode: 0o600 });
  files['compatible-definition.json'] = hash(defBytes);
  const observationId = `p267-observation-${operationId}`;
  const observationPath = continuityReceiptPath(config, observationId);
  if (!existsSync(observationPath)) prepareContinuity({ path: observationPath, operationId: observationId, source: receipt.source, target: receipt.source,
    baseline: { ...receipt.baseline, sessions: [] }, authority: { purpose: 'supplementary_read_only_observation', parent_operation_id: operationId } });
  if (!existsSync(`${observationPath}.probe`)) createContinuityProbeGrant(config, observationId);
  const d = { schema: 'oysterun.lifecycle_compatibility.v1', operation_id: operationId,
    receipt_path: path, config_dir: config, package_root: receipt.baseline.host.package_root,
    stack: receipt.baseline.host.stack, port: receipt.baseline.host.port,
    source_definition_sha256: snapshot.sha256, source_render_sha256: original.sha256, definition_path: snapshot.definition_path,
    definition_sha256: definition.sha256, manifest_sha256: hash(bytes(join(source, 'package.json'))),
    runtime_identity_digest: receipt.source.runtime_identity_digest, node_realpath: bundle.runtime.node_realpath,
    origin: new URL(receipt.baseline.host.managed_endpoint || `http://127.0.0.1:${receipt.baseline.host.port}`).origin,
    observation_id: observationId, observation_path: observationPath, preload, files,
    predecessor: installed?.definition.sha256 === snapshot.sha256
      ? { descriptor_path: installed.path, sha256: hash(bytes(installed.path)) } : null };
  const descriptorPath = join(root, 'descriptor.json');
  writeContinuityAtomic(descriptorPath, d);
  receipt = { ...receipt, compatibility: { descriptor_path: descriptorPath, sha256: hash(bytes(descriptorPath)) } };
  writeContinuityAtomic(path, receipt);
  return readCompatibility(descriptorPath);
}
export function installCompatibility(bound) {
  // Caller already validated the source/target pair before restoring source.
  const { descriptor: d, definition } = readCompatibility(bound.path);
  if (hash(bytes(d.definition_path)) !== d.source_definition_sha256) fail('install requires exact restored source definition');
  writeContinuityBytesAtomic(d.definition_path, definition.bytes, { mode: 0o644 });
  writeContinuityAtomic(compatibilityPointer(d.config_dir), { descriptor_path: bound.path, sha256: hash(bytes(bound.path)) });
  const cli = join(resolve(d.package_root, '../../..'), 'bin/oysterun');
  rmSync(cli, { force: true });
  symlinkSync(relative(dirname(cli), join(bound.root, 'lifecycle-compat-cli.mjs')), cli);
}
export function compatibilityEnvironment(configDir, environment) {
  if (!configDir) return environment;
  const bound = readInstalledCompatibility(configDir);
  if (!bound) return environment;
  if (hash(bytes(bound.descriptor.definition_path)) !== bound.descriptor.definition_sha256) return environment;
  return { ...environment, NODE_OPTIONS: bound.descriptor.preload };
}
export function assertCompatibilityProcess(bound) {
  const d = bound.descriptor;
  if (realpathSync(process.execPath) !== d.node_realpath || resolve(process.env.OYSTERUN_CONFIG_DIR || '') !== d.config_dir ||
      hash(bytes(join(d.package_root, 'package.json'))) !== d.manifest_sha256 ||
      hash(bytes(d.definition_path)) !== d.definition_sha256) fail('running Host identity');
}

export function retireUnusedCompatibility(configDir, { isAlive = pid => {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
} } = {}) {
  const bound = readInstalledCompatibility(configDir);
  if (!bound) return false;
  const d = bound.descriptor;
  if (hash(bytes(d.definition_path)) === d.definition_sha256) return false;
  const chain = [bound];
  while (chain.at(-1).descriptor.predecessor) chain.push(readCompatibility(chain.at(-1).descriptor.predecessor.descriptor_path));
  // File replacement alone is not proof that launchd's loaded dependency died.
  for (const entry of chain) {
    const priorPid = entry.receipt.user_path_verification?.pid;
    if (!Number.isInteger(priorPid) || isAlive(priorPid)) return false;
  }
  rmSync(compatibilityPointer(configDir));
  for (const entry of chain) {
    rmSync(`${entry.descriptor.observation_path}.probe`, { force: true });
    rmSync(entry.descriptor.observation_path, { force: true });
    rmSync(entry.root, { recursive: true });
  }
  return true;
}
