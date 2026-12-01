'use strict';
/**
 * Tests for public/github-ui.js — pure helper functions only.
 * Browser-only IIFE is guarded by `typeof document !== 'undefined'`
 * and is not executed in Node.js.
 */

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const fs       = require('node:fs');
const path     = require('node:path');

const { cloneRepo, pushRepo } = require('../public/github-ui.js');

/* ── HTML label / help text assertions ─────────────────────────────────────── */

const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');

test('GitHub repo URL input has a visible label', () => {
  assert.ok(
    html.includes('GitHub repo URL'),
    'Expected a visible "GitHub repo URL" label near the input'
  );
});

test('Clone button text describes its action (into folder)', () => {
  assert.ok(
    html.includes('Clone into folder'),
    'Expected Clone button to say "Clone into folder" or similar'
  );
});

test('Push button text describes its action (to repo)', () => {
  assert.ok(
    html.includes('Push to repo'),
    'Expected Push button to say "Push to repo" or similar'
  );
});

test('GitHub controls have a help line explaining what they do', () => {
  assert.ok(
    html.includes('github-help') || (
      html.includes('Clone copies') && html.includes('Push sends')
    ),
    'Expected a help line under the GitHub controls explaining Clone and Push'
  );
});

/* ── cloneRepo ─────────────────────────────────────────────────────────── */

test('cloneRepo POSTs to /api/github/clone and returns result', async () => {
  const calls = [];
  async function fakeFetch(url, opts) {
    calls.push({ url, opts });
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, output: '', exitCode: 0 })
    };
  }

  const result = await cloneRepo('https://github.com/owner/repo.git', '/tmp/target', fakeFetch);
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/github/clone');
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.repoUrl, 'https://github.com/owner/repo.git');
  assert.equal(body.target, '/tmp/target');
});

test('cloneRepo throws when server returns an error', async () => {
  async function fakeFetch(url, opts) {
    return {
      ok: false,
      status: 400,
      json: async () => ({ error: 'repoUrl is required' })
    };
  }

  await assert.rejects(
    () => cloneRepo('', '/tmp/target', fakeFetch),
    (err) => {
      assert.ok(err.message.includes('repoUrl is required'));
      return true;
    }
  );
});

test('cloneRepo returns skipped flag when already cloned', async () => {
  async function fakeFetch() {
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, output: '', exitCode: 0, skipped: true })
    };
  }

  const result = await cloneRepo('https://github.com/owner/repo.git', '/tmp/target', fakeFetch);
  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
});

/* ── pushRepo ──────────────────────────────────────────────────────────── */

test('pushRepo POSTs to /api/github/push with target', async () => {
  const calls = [];
  async function fakeFetch(url, opts) {
    calls.push({ url, opts });
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, output: '', exitCode: 0 })
    };
  }

  const result = await pushRepo('/tmp/target', fakeFetch);
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/github/push');
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.target, '/tmp/target');
});

test('pushRepo throws when server returns an error', async () => {
  async function fakeFetch() {
    return {
      ok: false,
      status: 500,
      json: async () => ({ error: 'Push failed' })
    };
  }

  await assert.rejects(
    () => pushRepo('/tmp/target', fakeFetch),
    (err) => {
      assert.ok(err.message.includes('Push failed'));
      return true;
    }
  );
});

test('pushRepo uses fetch fallback when json() fails', async () => {
  async function fakeFetch() {
    return {
      ok: false,
      status: 503,
      statusText: 'Service Unavailable',
      json: async () => { throw new Error('not json'); }
    };
  }

  await assert.rejects(
    () => pushRepo('/tmp/target', fakeFetch),
    (err) => {
      assert.ok(err.message.includes('Service Unavailable') || err.message.includes('Push failed'));
      return true;
    }
  );
});
