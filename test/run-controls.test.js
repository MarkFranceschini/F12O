'use strict';
// Tests for the pure formatRunStatus helper in canvas-ui.js,
// which powers the Run / Stop status display.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { formatRunStatus } = require('../public/canvas-ui.js');

test('formatRunStatus: run ok shows Started with ok class', () => {
  const result = formatRunStatus('run', { ok: true });
  assert.equal(result.text, 'Started ✓');
  assert.equal(result.className, 'ok');
});

test('formatRunStatus: stop ok shows Stopped with ok class', () => {
  const result = formatRunStatus('stop', { ok: true });
  assert.equal(result.text, 'Stopped ✓');
  assert.equal(result.className, 'ok');
});

test('formatRunStatus: run failure shows Run failed with err class', () => {
  const result = formatRunStatus('run', { ok: false });
  assert.equal(result.text, 'Run failed');
  assert.equal(result.className, 'err');
});

test('formatRunStatus: run failure with error detail includes detail', () => {
  const result = formatRunStatus('run', { ok: false, error: 'invalid line' });
  assert.equal(result.text, 'Run failed: invalid line');
  assert.equal(result.className, 'err');
});

test('formatRunStatus: stop failure with output detail includes detail', () => {
  const result = formatRunStatus('stop', { ok: false, output: 'no such run' });
  assert.equal(result.text, 'Stop failed: no such run');
  assert.equal(result.className, 'err');
});

test('formatRunStatus: unknown action falls back to OK / Failed label', () => {
  const ok  = formatRunStatus('other', { ok: true });
  const err = formatRunStatus('other', { ok: false });
  assert.equal(ok.text,  'OK ✓');
  assert.equal(err.text, 'Failed');
});
