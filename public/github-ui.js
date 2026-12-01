'use strict';
/**
 * github-ui.js — GitHub controls for Factory Studio.
 *
 * Pure helpers (testable in Node.js):
 *   cloneRepo(repoUrl, target)   — POST /api/github/clone
 *   pushRepo(target)             — POST /api/github/push
 *
 * Browser-only section at the bottom wires Clone, Push and auto-push
 * controls to those helpers and hooks into the run-state-changed event
 * dispatched by logs-ui.js.
 */

/* ── Pure helpers ─────────────────────────────────────────────────────────── */

/**
 * Clone a repository into a target folder.
 * @param {string} repoUrl
 * @param {string} target
 * @param {function} [fetchFn]  Optional fetch implementation (for testing)
 * @returns {Promise<{ ok: boolean, output: string, skipped?: boolean, error?: string }>}
 */
async function cloneRepo(repoUrl, target, fetchFn) {
  const f = fetchFn || fetch;
  const resp = await f('/api/github/clone', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repoUrl, target })
  });
  const data = await resp.json().catch(() => ({ error: resp.statusText }));
  if (!resp.ok) {
    throw new Error(data.error || `Clone failed (${resp.status})`);
  }
  return data;
}

/**
 * Push commits in the repo at target to its remote.
 * @param {string} target
 * @param {function} [fetchFn]  Optional fetch implementation (for testing)
 * @returns {Promise<{ ok: boolean, output: string, error?: string }>}
 */
async function pushRepo(target, fetchFn) {
  const f = fetchFn || fetch;
  const resp = await f('/api/github/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target })
  });
  const data = await resp.json().catch(() => ({ error: resp.statusText }));
  if (!resp.ok) {
    throw new Error(data.error || `Push failed (${resp.status})`);
  }
  return data;
}

/* ── Export seam (Node.js / tests) ─────────────────────────────────────────── */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { cloneRepo, pushRepo };
}

/* istanbul ignore next */
if (typeof document !== 'undefined') (function () {
  /* ── DOM refs ──────────────────────────────────────────────────────────── */
  const hdrRepoUrl  = document.getElementById('hdr-repo-url');
  const hdrClone    = document.getElementById('hdr-clone');
  const hdrPush     = document.getElementById('hdr-push');
  const hdrAutoPush = document.getElementById('hdr-auto-push');
  const githubStatus = document.getElementById('github-status');

  if (!hdrClone || !hdrPush) return; // controls not present

  /* ── Helpers ─────────────────────────────────────────────────────────── */

  function getTarget() {
    const el = document.getElementById('hdr-target');
    return el ? el.value.trim() : '';
  }

  function getRepoUrl() {
    return hdrRepoUrl ? hdrRepoUrl.value.trim() : '';
  }

  function showStatus(text, isError) {
    if (!githubStatus) return;
    githubStatus.textContent = text;
    githubStatus.style.display = text ? 'inline-block' : 'none';
    githubStatus.style.background = isError ? '#7f1d1d' : '#14532d';
    githubStatus.style.color      = isError ? '#fca5a5' : '#86efac';
    if (text && !isError) {
      // Auto-hide success messages after 4 seconds
      setTimeout(() => {
        if (githubStatus.textContent === text) {
          githubStatus.style.display = 'none';
        }
      }, 4000);
    }
  }

  function setWorking(working) {
    if (hdrClone) hdrClone.disabled = working;
    if (hdrPush)  hdrPush.disabled  = working;
  }

  /* ── Clone ───────────────────────────────────────────────────────────── */

  hdrClone.addEventListener('click', async () => {
    const repoUrl = getRepoUrl();
    const target  = getTarget();
    if (!repoUrl) { showStatus('Enter a repo URL first', true); return; }
    if (!target)  { showStatus('Enter a target folder first', true); return; }

    setWorking(true);
    showStatus('Cloning…', false);
    try {
      const result = await cloneRepo(repoUrl, target);
      if (result.skipped) {
        showStatus('Already cloned — skipped', false);
      } else if (result.ok) {
        showStatus('Cloned successfully', false);
      } else {
        showStatus('Clone failed: ' + (result.output || ''), true);
      }
    } catch (err) {
      showStatus(err.message, true);
    } finally {
      setWorking(false);
    }
  });

  /* ── Push ────────────────────────────────────────────────────────────── */

  async function doPush() {
    const target = getTarget();
    if (!target) { showStatus('Enter a target folder first', true); return; }

    setWorking(true);
    showStatus('Pushing…', false);
    try {
      const result = await pushRepo(target);
      if (result.ok) {
        showStatus('Pushed successfully', false);
      } else {
        showStatus('Push failed: ' + (result.output || ''), true);
      }
    } catch (err) {
      showStatus(err.message, true);
    } finally {
      setWorking(false);
    }
  }

  hdrPush.addEventListener('click', doPush);

  /* ── Auto-push on run finish ─────────────────────────────────────────── */

  document.addEventListener('run-state-changed', (e) => {
    const state = e.detail && e.detail.state;
    if (state === 'finished' && hdrAutoPush && hdrAutoPush.checked) {
      doPush();
    }
  });

}()); // end browser-only IIFE
