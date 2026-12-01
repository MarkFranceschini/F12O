/**
 * factory.js — runs bin/factory sub-commands as child processes.
 *
 * The binary path is resolved from FACTORY_BIN env var, falling back to
 * bin/factory-<os>-<arch>, which `npm run build-factory` builds.
 *
 * Security: `target` is validated against ALLOWED_TARGET_ROOT (defaults to
 * os.homedir()).  `name`, `line` and `machine` must be safe identifiers
 * (alphanumeric, hyphens, underscores; no leading hyphen or dot).
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { getFactoryEnv } = require('./auth');

// The studio ships the factory: bin/factory-<os>-<arch>, built from
// factory/ by `npm run build-factory` (which `npm start` runs first when
// the binary is missing). A plain bin/factory serves too.
const STUDIO_BIN = path.join(__dirname, '..', 'bin');
const BUNDLED_BIN = path.join(STUDIO_BIN, `factory-${process.platform}-${process.arch}`);
const PLAIN_BIN = path.join(STUDIO_BIN, 'factory');

function factoryBin() {
  if (process.env.FACTORY_BIN) return process.env.FACTORY_BIN;
  return fs.existsSync(BUNDLED_BIN) ? BUNDLED_BIN : PLAIN_BIN;
}

// The factory's machines run pi through the bridge in the studio's bin/ and
// the pi the studio depends on: both go first on the PATH of every factory
// command, and so of the daemon the first command starts.
function factoryEnv() {
  const own = [STUDIO_BIN, path.join(__dirname, '..', 'node_modules', '.bin')];
  return {
    ...process.env,
    ...getFactoryEnv(),
    PATH: own.concat(process.env.PATH || '').join(path.delimiter),
  };
}

/** Return the allowed root for target paths (read at call time so tests can set env). */
function allowedRoot() {
  return process.env.ALLOWED_TARGET_ROOT || os.homedir();
}

/**
 * Resolve the real (symlink-free) path of `p`, walking up to the first
 * existing ancestor if `p` itself does not exist yet.
 */
function realpathBest(p) {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync(abs);
  } catch {
    // Try parent
    try {
      const parent = fs.realpathSync(path.dirname(abs));
      return path.join(parent, path.basename(abs));
    } catch {
      return abs;
    }
  }
}

/**
 * Validate `target` is inside the allowed root and contains no `..` components.
 * Returns the resolved absolute path on success.
 * Throws an Error with a `.status = 400` property on failure.
 */
function validateTarget(target) {
  if (!target || typeof target !== 'string') {
    throw statusError('target is required', 400);
  }
  // Reject any '..' component in the raw value
  if (target.split(/[\\/]/).some(p => p === '..')) {
    throw statusError('target must not contain .. components', 400);
  }
  const resolved = path.resolve(target);
  // Use real paths for comparison so macOS /tmp → /private/tmp symlinks are handled
  const resolvedReal = realpathBest(resolved);
  const root = realpathBest(allowedRoot());
  if (resolvedReal !== root && !resolvedReal.startsWith(root + path.sep)) {
    throw statusError('target must be inside the allowed root', 400);
  }
  return resolved;
}

/** Safe identifier: starts with alphanumeric, contains only alphanumeric/hyphens/underscores. */
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

/**
 * Validate a name/line/machine identifier.
 * Throws an Error with `.status = 400` on failure; returns the value on success.
 */
function validateIdentifier(value, fieldName) {
  if (!value || typeof value !== 'string') {
    throw statusError(`${fieldName} is required`, 400);
  }
  if (!SAFE_ID_RE.test(value)) {
    throw statusError(
      `${fieldName} must be a safe identifier (alphanumeric, hyphens, underscores; no leading hyphen or dot)`,
      400,
    );
  }
  return value;
}

function statusError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/**
 * Run a factory command synchronously and return { ok, output, exitCode }.
 * ok is true when the process exits with code 0.
 */
