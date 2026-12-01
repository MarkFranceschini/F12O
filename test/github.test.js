/**
 * Tests for server/github.js and the /api/github/* HTTP routes.
 *
 * Uses a local bare git repo as the remote so no network access is needed.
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
const { spawnSync } = require('child_process');

// ---- setup -----------------------------------------------------------------

let tmpRoot;

/** Create a temporary directory under tmpRoot. */
function tmpDir(prefix = 'gh-test-') {
  return fs.mkdtempSync(path.join(tmpRoot, prefix));
}

/**
 * Initialise a bare repository and return its path.
 * Adds an initial commit so the repo is not empty.
 */
function makeBareRepo() {
  const bare = tmpDir('bare-');
  run('git', ['init', '--bare', bare]);
  // Create a working clone, make a commit, then push to the bare repo
  const work = tmpDir('seed-');
  run('git', ['clone', bare, work]);
  // Configure identity so git commit works in CI-like environments
  run('git', ['-C', work, 'config', 'user.email', 'test@example.com']);
  run('git', ['-C', work, 'config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(work, 'README.md'), '# test\n');
  run('git', ['-C', work, 'add', '.']);
  run('git', ['-C', work, 'commit', '-m', 'init']);
  run('git', ['-C', work, 'push', 'origin', 'HEAD']);
  return bare;
}

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', cwd });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed:\n${r.stderr}`);
  }
  return r.stdout;
}

before(() => {
  tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gh-root-')));
  process.env.ALLOWED_TARGET_ROOT = tmpRoot;
});

