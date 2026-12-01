'use strict';
// factory-status.js — shows whether the studio's factory daemon is up and
// what it is doing, and offers to restart it.

/**
 * Pure: the pill's text and class for a status reply. When nothing is
 * running, the pill says how the last run this page saw ended, so a run
 * that finished does not just fade into "idle".
 * @param {object} status   The reply from /api/factory/status.
 * @param {{ name: string, state: string }} [lastRun]  The last run-state change seen.
 */
function formatFactoryStatus(status, lastRun) {
  if (!status || !status.running) return { text: 'factory: stopped', className: 'factory-status off' };
  if (status.run) {
    const who = status.machines && status.machines.length ? ` (${status.machines.join(', ')})` : '';
    return { text: `factory: running ${status.run}${who}`, className: 'factory-status busy' };
  }
  if (lastRun && lastRun.state === 'finished') return { text: `factory: idle · ${lastRun.name} finished ✓`, className: 'factory-status on' };
  if (lastRun && lastRun.state === 'failed')   return { text: `factory: idle · ${lastRun.name} failed ✕`, className: 'factory-status off' };
  if (lastRun && lastRun.state === 'stopped')  return { text: `factory: idle · ${lastRun.name} stopped`, className: 'factory-status on' };
  return { text: 'factory: idle', className: 'factory-status on' };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { formatFactoryStatus };
}

/* istanbul ignore next */
if (typeof document !== 'undefined') (function () {
  const pill = document.getElementById('factory-status');
  const restart = document.getElementById('hdr-restart-factory');
  if (!pill) return;

  let lastRun = null;
  document.addEventListener('run-state-changed', (e) => {
    const d = e.detail || {};
    lastRun = d.state === 'started' ? null : { name: d.name || 'run', state: d.state };
    refresh();
  });

  async function refresh() {
    try {
      const resp = await fetch('/api/factory/status');
      const fmt = formatFactoryStatus(await resp.json(), lastRun);
      pill.textContent = fmt.text;
      pill.className = fmt.className;
    } catch (_err) {
      pill.textContent = 'factory: ?';
      pill.className = 'factory-status off';
    }
  }

  if (restart) {
    restart.addEventListener('click', async () => {
      restart.disabled = true;
      try { await fetch('/api/factory/restart', { method: 'POST' }); } catch (_err) { /* shown by refresh */ }
      restart.disabled = false;
      refresh();
    });
  }

  refresh();
  setInterval(refresh, 5000);
}());
