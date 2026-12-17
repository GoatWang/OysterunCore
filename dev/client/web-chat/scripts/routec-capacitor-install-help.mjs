import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Website owns both the public origin and the Getting Started install section.
export function resolveCapacitorInstallHelpUrl(repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))) {
  const manifests = resolve(repoRoot, 'static/site_source/manifests');
  const site = JSON.parse(readFileSync(resolve(manifests, 'public_site.json'), 'utf8'));
  const install = JSON.parse(readFileSync(resolve(manifests, 'host_install.json'), 'utf8'));
  const origin = new URL(site.public_origin);
  const route = install.getting_started_routes?.en;
  if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.search || origin.hash ||
      origin.username || origin.password || typeof route !== 'string' || !route.startsWith('/getting-started/') ||
      !route.endsWith('#install-oysterun-host')) {
    throw new Error('Website Host-install help contract is invalid.');
  }
  const url = new URL(route, origin);
  if (url.origin !== origin.origin) throw new Error('Website Host-install help must stay on its public origin.');
  return url.href;
}
