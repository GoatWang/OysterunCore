import assert from 'node:assert/strict';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { useOysterunHardwareKeyboard } from '../../src/oysterun/device/OysterunDevice';
import { buildOysterunCorrelatedContent } from '../../src/oysterun/OysterunSendAdapter';

const native = (globalThis as any).__p492Native as {
  value: boolean;
  statusCalls: number;
  emit: (value: boolean) => void;
};

function Composer({ name, seen }: { name: string; seen: Record<string, boolean> }) {
  seen[name] = useOysterunHardwareKeyboard();
  return null;
}

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

export async function run() {
  const seen: Record<string, boolean> = {};
  native.value = true;
  let a: TestRenderer.ReactTestRenderer;
  let b: TestRenderer.ReactTestRenderer;
  await act(async () => { a = TestRenderer.create(<Composer name="a" seen={seen} />); });
  await act(async () => { b = TestRenderer.create(<Composer name="b" seen={seen} />); });
  await flush();
  assert.deepEqual(seen, { a: true, b: true }, 'both composers read the hardware keyboard');

  // The case the RCA proved: a composer opened later reads a new value; the
  // open ones must follow, not keep "hardware keyboard".
  native.value = false;
  let c: TestRenderer.ReactTestRenderer;
  await act(async () => { c = TestRenderer.create(<Composer name="c" seen={seen} />); });
  await flush();
  assert.deepEqual(seen, { a: false, b: false, c: false }, 'a status read reaches every open composer');

  // A native change (keyboard shown, resized, hidden, connected) reaches all of them.
  await act(async () => native.emit(true));
  assert.deepEqual(seen, { a: true, b: true, c: true });
  await act(async () => native.emit(false));
  assert.deepEqual(seen, { a: false, b: false, c: false });

  // A closed composer stops listening; the others still follow.
  await act(async () => a.unmount());
  await act(async () => native.emit(true));
  assert.deepEqual({ b: seen.b, c: seen.c }, { b: true, c: true });
  assert.equal(seen.a, false, 'an unmounted composer is not updated');
  await act(async () => { b.unmount(); c.unmount(); });

  // The send carries its source and the Enter decision, never the text twice.
  const decision = {
    action: 'send' as const,
    ios_app: true,
    hardware_keyboard: true,
    touch: true,
    submit_with_bare_enter: true,
    mod: false,
  };
  const content = buildOysterunCorrelatedContent({ msgtype: 'm.text', body: 'secret words' }, '!r:h', 'req1', {
    sendSource: 'enter',
    enterDecision: decision,
  }) as any;
  const correlation = content['org.oysterun.host_correlation.v1'];
  assert.equal(correlation.send_source, 'enter');
  assert.deepEqual(correlation.enter_decision, decision);
  assert.doesNotMatch(JSON.stringify(correlation), /secret words/);
  const plain = buildOysterunCorrelatedContent({ msgtype: 'm.text', body: 'x' }, '!r:h', 'req2') as any;
  assert.equal('send_source' in plain['org.oysterun.host_correlation.v1'], false, 'no source, no field');
}
