import test from 'node:test';
import assert from 'node:assert/strict';
import { badge, pagesRead } from '../.github/total.mjs';

test('the total never starts below the first number shown', () => {
  assert.equal(pagesRead([]), 901);
});

test('the badge says the number and nothing else', () => {
  assert.match(badge(12345, 'en'), />12,345 pages read by WE-Crawl<\/text>/);
  assert.match(badge(12345, 'fr'), />12 345 pages lues par WE-Crawl<\/text>/);
});
