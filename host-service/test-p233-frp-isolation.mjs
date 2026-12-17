// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FrpAgent, FRP_VERSION } from './frp-agent.mjs';

test('custom Host resolves and downloads only its own connector, never shared candidates', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'oysterun-p233-frp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const previous = process.env.OYSTERUN_FRPC_PATH;
  delete process.env.OYSTERUN_FRPC_PATH;
  t.after(() => { if (previous === undefined) delete process.env.OYSTERUN_FRPC_PATH; else process.env.OYSTERUN_FRPC_PATH = previous; });
  const agent = new FrpAgent({ configDir: join(root, 'host/frp'), deviceId: 'p233-unit',
    deviceToken: 'p233-unit-token', backendUrl: 'https://unit.invalid', localPort: 49338 });
  const expected = join(root, 'host/frp', FRP_VERSION, 'frpc');
  const probes = [], downloads = [];
  agent._isPinnedFrpc = async (path) => { probes.push(path); return false; };
  agent._downloadFrpcBinary = async (path) => { downloads.push(path); return path; };
  assert.equal(await agent._ensureFrpcBinary(), expected);
  assert.deepEqual(probes, [expected]);
  assert.deepEqual(downloads, [expected]);
  probes.length = downloads.length = 0;
  agent._isPinnedFrpc = async (path) => { probes.push(path); return true; };
  assert.equal(await agent._ensureFrpcBinary(), expected);
  assert.deepEqual(probes, [expected]);
  assert.deepEqual(downloads, []);
  process.env.OYSTERUN_FRPC_PATH = join(root, 'explicit/frpc');
  assert.equal(await agent._ensureFrpcBinary(), process.env.OYSTERUN_FRPC_PATH);
  agent._isPinnedFrpc = async () => false;
  await assert.rejects(agent._ensureFrpcBinary(), /must point to FRP/);
});
