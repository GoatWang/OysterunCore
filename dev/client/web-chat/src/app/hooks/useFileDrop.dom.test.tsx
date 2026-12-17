import assert from 'node:assert/strict';
import test from 'node:test';
import React, { useRef } from 'react';
import { JSDOM } from 'jsdom';
import { FILE_DROP_ZONE_IDLE_MS, useFileDropZone } from './useFileDrop';

const dom = new JSDOM('<div id="mount"></div><div id="outside"></div>', { url: 'http://localhost/', runScripts: 'outside-only' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
const { createRoot } = await import('react-dom/client');
const { act } = await import('react-dom/test-utils');

const wait = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
const shot = new File(['png'], 'IMG_0001.png', { type: 'image/png' });
// jsdom has no DragEvent/DataTransfer: a plain event carrying the fields the hook reads.
const drag = (type: string, target: EventTarget, kind: 'Files' | 'text/plain' = 'Files') => {
  const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
  const files = kind === 'Files' ? [shot] : [];
  Object.defineProperty(event, 'dataTransfer', {
    value: { types: [kind], files, items: files.map((file) => ({ kind: 'file', getAsFile: () => file })) },
  });
  act(() => { target.dispatchEvent(event); });
  return event;
};

async function mount() {
  const dropped: File[][] = [];
  function Zone() {
    const ref = useRef<HTMLDivElement>(null);
    const active = useFileDropZone(ref, (files) => dropped.push(files));
    return <div ref={ref} id="zone"><p id="composer">composer</p>{active ? <div id="overlay">Drop Files</div> : null}</div>;
  }
  const root = createRoot(document.getElementById('mount')!);
  await act(async () => { root.render(<Zone />); });
  return {
    zone: document.getElementById('zone')!,
    child: document.getElementById('composer')!,
    shown: () => Boolean(document.getElementById('overlay')),
    dropped,
    unmount: () => act(() => root.unmount()),
  };
}

test('W10A App drop: the overlay closes on the drop, and a stray dragenter after the drop closes by itself', async () => {
  const view = await mount();
  try {
    drag('dragenter', view.child);
    drag('dragover', view.child);
    assert.equal(view.shown(), true, 'shown while the screenshot is over the Chat');
    const drop = drag('drop', view.child);
    assert.equal(drop.defaultPrevented, true);
    assert.equal(view.shown(), false, 'closed by the drop');
    assert.deepEqual(view.dropped.map((files) => files.map((file) => file.name)), [['IMG_0001.png']], 'file staged once');
    // iPhone App: another dragenter arrives after the drop and nothing follows it.
    drag('dragenter', view.child);
    assert.equal(view.shown(), true);
    await act(async () => { await wait(FILE_DROP_ZONE_IDLE_MS + 150); });
    assert.equal(view.shown(), false, 'no drag-over heartbeat: the overlay closes');
  } finally { view.unmount(); }
});

test('W10A desktop drop: enter, hovering over children, drop -> closed at once, file staged', async () => {
  const view = await mount();
  try {
    drag('dragenter', view.zone);
    drag('dragover', view.zone);
    drag('dragenter', view.child);
    drag('dragleave', view.zone);
    drag('dragover', view.child);
    assert.equal(view.shown(), true, 'moving onto a child keeps the overlay');
    drag('drop', view.child);
    assert.equal(view.shown(), false);
    assert.equal(view.dropped.length, 1);
  } finally { view.unmount(); }
});

test('W10A a held drag keeps the overlay while the drag-over heartbeat continues', async () => {
  const view = await mount();
  try {
    drag('dragenter', view.zone);
    for (let i = 0; i < 5; i += 1) {
      drag('dragover', view.zone);
      await act(async () => { await wait(FILE_DROP_ZONE_IDLE_MS / 3); });
    }
    assert.equal(view.shown(), true);
  } finally { view.unmount(); }
});

test('W10A drag cancelled: leaving the Chat, cancel without any further event, in-page dragend, drop elsewhere', async () => {
  const view = await mount();
  try {
    drag('dragenter', view.zone); drag('dragover', view.zone); drag('dragleave', view.zone);
    assert.equal(view.shown(), false, 'dragged back out of the Chat');

    drag('dragenter', view.zone);
    await act(async () => { await wait(FILE_DROP_ZONE_IDLE_MS + 150); });
    assert.equal(view.shown(), false, 'cancelled with no dragleave or drop');

    drag('dragenter', view.zone); drag('dragover', view.zone);
    drag('dragend', document.getElementById('outside')!);
    assert.equal(view.shown(), false, 'dragend anywhere');

    drag('dragenter', view.zone); drag('dragover', view.zone);
    drag('drop', document.getElementById('outside')!);
    assert.equal(view.shown(), false, 'dropped outside the Chat');
    assert.equal(view.dropped.length, 0, 'nothing staged by a cancel or an outside drop');
  } finally { view.unmount(); }
});

test('W10A a text drag never shows the file overlay', async () => {
  const view = await mount();
  try {
    drag('dragenter', view.zone, 'text/plain');
    drag('dragover', view.zone, 'text/plain');
    assert.equal(view.shown(), false);
  } finally { view.unmount(); }
});
