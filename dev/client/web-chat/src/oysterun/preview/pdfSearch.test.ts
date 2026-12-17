// P588: PDF search finds matches inside each text item, page by page; the page box accepts only a real page.
import assert from 'node:assert/strict';
import test from 'node:test';
import { findPdfMatches, parsePdfPageInput } from './pdfSearch';

test('finds every match in page and item order, case-insensitive by default', () => {
  const pages = [['Beta and beta', 'none'], [], ['alpha BETA']];
  assert.deepEqual(findPdfMatches(pages, 'beta', false), [
    { page: 1, item: 0, start: 0, end: 4 },
    { page: 1, item: 0, start: 9, end: 13 },
    { page: 3, item: 0, start: 6, end: 10 },
  ]);
  assert.deepEqual(findPdfMatches(pages, 'beta', true), [{ page: 1, item: 0, start: 9, end: 13 }]);
  assert.deepEqual(findPdfMatches(pages, '', false), []);
  assert.deepEqual(findPdfMatches([['aaaa']], 'aa', false).map((m) => m.start), [0, 2], 'matches do not overlap');
});

test('the page box accepts a whole page number inside the document only', () => {
  assert.equal(parsePdfPageInput('2', 6), 2);
  assert.equal(parsePdfPageInput(' 6 ', 6), 6);
  for (const value of ['0', '7', '', 'two', '2.5', '-1']) assert.equal(parsePdfPageInput(value, 6), null, value);
});
