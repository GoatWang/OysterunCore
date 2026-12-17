import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Walk case 21 (Owner 2026-11-10): during a turn the stop button keeps the send button's box (the 12 px square sits
// in a 24 px box, the size of the send icon), so the button stays 32 × 32 in the same place and the square is centred.
const { RouteCStopSquareIcon, ROUTE_C_PRIMARY_ICON_BOX_PX, ROUTE_C_STOP_SQUARE_PX } = await import(
  '../src/app/features/room/RouteCStopSquareIcon.tsx'
);

const doc = new JSDOM(`<!doctype html><body>${renderToStaticMarkup(<RouteCStopSquareIcon />)}</body>`).window.document;
const box = doc.querySelector('[data-oysterun-routec-stop-square-box]') as HTMLElement;
const square = doc.querySelector('[data-oysterun-routec-stop-square-icon]') as HTMLElement;
assert.ok(box, 'the stop square has a box');
assert.equal(square.parentElement, box, 'the square is inside the box');
assert.equal(box.getAttribute('aria-hidden'), 'true', 'the box is hidden from assistive technology');
assert.equal(ROUTE_C_PRIMARY_ICON_BOX_PX, 24, 'the box is the size of the send icon');
assert.equal(box.style.width, '24px');
assert.equal(box.style.height, '24px');
assert.equal(box.style.display, 'inline-flex');
assert.equal(box.style.alignItems, 'center', 'square centred vertically');
assert.equal(box.style.justifyContent, 'center', 'square centred horizontally');
assert.equal(ROUTE_C_STOP_SQUARE_PX, 12, 'the square keeps its size');
assert.equal(square.style.width, '12px');
assert.equal(square.style.height, '12px');
assert.equal(square.style.borderRadius, '2px');
assert.equal(square.style.backgroundColor, 'currentcolor');
assert.equal(square.getAttribute('data-oysterun-clean-session-stop-square-icon'), 'true', 'proof attributes kept');

// RoomInput: the primary button shows the boxed square while stopping and the default-size send icon otherwise, so
// both states fill the same 24 px content box of the same IconButton.
const roomInput = await readFile(new URL('../src/app/features/room/RoomInput.tsx', import.meta.url), 'utf8');
const primary = roomInput.slice(roomInput.indexOf("{routeCDisplayedPrimaryAction === 'interrupt' ? ("));
assert.match(
  primary.slice(0, 200),
  /\{routeCDisplayedPrimaryAction === 'interrupt' \? \(\s*<RouteCStopSquareIcon \/>\s*\) : \(\s*<Icon src=\{Icons\.Send\} \/>\s*\)\}/,
  'the primary button renders the boxed square or the send icon'
);
assert.equal(roomInput.match(/data-oysterun-routec-stop-square-icon/g), null, 'no second, unboxed square in RoomInput');
console.log('R1109 stop button centre PASS');
