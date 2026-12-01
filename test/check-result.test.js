'use strict';
// Unit tests for the pure formatCheckResult function extracted from canvas-ui.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { formatCheckResult } = require('../public/canvas-ui.js');

test('formatCheckResult: ok:true returns accepted text with ok class', () => {
  const result = formatCheckResult({ ok: true });
  assert.equal(result.text, '✔ Accepted');
  assert.equal(result.className, 'ok');
});

test('formatCheckResult: ok:false with output returns not-accepted text with output and err class', () => {
  const result = formatCheckResult({ ok: false, output: 'missing planner node' });
  assert.equal(result.text, '✘ Not accepted: missing planner node');
  assert.equal(result.className, 'err');
});

test('formatCheckResult: ok:false with empty output returns not-accepted text without trailing colon and err class', () => {
  const result = formatCheckResult({ ok: false, output: '' });
  assert.equal(result.text, '✘ Not accepted');
  assert.equal(result.className, 'err');
});

test('formatCheckResult: ok:false with whitespace-only output treats it as empty', () => {
  const result = formatCheckResult({ ok: false, output: '   ' });
  assert.equal(result.text, '✘ Not accepted');
  assert.equal(result.className, 'err');
});