after(() => {
  delete process.env.ALLOWED_TARGET_ROOT;
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

// ---- unit tests for module functions ----------------------------------------

test('validateRepoUrl accepts an https URL', () => {
  const { validateRepoUrl } = require('../server/github.js');
  assert.equal(validateRepoUrl('https://github.com/owner/repo.git'), 'https://github.com/owner/repo.git');
});

test('validateRepoUrl accepts a git@ SSH URL', () => {
  const { validateRepoUrl } = require('../server/github.js');
  assert.equal(validateRepoUrl('git@github.com:owner/repo.git'), 'git@github.com:owner/repo.git');
});

test('validateRepoUrl accepts a file:// URL', () => {
  const { validateRepoUrl } = require('../server/github.js');
  assert.equal(validateRepoUrl('file:///tmp/bare.git'), 'file:///tmp/bare.git');
});

test('validateRepoUrl accepts an absolute path (for local bare repos)', () => {
  const { validateRepoUrl } = require('../server/github.js');
  assert.equal(validateRepoUrl('/tmp/bare.git'), '/tmp/bare.git');
});

test('validateRepoUrl rejects an empty string', () => {
  const { validateRepoUrl } = require('../server/github.js');
  assert.throws(() => validateRepoUrl(''), (err) => {
    assert.equal(err.status, 400);
    return true;
  });
});

test('validateRepoUrl rejects a relative path', () => {
  const { validateRepoUrl } = require('../server/github.js');
  assert.throws(() => validateRepoUrl('relative/path.git'), (err) => {
    assert.equal(err.status, 400);
    return true;
  });
});

test('cloneRepo clones a local bare repo into a target directory', () => {
  const { cloneRepo } = require('../server/github.js');
  const bare = makeBareRepo();
  const target = tmpDir('clone-');
  // Remove target so git clone can create it
  fs.rmdirSync(target);

  const result = cloneRepo(bare, target);
  assert.equal(result.ok, true, `clone failed: ${result.output}`);
  assert.ok(fs.existsSync(path.join(target, '.git')), '.git should exist after clone');
  assert.ok(fs.existsSync(path.join(target, 'README.md')), 'README.md should be cloned');
});

test('cloneRepo skips clone when .git already exists in target', () => {
  const { cloneRepo } = require('../server/github.js');
  const bare = makeBareRepo();
  const target = tmpDir('skip-clone-');
  fs.rmdirSync(target);
  // First clone
  cloneRepo(bare, target);
  // Second call should skip
  const result = cloneRepo(bare, target);
  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
});

test('pushRepo pushes a local commit to the bare remote', () => {
  const { cloneRepo, pushRepo } = require('../server/github.js');
  const bare = makeBareRepo();
  const target = tmpDir('push-');
  fs.rmdirSync(target);
  cloneRepo(bare, target);

  // Configure identity in the clone
  run('git', ['-C', target, 'config', 'user.email', 'test@example.com']);
  run('git', ['-C', target, 'config', 'user.name', 'Test']);

  // Make a new commit in the clone
  fs.writeFileSync(path.join(target, 'newfile.md'), '# new\n');
  run('git', ['-C', target, 'add', '.']);
  run('git', ['-C', target, 'commit', '-m', 'add newfile']);

  const result = pushRepo(target);
  assert.equal(result.ok, true, `push failed: ${result.output}`);

  // Verify the commit reached the bare repo by cloning again into a fresh dir
  const verify = tmpDir('verify-');
  fs.rmdirSync(verify);
  cloneRepo(bare, verify);
  assert.ok(fs.existsSync(path.join(verify, 'newfile.md')), 'pushed file should appear in a fresh clone');
});

// ---- HTTP route tests -------------------------------------------------------

function request(method, url, body) {
  // Require index fresh-ish (no need to bust cache for route tests since routes are stable)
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

test('POST /api/github/clone returns 400 when repoUrl is missing', async () => {
  const target = tmpDir('http-');
  const { status, body } = await request('POST', '/api/github/clone', { target });
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/github/clone returns 400 when target is missing', async () => {
  const { status, body } = await request('POST', '/api/github/clone', {
    repoUrl: 'https://github.com/owner/repo.git',
  });
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/github/clone returns 400 for a relative repoUrl', async () => {
  const target = tmpDir('http-rel-');
  const { status, body } = await request('POST', '/api/github/clone', {
    repoUrl: 'relative/repo',
    target,
  });
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/github/clone returns 400 for a target outside allowed root', async () => {
  const bare = makeBareRepo();
  const { status, body } = await request('POST', '/api/github/clone', {
    repoUrl: bare,
    target: '/etc/evil',
  });
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/github/clone clones a local bare repo', async () => {
  const bare = makeBareRepo();
  const target = tmpDir('http-clone-');
  fs.rmdirSync(target);

  const { status, body } = await request('POST', '/api/github/clone', {
    repoUrl: bare,
    target,
  });
  assert.equal(status, 200);
  assert.equal(body.ok, true, `clone failed: ${body.output}`);
  assert.ok(fs.existsSync(path.join(target, '.git')), '.git should exist after HTTP clone');
});

test('POST /api/github/push returns 400 when target is missing', async () => {
  const { status, body } = await request('POST', '/api/github/push', {});
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/github/push returns 400 for a target outside allowed root', async () => {
  const { status, body } = await request('POST', '/api/github/push', { target: '/etc' });
  assert.equal(status, 400);
  assert.ok(body.error);
});

test('POST /api/github/push pushes a commit via HTTP endpoint', async () => {
  const bare = makeBareRepo();
  const target = tmpDir('http-push-');
  fs.rmdirSync(target);

  // Clone via the HTTP endpoint
  await request('POST', '/api/github/clone', { repoUrl: bare, target });

  // Make a commit directly (not via HTTP — that's not a studio endpoint)
  run('git', ['-C', target, 'config', 'user.email', 'test@example.com']);
  run('git', ['-C', target, 'config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(target, 'pushed.md'), '# pushed\n');
  run('git', ['-C', target, 'add', '.']);
  run('git', ['-C', target, 'commit', '-m', 'http-push-test']);

  // Push via the HTTP endpoint
  const { status, body } = await request('POST', '/api/github/push', { target });
  assert.equal(status, 200);
  assert.equal(body.ok, true, `push failed: ${body.output}`);

  // Verify by cloning fresh
  const verify = tmpDir('http-verify-');
  fs.rmdirSync(verify);
  run('git', ['clone', bare, verify]);
  assert.ok(fs.existsSync(path.join(verify, 'pushed.md')), 'pushed file should appear in a fresh clone');
});
