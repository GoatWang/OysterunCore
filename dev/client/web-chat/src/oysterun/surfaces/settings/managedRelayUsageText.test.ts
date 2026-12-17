// P746 Verifier V1 and D12: Host Preferences "Managed Relay Usage" with two limits.
import assert from 'node:assert/strict';
import test from 'node:test';

import { managedRelayUsageLines, managedRelayUsageStatus } from './managedRelayUsageText';

const GB = 1024 ** 3;
const bucket = (gb: number, percent: number, state: string) => ({
  counted_bytes: gb * GB, limit_bytes: 10 * GB, percent_used: percent, state,
});

test('both limits used up: neither side is said to keep working', () => {
  const quota = { state: 'relay_suspended', period_start: '2026-12-01', oysterun: bucket(10.1, 101, 'relay_suspended'), site: bucket(10.2, 102, 'site_suspended') };
  const status = managedRelayUsageStatus(quota);
  assert.match(status, /Oysterun and site traffic are used up/);
  assert.doesNotMatch(status, /sites (and Direct )?keep working/i);
  assert.doesNotMatch(status, /Dashboard keeps working/);
  // The same capped percentage as the Usage tab card (100%), never 101.0%.
  assert.deepEqual(managedRelayUsageLines(quota), [
    'Oysterun traffic: 10.1 GB of 10.0 GB (100.0%) · used up',
    'Site traffic: 10.2 GB of 10.0 GB (100.0%) · used up',
  ]);
});

test('one side used up: only the other side keeps working', () => {
  const site = { state: 'normal', oysterun: bucket(1, 10, 'normal'), site: bucket(10, 100, 'site_suspended') };
  assert.match(managedRelayUsageStatus(site), /^Site traffic is used up: .*the Dashboard keeps working\.$/);
  const oysterun = { state: 'relay_suspended', oysterun: bucket(10, 100, 'relay_suspended'), site: bucket(1, 10, 'normal') };
  assert.match(managedRelayUsageStatus(oysterun), /^Oysterun traffic is used up: .*sites and Direct keep working\.$/);
  assert.match(managedRelayUsageStatus({ state: 'normal', period_start: '2026-12-01', oysterun: bucket(1, 10, 'normal'), site: bucket(1, 10, 'normal') }), /2026-12-01/);
});

test('a Cloud with one limit keeps the single-line text', () => {
  assert.deepEqual(managedRelayUsageLines({ state: 'normal' }), []);
  assert.equal(managedRelayUsageStatus({ state: 'normal' }), '');
});
