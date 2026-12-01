/**
 * auth.js — authentication handling for assembly line machines.
 *
 * Two strategies:
 *   1. Pi login: link ~/.pi/agent/auth.json into the machine folder as a
 *      symlink so the pi harness can find it.  The credential file itself is
 *      never copied into the machine folder.
 *   2. API key: kept in memory only and injected into the factory's env at
 *      run time (ANTHROPIC_API_KEY / OPENAI_API_KEY).  Never written to
 *      disk inside a machine folder and never logged.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// In-memory store: lowercase provider name -> key string.
// Keys are never written to machine folders or to any git-tracked location.
// Exported as _keyStore so tests can reset state directly without a helper.
const _keyStore = {};

/**
 * Link ~/.pi/agent/auth.json into machinePath as auth.json.
 * Creates a symlink so the pi harness finds its credential.
 * The credential content is never written or copied into the machine folder.
 *
 * @param {string} machinePath – absolute path to the machine's folder
 * @returns {{ ok: true }}
 */
function linkPiLogin(machinePath) {
  const src = path.join(os.homedir(), '.pi', 'agent', 'auth.json');
  const dest = path.join(machinePath, 'auth.json');
  // Remove stale symlink or file if present
  try {
    fs.lstatSync(dest);
    fs.unlinkSync(dest);
  } catch { /* dest does not exist */ }
  fs.symlinkSync(src, dest);
  return { ok: true };
}

/**
 * Store an API key for a provider in memory only.
 * The key is never written to disk inside any machine folder.
 *
 * @param {string} provider – 'anthropic' or 'openai' (case-insensitive)
 * @param {string} key      – the raw API key value
 * @returns {{ ok: true }}
 */
function setApiKey(provider, key) {
  _keyStore[provider.toLowerCase()] = key;
  return { ok: true };
}

/**
 * Return an env-var object suitable for merging into a factory child-process
 * environment.  Only populated keys are included.
 *
 * @returns {{ ANTHROPIC_API_KEY?: string, OPENAI_API_KEY?: string }}
 */
function getFactoryEnv() {
  const env = {};
  if (_keyStore.anthropic) env.ANTHROPIC_API_KEY = _keyStore.anthropic;
  if (_keyStore.openai) env.OPENAI_API_KEY = _keyStore.openai;
  return env;
}

/**
 * Validate a path segment (line or machine name) so it cannot escape the
 * intended directory.  Rejects values that:
 *   - are falsy / not a string
 *   - contain a '/' separator (would descend into a sub-path)
 *   - equal '..' or contain '..' as a component (parent-traversal)
 *   - look like an absolute path (start with '/')
 *
 * @param {string} segment
 * @returns {boolean} true when the segment is safe to use in path.join
 */
function isSafeSegment(segment) {
  if (typeof segment !== 'string' || segment === '') return false;
  // Reject absolute paths
  if (path.isAbsolute(segment)) return false;
  // Reject anything that contains a slash (forward) or backslash
  if (segment.includes('/') || segment.includes('\\')) return false;
  // Reject '..' anywhere in the segment
  if (segment.split(path.sep).includes('..')) return false;
  // Extra guard: normalised form must equal the raw value
  if (path.normalize(segment) !== segment) return false;
  return true;
}

/**
 * Mount auth HTTP routes onto an Express app.
 *
 *   POST   /api/auth/pi-login   { target, line, machine }
 *   POST   /api/auth/api-key    { provider, key }
 */
function mountRoutes(app) {
  // POST /api/auth/pi-login
  app.post('/api/auth/pi-login', (req, res) => {
    const { target, line, machine } = req.body || {};
    if (!target) return res.status(400).json({ error: 'target is required' });
    if (!line) return res.status(400).json({ error: 'line is required' });
    if (!machine) return res.status(400).json({ error: 'machine is required' });
    if (!isSafeSegment(line))
      return res.status(400).json({ error: 'line must be a simple folder name with no path separators or traversal' });
    if (!isSafeSegment(machine))
      return res.status(400).json({ error: 'machine must be a simple folder name with no path separators or traversal' });
    const machinePath = path.join(target, '.assembly-lines', line, 'machines', machine);
    try {
      fs.mkdirSync(machinePath, { recursive: true });
      linkPiLogin(machinePath);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/auth/api-key — key accepted in body, never echoed back or logged
  app.post('/api/auth/api-key', (req, res) => {
    const { provider, key } = req.body || {};
    if (!provider) return res.status(400).json({ error: 'provider is required' });
    if (!key) return res.status(400).json({ error: 'key is required' });
    setApiKey(provider, key);
    res.json({ ok: true });
  });

}

module.exports = {
  _keyStore,
  isSafeSegment,
  linkPiLogin,
  setApiKey,
  getFactoryEnv,
  mountRoutes,
};
