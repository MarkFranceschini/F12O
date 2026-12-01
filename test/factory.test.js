/**
 * Tests for server/factory.js and the /api/factory/* HTTP routes.
 *
 * bin/factory is stubbed: we write a small shell script to a temp dir and
 * point FACTORY_BIN at it so no real factory binary is needed.
 *
 * ALLOWED_TARGET_ROOT is set to the real tmpdir so all temporary test
 * directories are accepted; paths outside it (e.g. /etc) are rejected.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

// ---- stub setup ------------------------------------------------------------

let stubDir;
let stubBin;
// A valid target path under ALLOWED_TARGET_ROOT for HTTP route tests
let validTarget;

function writeStub(script) {
  fs.writeFileSync(stubBin, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

before(() => {
  stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-stub-'));
  stubBin = path.join(stubDir, 'factory');
  // Default stub: succeed and echo args
  writeStub('echo "$@"; exit 0');
  process.env.FACTORY_BIN = stubBin;
  // Restrict allowed root to the real tmpdir so symlinks (macOS /tmp → /private/tmp) are handled
  process.env.ALLOWED_TARGET_ROOT = fs.realpathSync(os.tmpdir());
  // A valid pre-existing target inside the allowed root for HTTP tests
  validTarget = stubDir;
});

after(() => {
  delete process.env.FACTORY_BIN;
  delete process.env.ALLOWED_TARGET_ROOT;
  fs.rmSync(stubDir, { recursive: true, force: true });
});

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'factory-test-'));
}

// ---- unit tests for module functions ----------------------------------------

test('checkLine runs --check and returns ok:true on exit 0', () => {
  writeStub('echo "check output"; exit 0');
  const { checkLine } = require('../server/factory.js');
  const result = checkLine('/some/target', 'careful');
  assert.equal(result.ok, true);
  assert.equal(result.exitCode, 0);
  assert.ok(result.output.includes('check output'));
});

test('checkLine returns ok:false when bin/factory exits non-zero', () => {
  writeStub('echo "bad line"; exit 1');
  const { checkLine } = require('../server/factory.js');
  const result = checkLine('/some/target', 'careful');
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 1);
  assert.ok(result.output.includes('bad line'));
});

test('checkLine passes --check --target --line flags', () => {
  writeStub('echo "args: $@"; exit 0');
  const { checkLine } = require('../server/factory.js');
  const result = checkLine('/my/target', 'myline');
  assert.ok(result.output.includes('--check'), 'should include --check');
  assert.ok(result.output.includes('--target'), 'should include --target');
  assert.ok(result.output.includes('/my/target'), 'should include target path');
  assert.ok(result.output.includes('--line'), 'should include --line');
  assert.ok(result.output.includes('myline'), 'should include line name');
});

test('stopRun runs stop subcommand with name and target', () => {
  writeStub('echo "stopped: $@"; exit 0');
  const { stopRun } = require('../server/factory.js');
  const result = stopRun('myrun', '/my/target');
  assert.equal(result.ok, true);
  assert.ok(result.output.includes('stop'), 'should use stop subcommand');
  assert.ok(result.output.includes('myrun'), 'should include run name');
  assert.ok(result.output.includes('/my/target'), 'should include target');
});

test('startRun writes seed.md to target and returns ok:true', () => {
  writeStub('exit 0');
  const { startRun } = require('../server/factory.js');
  const target = tmpDir();
  const result = startRun('testrun', target, 'careful', 'Build a tetris game.');
  assert.equal(result.ok, true);
  const seedPath = path.join(target, 'seed.md');
  assert.ok(fs.existsSync(seedPath), 'seed.md should be written');
  const seedContent = fs.readFileSync(seedPath, 'utf8');
  assert.equal(seedContent, 'Build a tetris game.');
});

test('startRun writes empty seed.md when seed is omitted', () => {
  writeStub('exit 0');
  const { startRun } = require('../server/factory.js');
  const target = tmpDir();
  startRun('testrun', target, 'careful');
  const seedPath = path.join(target, 'seed.md');
  assert.ok(fs.existsSync(seedPath), 'seed.md should be written even when empty');
  const seedContent = fs.readFileSync(seedPath, 'utf8');
  assert.equal(seedContent, '');
});

// ---- validateTarget / validateIdentifier unit tests -------------------------

test('validateTarget rejects a path containing ..', () => {
  const { validateTarget } = require('../server/factory.js');
  assert.throws(() => validateTarget('/tmp/../etc'), (err) => {
    assert.equal(err.status, 400);
    assert.ok(err.message.includes('..'));
    return true;
  });
});

test('validateTarget rejects a path outside the allowed root', () => {
  const { validateTarget } = require('../server/factory.js');
  assert.throws(() => validateTarget('/etc/passwd'), (err) => {
    assert.equal(err.status, 400);
    assert.ok(err.message.includes('allowed root'));
    return true;
  });
});

test('validateTarget accepts a path inside the allowed root', () => {
  const { validateTarget } = require('../server/factory.js');
  const inside = path.join(os.tmpdir(), 'valid-subdir');
  // should not throw
  const result = validateTarget(inside);
  assert.ok(typeof result === 'string');
});

test('validateIdentifier rejects a value containing ..', () => {
  const { validateIdentifier } = require('../server/factory.js');
  assert.throws(() => validateIdentifier('../evil', 'name'), (err) => {
    assert.equal(err.status, 400);
    return true;
  });
});

test('validateIdentifier rejects a value with a leading hyphen', () => {
  const { validateIdentifier } = require('../server/factory.js');
  assert.throws(() => validateIdentifier('-flag', 'name'), (err) => {
    assert.equal(err.status, 400);
    return true;
  });
});

test('validateIdentifier accepts safe identifiers', () => {
  const { validateIdentifier } = require('../server/factory.js');
  assert.equal(validateIdentifier('run-1', 'name'), 'run-1');
  assert.equal(validateIdentifier('careful', 'line'), 'careful');
  assert.equal(validateIdentifier('planner', 'machine'), 'planner');
});

// ---- HTTP route tests -------------------------------------------------------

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

test('POST /api/factory/check returns 400 when target is missing', async () => {
  writeStub('exit 0');
  const { status, body } = await request('POST', '/api/factory/check', { line: 'careful' });
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/factory/check returns 400 when line is missing', async () => {
  writeStub('exit 0');
  const { status, body } = await request('POST', '/api/factory/check', { target: validTarget });
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/factory/check returns ok:true on success', async () => {
  writeStub('echo "line is valid"; exit 0');
  const { status, body } = await request('POST', '/api/factory/check', {
    target: validTarget,
    line: 'careful',
  });
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.ok(body.output.includes('line is valid'));
});

test('POST /api/factory/check returns ok:false when factory rejects', async () => {
  writeStub('echo "missing machine"; exit 2');
  const { status, body } = await request('POST', '/api/factory/check', {
    target: validTarget,
    line: 'careful',
  });
  assert.equal(status, 200);
  assert.equal(body.ok, false);
  assert.ok(body.output.includes('missing machine'));
});

test('POST /api/factory/run returns 400 when name is missing', async () => {
  writeStub('exit 0');
  const target = tmpDir();
  const { status, body } = await request('POST', '/api/factory/run', {
    target,
    line: 'careful',
    seed: 'Build something',
  });
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/factory/run returns ok:true and writes seed.md', async () => {
  writeStub('exit 0');
  const target = tmpDir();
  const { status, body } = await request('POST', '/api/factory/run', {
    name: 'run-1',
    target,
    line: 'careful',
    seed: 'Build a game.',
  });
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  // seed.md should be written synchronously before the factory is spawned
  const seedPath = path.join(target, 'seed.md');
  assert.ok(fs.existsSync(seedPath), 'seed.md should exist');
  assert.equal(fs.readFileSync(seedPath, 'utf8'), 'Build a game.');
});

test('POST /api/factory/stop returns 400 when name is missing', async () => {
  writeStub('exit 0');
  const { status, body } = await request('POST', '/api/factory/stop', { target: validTarget });
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/factory/stop returns ok:true on success', async () => {
  writeStub('echo "stopped"; exit 0');
  const { status, body } = await request('POST', '/api/factory/stop', {
    name: 'run-1',
    target: validTarget,
  });
  assert.equal(status, 200);
  assert.equal(body.ok, true);
});

// ---- security: input validation on HTTP routes ------------------------------

test('POST /api/factory/run rejects target outside allowed root with 400 and writes no file', async () => {
  // Track whether the stub was invoked by writing a marker
  const markerPath = path.join(stubDir, 'invoked.txt');
  if (fs.existsSync(markerPath)) fs.unlinkSync(markerPath);
  writeStub(`echo "invoked" > "${markerPath}"; exit 0`);

  const badTarget = '/etc';          // outside ALLOWED_TARGET_ROOT (tmpdir)
  const { status, body } = await request('POST', '/api/factory/run', {
    name: 'run-1',
    target: badTarget,
    line: 'careful',
    seed: 'Build something',
  });

  assert.equal(status, 400, 'should return 400 for out-of-root target');
  assert.ok(body.error, 'should include an error message');
  assert.ok(!fs.existsSync(markerPath), 'factory binary must not be spawned');
  // No seed.md should be created under /etc
  assert.ok(!fs.existsSync('/etc/seed.md'), 'seed.md must not be written outside allowed root');
});

test('POST /api/factory/run rejects target with .. with 400 and writes no file', async () => {
  const markerPath = path.join(stubDir, 'invoked2.txt');
  if (fs.existsSync(markerPath)) fs.unlinkSync(markerPath);
  writeStub(`echo "invoked" > "${markerPath}"; exit 0`);

  const target = tmpDir();
  const badTarget = target + '/../..';  // traversal
  const { status, body } = await request('POST', '/api/factory/run', {
    name: 'run-1',
    target: badTarget,
    line: 'careful',
    seed: 'Build something',
  });

  assert.equal(status, 400, 'should return 400 for .. in target');
  assert.ok(body.error, 'should include an error message');
  assert.ok(!fs.existsSync(markerPath), 'factory binary must not be spawned');
});

test('POST /api/factory/run rejects name with .. with 400 and writes no file', async () => {
  const markerPath = path.join(stubDir, 'invoked3.txt');
  if (fs.existsSync(markerPath)) fs.unlinkSync(markerPath);
  writeStub(`echo "invoked" > "${markerPath}"; exit 0`);

  const target = tmpDir();
  const { status, body } = await request('POST', '/api/factory/run', {
    name: '../evil',
    target,
    line: 'careful',
    seed: 'Build something',
  });

  assert.equal(status, 400, 'should return 400 for .. in name');
  assert.ok(body.error, 'should include an error message');
  assert.ok(!fs.existsSync(markerPath), 'factory binary must not be spawned');
  assert.ok(!fs.existsSync(path.join(target, 'seed.md')), 'seed.md must not be written');
});

test('POST /api/factory/run rejects name with leading hyphen with 400 and writes no file', async () => {
  const markerPath = path.join(stubDir, 'invoked4.txt');
  if (fs.existsSync(markerPath)) fs.unlinkSync(markerPath);
  writeStub(`echo "invoked" > "${markerPath}"; exit 0`);

  const target = tmpDir();
  const { status, body } = await request('POST', '/api/factory/run', {
    name: '-flag',
    target,
    line: 'careful',
    seed: 'Build something',
  });

  assert.equal(status, 400, 'should return 400 for leading-hyphen name');
  assert.ok(body.error, 'should include an error message');
  assert.ok(!fs.existsSync(markerPath), 'factory binary must not be spawned');
  assert.ok(!fs.existsSync(path.join(target, 'seed.md')), 'seed.md must not be written');
});

test('POST /api/factory/run rejects line with .. with 400 and writes no file', async () => {
  const markerPath = path.join(stubDir, 'invoked5.txt');
  if (fs.existsSync(markerPath)) fs.unlinkSync(markerPath);
  writeStub(`echo "invoked" > "${markerPath}"; exit 0`);

  const target = tmpDir();
  const { status, body } = await request('POST', '/api/factory/run', {
    name: 'run-1',
    target,
    line: '../bad-line',
    seed: 'Build something',
  });

  assert.equal(status, 400, 'should return 400 for .. in line');
  assert.ok(body.error, 'should include an error message');
  assert.ok(!fs.existsSync(markerPath), 'factory binary must not be spawned');
  assert.ok(!fs.existsSync(path.join(target, 'seed.md')), 'seed.md must not be written');
});
