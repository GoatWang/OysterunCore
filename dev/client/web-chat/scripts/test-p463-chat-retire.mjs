import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const clientRoot = readFileSync(join(root, 'src/app/pages/client/ClientRoot.tsx'), 'utf8');
const run = clientRoot.slice(clientRoot.indexOf('recoverRunRef.current = async'), clientRoot.indexOf('const recoveryFlightRef'));
assert.ok(run.indexOf('hasOysterunHostSessionRoute()') < run.indexOf('resetOysterunMatrixBootstrap(trigger)'), 'a page with no Session decides before any rebuild');
assert.match(run, /warmPool\.clear\('host_page_client_retired'\)/, 'warm clients with dead tokens go too');
assert.match(run, /catch \(err\) \{\s*console\.warn\('Route C Matrix client retirement failed', err\);\s*\}/, 'a failed retirement stays quiet');
assert.match(run, /expireOysterunHostSessionIfRejected\(\)/, 'a real rejection still reaches login');
assert.match(clientRoot, /rebuildOnSessionPageRef\.current = false;\s*commitOysterunMatrixSessionBootstrap/, 'a Session transition builds its own client');
assert.match(clientRoot, /recoverMatrixClient\('retired_client_reopened'\)/, 'the same Session rebuilds when opened');
const logout = clientRoot.slice(clientRoot.indexOf('const handleLogout'), clientRoot.indexOf('mx?.on(HttpApiEvent.SessionLoggedOut, handleLogout)'));
assert.match(logout, /redirectToOysterunCapacitorBootstrapAfterWebChatAuthLoss\(\)/, 'a Chat page handles token loss as before');
console.log('PASS P463 a client on a page with no Session retires quietly');
