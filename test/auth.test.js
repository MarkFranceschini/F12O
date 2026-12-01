/**
 * Tests for server/auth.js
 *
 * Key invariants verified here:
 *   1. linkPiLogin creates a symlink (not a copy) in the machine folder
 *      pointing to ~/.pi/agent/auth.json.  The credential content is never
 *      written into the machine folder.
 *   2. setApiKey stores the key in memory only.  After calling it no file
 *      inside the machine folder contains the key.
 *   3. getFactoryEnv returns ANTHROPIC_API_KEY / OPENAI_API_KEY env vars.
 *   4. No key or login credential appears in console output.
 */

'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

// ---- helpers ---------------------------------------------------------------

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'auth-test-'));
}

function machinePath(base) {
  const mp = path.join(base, '.assembly-lines', 'careful', 'machines', 'planner');
  fs.mkdirSync(mp, { recursive: true });
  return mp;
}

/** Recursively list every file (not symlink) inside a directory tree. */
function allFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.lstatSync(full);
    if (stat.isDirectory()) {
      results.push(...allFiles(full));
    } else if (!stat.isSymbolicLink()) {
      results.push(full);
    }
  }
  return results;
}

/** Read every regular file under dir and return their concatenated contents. */
function allFileContents(dir) {
  return allFiles(dir)
    .map((f) => fs.readFileSync(f, 'utf8').replace(/\0/g, ''))
    .join('\n');
}

// ---- capture console output during a synchronous block --------------------

function captureConsole(fn) {
  const lines = [];
  const origLog = console.log;
  const origError = console.error;
  const origWarn = console.warn;
  console.log = (...args) => lines.push(args.join(' '));
  console.error = (...args) => lines.push(args.join(' '));
  console.warn = (...args) => lines.push(args.join(' '));
  try {
    fn();
  } finally {
    console.log = origLog;
    console.error = origError;
    console.warn = origWarn;
  }
  return lines.join('\n');
}

// ---- module under test -----------------------------------------------------

const auth = require('../server/auth.js');

// Reset the in-memory key store directly before each test.
beforeEach(() => {
  for (const k of Object.keys(auth._keyStore)) delete auth._keyStore[k];
});

// ---- linkPiLogin -----------------------------------------------------------

test('linkPiLogin creates a symlink at <machinePath>/auth.json', () => {
  const base = tmpDir();
  const mp = machinePath(base);

  auth.linkPiLogin(mp);

  const dest = path.join(mp, 'auth.json');
  const stat = fs.lstatSync(dest);
  assert.ok(stat.isSymbolicLink(), 'auth.json should be a symlink, not a plain file');
});

test('linkPiLogin symlink points to ~/.pi/agent/auth.json', () => {
  const base = tmpDir();
  const mp = machinePath(base);

  auth.linkPiLogin(mp);

  const dest = path.join(mp, 'auth.json');
  const target = fs.readlinkSync(dest);
  const expected = path.join(os.homedir(), '.pi', 'agent', 'auth.json');
  assert.equal(target, expected, 'symlink target should be ~/.pi/agent/auth.json');
});

test('linkPiLogin does not write the credential content into the machine folder', () => {
  const base = tmpDir();
  const mp = machinePath(base);

  // We test by calling linkPiLogin which links to the real ~/.pi/agent/auth.json.
  // The important invariant: no regular file inside the machine folder contains
  // any secret.  Since auth.json is always a symlink, its content lives outside.
  auth.linkPiLogin(mp);

  // All regular (non-symlink) files inside the machine folder must not exist or
  // must not contain sensitive data.
  const regularFiles = allFiles(mp);
  assert.equal(regularFiles.length, 0,
    `no regular files should be written into the machine folder; found: ${regularFiles.join(', ')}`);
});

test('linkPiLogin replaces an existing symlink without throwing', () => {
  const base = tmpDir();
  const mp = machinePath(base);

  // Create a stale symlink first
  fs.symlinkSync('/dev/null', path.join(mp, 'auth.json'));

  // Should not throw
  assert.doesNotThrow(() => auth.linkPiLogin(mp));

  const target = fs.readlinkSync(path.join(mp, 'auth.json'));
  assert.equal(target, path.join(os.homedir(), '.pi', 'agent', 'auth.json'));
});

// ---- setApiKey / getFactoryEnv ---------------------------------------------

test('setApiKey then getFactoryEnv returns ANTHROPIC_API_KEY', () => {
  auth.setApiKey('anthropic', 'sk-ant-test-key');
  const env = auth.getFactoryEnv();
  assert.equal(env.ANTHROPIC_API_KEY, 'sk-ant-test-key');
  assert.ok(!env.OPENAI_API_KEY, 'OPENAI_API_KEY should not be set');
});

test('setApiKey then getFactoryEnv returns OPENAI_API_KEY', () => {
  auth.setApiKey('openai', 'sk-openai-test-key');
  const env = auth.getFactoryEnv();
  assert.equal(env.OPENAI_API_KEY, 'sk-openai-test-key');
  assert.ok(!env.ANTHROPIC_API_KEY, 'ANTHROPIC_API_KEY should not be set');
});

test('setApiKey is case-insensitive for provider name', () => {
  auth.setApiKey('Anthropic', 'sk-ant-case-test');
  const env = auth.getFactoryEnv();
  assert.equal(env.ANTHROPIC_API_KEY, 'sk-ant-case-test');
});

