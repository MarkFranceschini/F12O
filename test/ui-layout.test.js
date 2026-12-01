'use strict';
/**
 * Tests for the page layout and button labels in public/index.html.
 */

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const fs       = require('node:fs');
const path     = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');

/* ── helpers ──────────────────────────────────────────────────────────────── */

/**
 * Find the text content of a <button> element with the given id.
 * Returns the inner text with HTML tags stripped and whitespace collapsed.
 * Returns null if the button is not found.
 */
function buttonText(id) {
  const re = new RegExp(`<button[^>]+id="${id}"[^>]*>([\\s\\S]*?)<\\/button>`);
  const m = html.match(re);
  if (!m) return null;
  // Strip any nested tags (e.g. SVG), collapse whitespace
  return m[1].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

/* ── top-bar button labels ────────────────────────────────────────────────── */

const TOP_BAR_BUTTONS = [
  'hdr-save',
  'hdr-open',
  'hdr-check',
  'hdr-run',
  'hdr-stop',
  'hdr-clone',
  'hdr-push',
];

test('each top-bar button exists in the HTML', () => {
  for (const id of TOP_BAR_BUTTONS) {
    assert.ok(html.includes(`id="${id}"`), `button #${id} not found in index.html`);
  }
});

test('each top-bar button has non-empty visible text', () => {
  for (const id of TOP_BAR_BUTTONS) {
    const text = buttonText(id);
    assert.ok(text !== null, `button #${id} not found in index.html`);
    assert.ok(text.length > 0, `button #${id} has no visible text (got: "${text}")`);
  }
});

/* ── layout: header uses two rows ─────────────────────────────────────────── */

test('header contains two hdr-row divs (one for canvas controls, one for GitHub)', () => {
  const matches = html.match(/class="hdr-row"/g);
  assert.ok(matches && matches.length >= 2, `Expected at least 2 .hdr-row elements, got ${matches ? matches.length : 0}`);
});

test('target input uses flex sizing (not a fixed width)', () => {
  // The target input should have flex:1 or flex-based sizing so it adapts
  const targetMatch = html.match(/id="hdr-target"[^>]*style="([^"]*)"/);
  assert.ok(targetMatch, 'hdr-target input not found or has no style');
  assert.ok(
    targetMatch[1].includes('flex'),
    `Expected hdr-target to use flex sizing; got: "${targetMatch[1]}"`
  );
});

test('repo URL input uses flex sizing (not a fixed width)', () => {
  const repoMatch = html.match(/id="hdr-repo-url"[^>]*style="([^"]*)"/);
  assert.ok(repoMatch, 'hdr-repo-url input not found or has no style');
  assert.ok(
    repoMatch[1].includes('flex'),
    `Expected hdr-repo-url to use flex sizing; got: "${repoMatch[1]}"`
  );
});
