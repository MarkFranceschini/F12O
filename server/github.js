/**
 * github.js — clone a repo into a target and push commits with local git credentials.
 *
 * Security: `target` is validated with the same validateTarget used elsewhere.
 * `repoUrl` must be a recognised git URL scheme; it is passed as a spawn argument
 * (not to a shell) so no additional shell-injection escaping is needed.
 *
 * Endpoints:
 *   POST /api/github/clone  { repoUrl, target }
 *   POST /api/github/push   { target }
 */

const { spawnSync } = require('child_process');
const { validateTarget } = require('./factory.js');

/**
 * Validate a git repository URL.
 * Accepts: http(s)://, git://, git@, ssh://, file://, or absolute filesystem paths.
 * Rejects empty strings and anything that starts with a suspicious character.
 */
function validateRepoUrl(url) {
  if (!url || typeof url !== 'string') {
    const err = new Error('repoUrl is required');
    err.status = 400;
    throw err;
  }
  const accepted =
    /^https?:\/\//.test(url) ||
    /^git:\/\//.test(url) ||
    /^git@/.test(url) ||
    /^ssh:\/\//.test(url) ||
    /^file:\/\//.test(url) ||
    /^\//.test(url); // absolute local path (used in tests with a bare repo)

  if (!accepted) {
    const err = new Error('repoUrl must be a valid git URL (https, git, ssh, file or absolute path)');
    err.status = 400;
    throw err;
  }
  return url;
}

/**
 * Run a git command synchronously inside `cwd`.
 * Returns { ok, output, exitCode }.
 */
function runGit(args, cwd) {
  const result = spawnSync('git', args, {
    encoding: 'utf8',
    cwd: cwd || undefined,
  });
  const output = (result.stdout || '') + (result.stderr || '');
  const exitCode = result.status !== null ? result.status : 1;
  return { ok: exitCode === 0, output, exitCode };
}

/**
 * Clone `repoUrl` into `target`.
 * If the target already contains a `.git` directory the clone is skipped and
 * { ok: true, skipped: true } is returned.
 */
function cloneRepo(repoUrl, target) {
  const fs = require('fs');
  const path = require('path');

  // If a git repo is already there, skip
  if (fs.existsSync(path.join(target, '.git'))) {
    return { ok: true, output: '', exitCode: 0, skipped: true };
  }

  // git clone <url> <target>  — git creates the directory
  return runGit(['clone', repoUrl, target]);
}

/**
 * Push the current branch of the repo in `target` to its tracked remote.
 */
function pushRepo(target) {
  return runGit(['push'], target);
}

/**
 * Mount GitHub HTTP routes onto an Express app.
 */
function mountRoutes(app) {
  // POST /api/github/clone
  app.post('/api/github/clone', (req, res) => {
    const { repoUrl, target } = req.body || {};
    if (!repoUrl) return res.status(400).json({ error: 'repoUrl is required' });
    if (!target) return res.status(400).json({ error: 'target is required' });
    try {
      const safeUrl = validateRepoUrl(repoUrl);
      const safeTarget = validateTarget(target);
      const result = cloneRepo(safeUrl, safeTarget);
      res.json(result);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  // POST /api/github/push
  app.post('/api/github/push', (req, res) => {
    const { target } = req.body || {};
    if (!target) return res.status(400).json({ error: 'target is required' });
    try {
      const safeTarget = validateTarget(target);
      const result = pushRepo(safeTarget);
      res.json(result);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });
}

module.exports = {
  cloneRepo,
  pushRepo,
  validateRepoUrl,
  mountRoutes,
};