test('getFactoryEnv returns empty object when no keys are set', () => {
  const env = auth.getFactoryEnv();
  assert.deepEqual(env, {});
});

// ---- key never written to machine folder -----------------------------------

test('setApiKey does not write any file into the machine folder', () => {
  const base = tmpDir();
  const mp = machinePath(base);
  const secretKey = 'sk-ant-super-secret-do-not-persist';

  auth.setApiKey('anthropic', secretKey);

  // No file inside the machine folder should contain the key
  const contents = allFileContents(mp);
  assert.ok(
    !contents.includes(secretKey),
    'API key must not appear in any file inside the machine folder'
  );
  assert.deepEqual(allFiles(mp), [], 'no files should be written to machine folder');
});

test('API key does not appear in console output when set', () => {
  const secretKey = 'sk-ant-do-not-log-me';
  const output = captureConsole(() => {
    auth.setApiKey('anthropic', secretKey);
    auth.getFactoryEnv();
  });
  assert.ok(
    !output.includes(secretKey),
    'API key must not appear in console output'
  );
});

// ---- HTTP routes -----------------------------------------------------------

function request(method, url, body) {
  const app = require('../server/index.js');
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const opts = {
        hostname: '127.0.0.1',
        port,
        path: url,
        method: method.toUpperCase(),
        headers: { 'Content-Type': 'application/json' },
      };
      const req = http.request(opts, (res) => {
        let raw = '';
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          server.close();
          try {
            resolve({ status: res.statusCode, body: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode, body: raw });
          }
        });
      });
      req.on('error', (err) => { server.close(); reject(err); });
      if (body !== undefined) req.write(JSON.stringify(body));
      req.end();
    });
  });
}

test('POST /api/auth/api-key returns 400 when provider is missing', async () => {
  const { status, body } = await request('POST', '/api/auth/api-key', { key: 'sk-test' });
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/auth/api-key returns 400 when key is missing', async () => {
  const { status, body } = await request('POST', '/api/auth/api-key', { provider: 'anthropic' });
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/auth/api-key returns ok:true and stores key in memory', async () => {
  const { status, body } = await request('POST', '/api/auth/api-key', {
    provider: 'anthropic',
    key: 'sk-ant-http-test',
  });
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  // Key should be in memory now
  const env = auth.getFactoryEnv();
  assert.equal(env.ANTHROPIC_API_KEY, 'sk-ant-http-test');
});

test('POST /api/auth/api-key response does not echo the key back', async () => {
  const secretKey = 'sk-ant-do-not-echo';
  const { body } = await request('POST', '/api/auth/api-key', {
    provider: 'anthropic',
    key: secretKey,
  });
  const responseText = JSON.stringify(body);
  assert.ok(!responseText.includes(secretKey), 'response must not contain the API key');
});

test('POST /api/auth/pi-login returns 400 when target is missing', async () => {
  const { status, body } = await request('POST', '/api/auth/pi-login', {
    line: 'careful',
    machine: 'planner',
  });
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/auth/pi-login returns 400 when line is missing', async () => {
  const base = tmpDir();
  const { status, body } = await request('POST', '/api/auth/pi-login', {
    target: base,
    machine: 'planner',
  });
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/auth/pi-login returns 400 when machine is missing', async () => {
  const base = tmpDir();
  const { status, body } = await request('POST', '/api/auth/pi-login', {
    target: base,
    line: 'careful',
  });
  assert.equal(status, 400);
  assert.ok(body.error);
});

// ---- path traversal rejection -------------------------------------------

test('POST /api/auth/pi-login rejects machine with path traversal (../)', async () => {
  const base = tmpDir();
  const { status, body } = await request('POST', '/api/auth/pi-login', {
    target: base,
    line: 'careful',
    machine: '../../../tmp/evil',
  });
  assert.equal(status, 400);
  assert.ok(body.error, 'should return an error message');
  // Nothing should have been created outside the base dir
  const evil = path.join(os.tmpdir(), 'evil');
  assert.ok(!fs.existsSync(evil), 'must not create directory outside target');
});

test('POST /api/auth/pi-login rejects line with path traversal (../)', async () => {
  const base = tmpDir();
  const { status, body } = await request('POST', '/api/auth/pi-login', {
    target: base,
    line: '../../evil-line',
    machine: 'planner',
  });
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/auth/pi-login rejects machine containing a slash', async () => {
  const base = tmpDir();
  const { status, body } = await request('POST', '/api/auth/pi-login', {
    target: base,
    line: 'careful',
    machine: 'sub/machine',
  });
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/auth/pi-login rejects absolute machine path', async () => {
  const base = tmpDir();
  const { status, body } = await request('POST', '/api/auth/pi-login', {
    target: base,
    line: 'careful',
    machine: '/tmp/abs-machine',
  });
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/auth/pi-login creates symlink in machine folder', async () => {
  const base = tmpDir();
  const { status, body } = await request('POST', '/api/auth/pi-login', {
    target: base,
    line: 'careful',
    machine: 'planner',
  });
  assert.equal(status, 200);
  assert.equal(body.ok, true);

  const dest = path.join(base, '.assembly-lines', 'careful', 'machines', 'planner', 'auth.json');
  const stat = fs.lstatSync(dest);
  assert.ok(stat.isSymbolicLink(), 'auth.json should be a symlink');
  assert.equal(
    fs.readlinkSync(dest),
    path.join(os.homedir(), '.pi', 'agent', 'auth.json')
  );
});