function runSync(args, env) {
  const result = spawnSync(factoryBin(), args, {
    encoding: 'utf8',
    env: { ...factoryEnv(), ...env },
  });
  const output = (result.stdout || '') + (result.stderr || '');
  const exitCode = result.status !== null ? result.status : 1;
  return { ok: exitCode === 0, output, exitCode };
}

/**
 * POST /api/factory/check
 * Body: { target, line }
 * Returns: { ok, output, exitCode }
 */
function checkLine(target, line) {
  return runSync(['--check', '--target', target, '--line', line]);
}

/**
 * POST /api/factory/run
 * Body: { name, target, line, seed }
 *   seed — text content; written to <target>/seed.md before starting.
 * Returns: { ok } — the factory process runs in the background.
 */
function startRun(name, target, line, seed) {
  // Write seed to <target>/seed.md
  const seedPath = path.join(target, 'seed.md');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(seedPath, seed || '', 'utf8');

  // The factory hands the run to its daemon and returns at once, so wait
  // for it: its exit code and output say whether the run really started,
  // and why not when it did not.
  return runSync(['--run', name, '--target', target, '--line', line, '--seed', seedPath]);
}

/**
 * POST /api/factory/stop
 * Body: { name, target }
 */
function stopRun(name, target) {
  return runSync(['stop', name, '--target', target]);
}

/**
 * GET /api/factory/status
 * Returns: { running: boolean, run: string|null, machines: string[], binary }
 * The factory daemon starts with the first run and stays up; this says
 * whether it is up and what it is doing.
 */
function factoryStatus() {
  const r = runSync(['status']);
  const status = { running: r.ok, run: null, machines: [], binary: factoryBin() };
  const m = r.output.match(/^run (\S+) is running; at work: (.*)$/m);
  if (m) {
    status.run = m[1];
    status.machines = m[2].split(',').map(x => x.trim()).filter(Boolean);
  }
  return status;
}

/**
 * POST /api/factory/restart
 * Stops the factory daemon, and with it any run; the next run starts a
 * fresh one, with the studio's current factory and environment.
 */
function stopFactory() {
  const r = runSync(['stop']);
  return { ok: true, wasRunning: r.ok, output: r.output };
}

/**
 * Mount factory HTTP routes onto an Express app.
 */
function mountRoutes(app) {
  app.get('/api/factory/status', (_req, res) => {
    try { res.json(factoryStatus()); } catch (err) { res.status(500).json({ error: err.message }); }
  });

  app.post('/api/factory/restart', (_req, res) => {
    try { res.json(stopFactory()); } catch (err) { res.status(500).json({ error: err.message }); }
  });

  app.post('/api/factory/check', (req, res) => {
    const { target, line } = req.body;
    if (!target) return res.status(400).json({ error: 'target is required' });
    if (!line) return res.status(400).json({ error: 'line is required' });
    try {
      const safeTarget = validateTarget(target);
      validateIdentifier(line, 'line');
      res.json(checkLine(safeTarget, line));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  app.post('/api/factory/run', (req, res) => {
    const { name, target, line, seed } = req.body;
    if (!name) return res.status(400).json({ error: 'name is required' });
    if (!target) return res.status(400).json({ error: 'target is required' });
    if (!line) return res.status(400).json({ error: 'line is required' });
    try {
      const safeName = validateIdentifier(name, 'name');
      const safeTarget = validateTarget(target);
      const safeLine = validateIdentifier(line, 'line');
      res.json(startRun(safeName, safeTarget, safeLine, seed || ''));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  app.post('/api/factory/stop', (req, res) => {
    const { name, target } = req.body;
    if (!name) return res.status(400).json({ error: 'name is required' });
    if (!target) return res.status(400).json({ error: 'target is required' });
    try {
      const safeName = validateIdentifier(name, 'name');
      const safeTarget = validateTarget(target);
      res.json(stopRun(safeName, safeTarget));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

}

module.exports = {
  checkLine,
  startRun,
  factoryStatus,
  stopFactory,
  factoryEnv,
  stopRun,
  mountRoutes,
  validateTarget,
  validateIdentifier,
};
