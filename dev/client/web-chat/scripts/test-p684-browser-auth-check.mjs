// P684: opening /app in a browser signs out only when the Host itself refused the sign-in (401/403 "Authentication
// required", the P129 rule the App uses). A Relay error page, a 5xx or a non-JSON answer keeps the stored code and
// takes the existing "reconnecting" retry.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/oysterun/OysterunHostAuthBoundary.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('auth.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const fn = (name) => ast.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === name).getText(ast).replace(/^export /, '');
const varDecl = (name) =>
  ast.statements
    .find(
      (n) =>
        ts.isVariableStatement(n) &&
        n.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name)
    )
    .getText(ast)
    .replace(/^export /, '');
const ctx = {};
vm.runInNewContext(
  ts.transpileModule(
    `${varDecl('OYSTERUN_REMOTE_REVOCATION_ERROR_CODES')}\n${fn('extractRemoteRevocationCode')}\n${fn('decideOysterunDashboardAuthentication')}\nglobalThis.decide = decideOysterunDashboardAuthentication;`,
    {}
  ).outputText,
  ctx
);

const token = 'stored-code';
const answer = (responseStatus, payload) => ctx.decide({ sentToken: token, currentToken: token, responseStatus, responseOk: false, payload });
for (const [status, payload, label] of [
  [502, {}, 'Relay 502 error page (not JSON)'],
  [503, {}, 'Relay 503'],
  [404, {}, 'Relay 404 marker page'],
  [500, { error: 'Internal error' }, 'Host 500'],
  [401, {}, '401 without the Host answer'],
]) {
  assert.equal(answer(status, payload).status, 'unknown', label);
}
assert.deepEqual({ ...answer(401, { error: 'Authentication required' }) }, { status: 'really_expired', reason: 'authentication_required' });
assert.deepEqual({ ...answer(403, { error: 'Authentication required' }) }, { status: 'really_expired', reason: 'authentication_required' });
assert.deepEqual(
  { ...answer(403, { code: 'account_required_for_managed_tunnel' }) },
  { status: 'really_expired', reason: 'remote_revoked', code: 'account_required_for_managed_tunnel' }
);
assert.equal(
  ctx.decide({ sentToken: '', currentToken: '', responseStatus: 401, responseOk: false, payload: { error: 'Authentication required' } }).status,
  'really_expired',
  'a cookie-only page with no stored code still signs out on the Host answer'
);

// The browser check uses that rule: only really_expired returns "rejected"; anything else throws into the caller's
// existing transport-failure path (keep the code, "reconnecting", retry).
const check = fn('checkBrowserAuthentication');
assert.match(check, /const sentToken = storedToken\(\);/);
assert.match(check, /decideOysterunDashboardAuthentication\(\{[^]*responseStatus: response\.status,[^]*payload,[^]*\}\);\s*if \(decision\.status === 'really_expired'\)\s*\{\s*if \(decision\.reason === 'inactivity_expired'\) return \{ status: 'inactivity_expired' \};\s*if \(decision\.reason === 'remote_revoked'\)\s*\{\s*return \{ status: 'remote_revoked', \.\.\.\(decision\.code \? \{ code: decision\.code \} : \{\}\) \};\s*\}\s*return \{ status: 'rejected' \};\s*\}[^]*throw Object\.assign\(new Error\([^]*oysterunAuthStatus: response\.status/);
assert.doesNotMatch(check, /if \(payload\.code !== 'dashboard_restart_recovery_expired'\) return \{ status: 'rejected' \};/);
const caller = source.slice(source.indexOf('void checkBrowserAuthentication().then('), source.indexOf("}, [cancelAppCheck, cancelBrowserCheck"));
// Without a stored code (cookie only): only the Host's 401/403 or no answer at all shows login; a Relay page or 5xx
// keeps retrying (test-p684-cookie-only-retry.tsx renders it).
assert.match(caller, /\.catch\(\(error: unknown\) => \{[^]*!storedToken\(\) &&\s*\(answeredStatus === undefined \|\| answeredStatus === 401 \|\| answeredStatus === 403\)[^]*loggedOut\(\);[^]*setHostAuthReconnectState\('reconnecting'\);[^]*setCheckingMessage\(OYSTERUN_DASHBOARD_CONNECTIVITY_RETRY_COPY\);[^]*OYSTERUN_DASHBOARD_CONNECTIVITY_RETRY_MS/);
console.log('P684 browser sign-in check: ok');
