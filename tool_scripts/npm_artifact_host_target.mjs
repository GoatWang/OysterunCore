import { hostStoragePath } from "../host-service/storage-layout.mjs";
// Maintainer gate only. OysterunTeam/AGENTS.md and OysterunTeam/docs/routec/dev/test_host_authority.md own target policy.
import { readFileSync, realpathSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:net';
import { validateTestHostStorageIsolation } from './test_host_storage_isolation.mjs';

export function loadArtifactHostTarget(env = process.env) {
  const path = env.OYSTERUN_NPM_ARTIFACT_TARGET_FILE;
  if (!path) throw new Error('npm artifact Host gate requires OYSTERUN_NPM_ARTIFACT_TARGET_FILE: an exact normally registered task target; see OysterunTeam/docs/routec/dev/test_host_authority.md');
  const target = JSON.parse(readFileSync(path, 'utf8'));
  validateTestHostStorageIsolation(target);
  for (const key of ['home_dir', 'service_label', 'cleanup_ref', 'registered_device_sha256', 'test_root']) {
    if (typeof target[key] !== 'string' || !target[key]) throw new Error(`artifact Host target ${key} is required`);
  }
  for (const path of [target.home_dir, target.test_root]) {
    if (!isAbsolute(path)) throw new Error('artifact Host paths must be absolute');
    const suffix = relative(resolve(target.task_root), resolve(path));
    if (suffix.startsWith('..') || isAbsolute(suffix)) throw new Error('artifact Host path escapes task_root');
  }
  const installedRoot = join(target.test_root, 'prefix/lib/node_modules/oysterun');
  if (resolve(target.host_dir) !== installedRoot || resolve(target.root_dir) !== installedRoot) throw new Error('artifact Host target must bind the exact fresh installed prefix');
  if (resolve(target.host_folder) !== installedRoot) throw new Error('artifact Host folder must equal installed package');
  return target;
}

export async function preflightArtifactHostTarget(target, installedRoot, { fetchImpl = fetch, portCheck = requireFreePort } = {}) {
  validateTestHostStorageIsolation(target);
  if (realpathSync(target.executable) !== realpathSync(process.execPath)) throw new Error('artifact Host Node executable differs from target');
  if (realpathSync(installedRoot) !== realpathSync(target.host_dir)) throw new Error('installed Host path differs from target');
  for (const path of [target.config_dir, target.browser_root, target.home_dir]) {
    if (realpathSync(path) !== resolve(path)) throw new Error('artifact Host target must use exact canonical paths');
  }
  if (resolve(target.cloud_identity) !== hostStoragePath(target.config_dir, 'cloud_identity.json')) throw new Error('artifact Host identity path differs from config');
  for (const path of [hostStoragePath(target.config_dir, 'config.json'), target.cloud_identity]) {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid()) throw new Error('artifact Host protected source must be invoking-user-owned regular file');
  }
  for (const path of target.saved_references || []) {
    if (realpathSync(path) !== resolve(path)) throw new Error('artifact Host saved reference is not canonical');
  }
  const config = JSON.parse(readFileSync(hostStoragePath(target.config_dir, 'config.json'), 'utf8'));
  if (config.port !== target.port || !/^https:\/\//.test(config.managed_endpoint || '') || realpathSync(config.default_browse_path) !== realpathSync(target.browser_root)) throw new Error('artifact Host mode/port/Agent differs from registered target');
  if (!target.agent_folders.includes(target.browser_root) || target.provider_cwd !== target.browser_root || target.start_folder !== target.browser_root) throw new Error('artifact Host AgentFolder binding differs');
  const dashboardPath = hostStoragePath(target.config_dir, 'credentials/dashboard.json');
  const dashboard = lstatSync(dashboardPath, {throwIfNoEntry:false}) ? JSON.parse(readFileSync(dashboardPath, 'utf8')) : config;
  const identity = JSON.parse(readFileSync(target.cloud_identity, 'utf8'));
  const devPath = hostStoragePath(target.config_dir, 'config.dev.json');
  const devStat = lstatSync(devPath);
  if (!devStat.isFile() || devStat.isSymbolicLink() || devStat.uid !== process.getuid() || (devStat.mode & 0o777) !== 0o600) throw new Error('artifact Host canonical dashboard source must be invoking-user-owned regular0600');
  const dev = JSON.parse(readFileSync(devPath, 'utf8'));
  const { verifyDashboardPassword } = await import(pathToFileURL(join(installedRoot, 'host-service/dashboard-password.mjs')).href);
  if (dev.dashboard_user !== dashboard.dashboard_user || !dev.dashboard_password || !verifyDashboardPassword(dev.dashboard_password, dashboard.dashboard_password_hash)) throw new Error('artifact Host canonical dashboard source drift');
  const device = identity.host_id || identity.device_id;
  const credential = identity.host_credential || identity.device_token;
  if (!device || !credential || createHash('sha256').update(device).digest('hex') !== target.registered_device_sha256) throw new Error('artifact Host registered identity binding differs');
  if (!dashboard.dashboard_user || !dashboard.dashboard_password_hash) throw new Error('registered artifact Host dashboard setup is incomplete');
  const { buildCloudApiUrl, resolveCloudBackendUrl, resolveCloudBackendStage } = await import(pathToFileURL(join(installedRoot, 'host-service/config.mjs')).href);
  const response = await fetchImpl(buildCloudApiUrl(resolveCloudBackendUrl({ ...config, ...identity }), '/api/connectivity/host/route', resolveCloudBackendStage(config)), {
    headers: { Authorization: `Bearer ${credential}` }, signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('artifact Host official registered route read refused');
  const route = await response.json();
  if (route.host_id !== device) throw new Error('artifact Host official registered route identity differs');
  await portCheck(target.port);
  return { config, device, dashboardPassword: dev.dashboard_password };
}

async function requireFreePort(port) {
  const server = createServer();
  await new Promise((accept, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', accept); });
  await new Promise((accept, reject) => server.close(error => error ? reject(error) : accept()));
}
