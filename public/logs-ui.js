'use strict';
/**
 * logs-ui.js — Logs section for Factory Studio.
 *
 * Pure helpers (testable in Node.js):
 *   makeLogsState()          — create an empty logs state object
 *   processLogEvent(state, event) — apply one SSE event to the state
 *   summariseMachines(state) — return { name, running, lines }[] sorted by name
 *
 * Browser-only section at the bottom subscribes to the SSE stream and
 * renders incoming events into the logs panel.
 */

/* ── Pure helpers ─────────────────────────────────────────────────────────── */

/**
 * Create an empty logs state.
 * @returns {{ machines: Object, runState: string|null, tokens: Object }}
 */
function makeLogsState() {
  return {
    machines: {},
    runState: null,
    runName: null,
    runError: null,
    tokens: { byMachine: {}, byProvider: {}, total: { in: 0, out: 0 } }
  };
}

/**
 * Apply one SSE event to the logs state.  Returns a new state object.
 *
 * Supported event kinds (from record.jsonl):
 *   line    — { kind:'line',    machine, text }     a machine printed text
 *   machine — { kind:'machine', name,   state }     'started' or 'finished'
 *   usage   — { kind:'usage',   machine, provider, in, out }
 *   run     — { kind:'run',     name,   state }     overall run state
 *   message — { kind:'message', machine, text }     message echo
 *
 * @param {{ machines: Object, runState: string|null, tokens: Object }} state
 * @param {object} event
 * @returns {{ machines: Object, runState: string|null, tokens: Object }}
 */
function processLogEvent(state, event) {
  if (!event || typeof event !== 'object') return state;

  const machines = Object.assign({}, state.machines);
  const tokens   = {
    byMachine: Object.assign({}, state.tokens.byMachine),
    byProvider: Object.assign({}, state.tokens.byProvider),
    total: Object.assign({}, state.tokens.total)
  };

  function ensureMachine(name) {
    if (!machines[name]) {
      machines[name] = { running: false, lines: [] };
    } else {
      machines[name] = Object.assign({}, machines[name]);
    }
    return machines[name];
  }

  switch (event.kind) {
    case 'line': {
      if (!event.machine) break;
      const m = ensureMachine(event.machine);
      m.lines = m.lines.concat(event.text != null ? [String(event.text)] : ['']);
      break;
    }
    case 'machine': {
      if (!event.name) break;
      const m = ensureMachine(event.name);
      m.running = event.state === 'started';
      break;
    }
    case 'usage': {
      const tokIn  = Number(event.in)  || 0;
      const tokOut = Number(event.out) || 0;
      if (!tokIn && !tokOut) break;

      // per machine
      if (event.machine) {
        const prev = tokens.byMachine[event.machine] || { in: 0, out: 0 };
        tokens.byMachine[event.machine] = { in: prev.in + tokIn, out: prev.out + tokOut };
        // also track on machine entry
        const m = ensureMachine(event.machine);
        m.tokensIn  = (m.tokensIn  || 0) + tokIn;
        m.tokensOut = (m.tokensOut || 0) + tokOut;
      }

      // per provider
      if (event.provider) {
        const prev = tokens.byProvider[event.provider] || { in: 0, out: 0 };
        tokens.byProvider[event.provider] = { in: prev.in + tokIn, out: prev.out + tokOut };
      }

      // overall
      tokens.total = { in: tokens.total.in + tokIn, out: tokens.total.out + tokOut };
      break;
    }
    case 'run': {
      const newState = event.state || null;
      const runName  = event.name || state.runName || null;
      const runError = event.error || null;
      /* dispatch a DOM event when a run finishes (browser only) */
      if (typeof document !== 'undefined' && newState && newState !== state.runState) {
        document.dispatchEvent(new CustomEvent('run-state-changed', { detail: { state: newState, name: runName, error: runError } }));
      }
      return { machines, runState: newState, runName, runError, tokens };
    }
    case 'message': {
      if (!event.machine) break;
      const m = ensureMachine(event.machine);
      m.lines = m.lines.concat(event.text != null ? ['[msg] ' + event.text] : ['[msg]']);
      break;
    }
    default:
      break;
  }

  return { machines, runState: state.runState, runName: state.runName, runError: state.runError, tokens };
}

/**
 * Return a sorted array of machine summary objects:
 *   { name, running, lines, tokensIn, tokensOut }
 * @param {{ machines: Object }} state
 * @returns {Array<{ name: string, running: boolean, lines: string[], tokensIn: number, tokensOut: number }>}
 */
function summariseMachines(state) {
  return Object.keys(state.machines).sort().map(name => ({
    name,
    running:    state.machines[name].running,
    lines:      state.machines[name].lines,
    tokensIn:   state.machines[name].tokensIn  || 0,
    tokensOut:  state.machines[name].tokensOut || 0
  }));
}

/**
 * Return a token totals summary: { byMachine, byProvider, total }.
 *   byMachine  — { [name]: { in, out } }
 *   byProvider — { [provider]: { in, out } }
 *   total      — { in, out }
 * @param {{ tokens: Object }} state
 * @returns {{ byMachine: Object, byProvider: Object, total: { in: number, out: number } }}
 */
function summariseTokens(state) {
  return {
    byMachine:  Object.assign({}, state.tokens.byMachine),
    byProvider: Object.assign({}, state.tokens.byProvider),
    total:      Object.assign({}, state.tokens.total)
  };
}

/**
 * How the run ended, for the banner: null while it runs or before it starts.
 * @param {{ runState: string|null, runName: string|null, runError: string|null }} state
 * @returns {{ text: string, detail: string, className: string }|null}
 */
function describeRunEnd(state) {
  const name = state.runName ? `"${state.runName}"` : 'The run';
  switch (state.runState) {
    case 'finished':
      return { text: `✓ ${name} finished. The factory is done.`,
               detail: 'The planner declared the plan complete. The work is committed in the target.',
               className: 'logs-banner done' };
    case 'failed':
      return { text: `✕ ${name} failed.`,
               detail: state.runError || 'See the machines below for what went wrong.',
               className: 'logs-banner failed' };
    case 'stopped':
      return { text: `■ ${name} was stopped.`,
               detail: 'Run it again with the same name to carry on from the tasks already done.',
               className: 'logs-banner stopped' };
    default:
      return null;
  }
}

/* ── Export seam (Node.js / tests) ─────────────────────────────────────────── */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { makeLogsState, processLogEvent, summariseMachines, summariseTokens, describeRunEnd };
}

/* istanbul ignore next */
if (typeof document !== 'undefined') (function () {
  /* ── DOM refs ──────────────────────────────────────────────────────────── */
  const logsSection   = document.getElementById('logs-section');
  const logsBody      = document.getElementById('logs-body');
  const logsToggle    = document.getElementById('logs-toggle');
  const logsRunState  = document.getElementById('logs-run-state');
  const logsClear     = document.getElementById('logs-clear');
  const logsTokensBar = document.getElementById('logs-tokens-bar');
  const logsBanner    = document.getElementById('logs-banner');
  const logsResizer   = document.getElementById('logs-resizer');
  const logsExpand    = document.getElementById('logs-expand');

  if (!logsSection || !logsBody) return; // DOM not ready or not present

  const baseTitle = document.title;

  /* ── State ─────────────────────────────────────────────────────────────── */
  let logsState    = makeLogsState();
  let activeSource = null; // current EventSource
  let logsOpen     = true;

  /* ── Helpers ─────────────────────────────────────────────────────────────── */

  // The line is the one Save writes: there is no line box any more.
  function getActiveRunParams() {
    const target  = (document.getElementById('hdr-target')  || {}).value || '';
    const line    = (typeof StudioIO !== 'undefined' && StudioIO.DEFAULT_LINE_NAME) || 'main';
    const runName = (document.getElementById('hdr-run-name') || {}).value || '';
    return { target: target.trim(), line, name: runName.trim() };
  }

  /* ── Render ────────────────────────────────────────────────────────────── */

  function renderLogs() {
    // Run state badge
    if (logsRunState) {
      const rs = logsState.runState;
      logsRunState.textContent =
        rs === 'started'  ? '● running'  :
        rs === 'finished' ? '✓ finished' :
        rs === 'stopped'  ? '■ stopped'  :
        rs === 'failed'   ? '✕ failed'   : (rs || '');
      logsRunState.className   = 'logs-run-state ' + (
        rs === 'started'  ? 'running'  :
        rs === 'finished' ? 'done'     :
        rs === 'stopped'  ? 'stopped'  :
        rs === 'failed'   ? 'failed'   : ''
      );
    }

    // The banner and the tab title say how the run ended
    const end = describeRunEnd(logsState);
    if (logsBanner) {
      if (end) {
        logsBanner.className = end.className;
        logsBanner.textContent = end.text;
        const small = document.createElement('small');
        small.textContent = end.detail;
        logsBanner.appendChild(small);
        logsBanner.style.display = '';
      } else {
        logsBanner.style.display = 'none';
      }
    }
    document.title = end ? `${end.text.slice(0, 1)} ${logsState.runName || 'run'} ${logsState.runState} · ${baseTitle}`
                   : logsState.runState === 'started' ? `● ${logsState.runName || 'run'} running · ${baseTitle}`
                   : baseTitle;

    // Machine panels
    const summary = summariseMachines(logsState);
    if (summary.length === 0) {
      logsBody.innerHTML = '<span class="logs-empty">No log events yet. Start a run to see output.</span>';
      return;
    }

    // Build machine panels; re-use existing DOM nodes to avoid scroll jumps
    for (const el of logsBody.querySelectorAll('.logs-empty')) el.remove();
    const existing = {};
    for (const el of logsBody.querySelectorAll('[data-machine]')) {
      existing[el.getAttribute('data-machine')] = el;
    }

    for (const { name, running, lines, tokensIn, tokensOut } of summary) {
      let panel = existing[name];
      let pre;
      if (!panel) {
        panel = document.createElement('div');
        panel.className = 'logs-machine';
        panel.setAttribute('data-machine', name);

        const header = document.createElement('div');
        header.className = 'logs-machine-header';

        const badge = document.createElement('span');
        badge.className = 'logs-machine-badge';
        badge.setAttribute('data-badge', name);

        const title = document.createElement('span');
        title.className = 'logs-machine-name';
        title.textContent = name;

        const tokenSpan = document.createElement('span');
        tokenSpan.className = 'logs-machine-tokens';
        tokenSpan.setAttribute('data-tokens', name);

        header.appendChild(badge);
        header.appendChild(title);
        header.appendChild(tokenSpan);
        panel.appendChild(header);

        pre = document.createElement('pre');
        pre.className = 'logs-machine-output';
        pre.setAttribute('data-output', name);
        panel.appendChild(pre);

        logsBody.appendChild(panel);
      } else {
        pre = panel.querySelector('[data-output]');
      }

      // Update running indicator
      const badge = panel.querySelector('[data-badge]');
      if (badge) {
        badge.className = 'logs-machine-badge ' + (running ? 'running' : '');
        badge.title     = running ? 'running' : 'idle';
      }

      // Update per-machine token display
      const tokenSpan = panel.querySelector('[data-tokens]');
      if (tokenSpan && (tokensIn || tokensOut)) {
        tokenSpan.textContent = `↑${tokensIn.toLocaleString()} ↓${tokensOut.toLocaleString()} tok`;
      }

      // Update text — scroll to bottom only if already at bottom
      if (pre) {
        const atBottom = pre.scrollHeight - pre.clientHeight <= pre.scrollTop + 2;
        pre.textContent = lines.join('');
        if (atBottom) pre.scrollTop = pre.scrollHeight;
      }
    }

    // Remove panels for machines no longer in state
    for (const [name, el] of Object.entries(existing)) {
      if (!logsState.machines[name]) el.remove();
    }

    // Render token totals bar
    if (logsTokensBar) {
      const tok = summariseTokens(logsState);
      const parts = [];

      // per-provider
      for (const [prov, t] of Object.entries(tok.byProvider)) {
        parts.push(`${prov}: ↑${t.in.toLocaleString()} ↓${t.out.toLocaleString()}`);
      }

      // overall
      if (tok.total.in || tok.total.out) {
        parts.push(`total: ↑${tok.total.in.toLocaleString()} ↓${tok.total.out.toLocaleString()}`);
      }

      logsTokensBar.textContent = parts.length ? 'Tokens — ' + parts.join(' · ') : '';
      logsTokensBar.style.display = parts.length ? '' : 'none';
    }
  }

  /* ── SSE subscription ─────────────────────────────────────────────────── */

  function subscribeToRun(params) {
    if (activeSource) {
      activeSource.close();
      activeSource = null;
    }

    if (!params.target || !params.line || !params.name) return;

    // Reset state for the new run
    logsState = makeLogsState();
    renderLogs();

    const url = `/api/runs/events?target=${encodeURIComponent(params.target)}&line=${encodeURIComponent(params.line)}&name=${encodeURIComponent(params.name)}`;
    const source = new EventSource(url);
    activeSource = source;

    source.onmessage = (e) => {
      let event;
      try { event = JSON.parse(e.data); } catch { return; }
      logsState = processLogEvent(logsState, event);
      renderLogs();
    };

    source.onerror = () => {
      // Connection closed (run finished) or error — stop retrying
      source.close();
      if (activeSource === source) activeSource = null;
    };
  }

  // Attaching late: when the factory says a run is going and nothing is
  // being followed, follow it, under the target on the page. This covers a
  // reload mid-run, and a run started from the terminal.
  async function attachToRunningRun() {
    if (activeSource) return;
    const params = getActiveRunParams();
    if (!params.target) return;
    try {
      const status = await (await fetch('/api/factory/status')).json();
      if (status && status.run) {
        const runName = document.getElementById('hdr-run-name');
        if (runName && !runName.value) runName.value = status.run;
        subscribeToRun({ ...params, name: status.run });
        if (!logsOpen) toggleLogs();
      }
    } catch (_err) { /* the factory is not answering; try again later */ }
  }
  setTimeout(attachToRunningRun, 500);
  setInterval(attachToRunningRun, 5000);

  /* ── Hook into Run button ─────────────────────────────────────────────── */

  const hdrRun = document.getElementById('hdr-run');
  if (hdrRun) {
    // Listen for clicks *after* the existing handler (bubbling) so the run
    // has been started.  We use capture=false and a small delay so the run
    // request is in flight before we subscribe.
    hdrRun.addEventListener('click', () => {
      setTimeout(() => {
        const params = getActiveRunParams();
        subscribeToRun(params);
        // Open the logs panel automatically when a run starts
        if (!logsOpen) toggleLogs();
      }, 200);
    }, false);
  }

  /* ── Height: drag the top edge, or expand ────────────────────────────── */

  const DEFAULT_HEIGHT = 300;
  const MIN_HEIGHT     = 80;
  const HEIGHT_KEY     = 'studio.logsHeight';
  let expandedFrom = null; // the height to go back to after ⤢

  function maxHeight() { return Math.max(MIN_HEIGHT, window.innerHeight - 120); }

  function setHeight(px, remember) {
    const h = Math.min(maxHeight(), Math.max(MIN_HEIGHT, Math.round(px)));
    logsSection.style.height = h + 'px';
    if (remember) { try { localStorage.setItem(HEIGHT_KEY, String(h)); } catch (_err) { /* no storage */ } }
    return h;
  }

  function savedHeight() {
    try { return Number(localStorage.getItem(HEIGHT_KEY)) || DEFAULT_HEIGHT; } catch (_err) { return DEFAULT_HEIGHT; }
  }

  setHeight(savedHeight(), false);

  if (logsResizer) {
    logsResizer.addEventListener('mousedown', (e) => {
      e.preventDefault();
      if (!logsOpen) toggleLogs();
      const startY = e.clientY;
      const startH = logsSection.getBoundingClientRect().height;
      logsSection.classList.add('resizing');
      const onMove = (ev) => { setHeight(startH + (startY - ev.clientY), false); };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        logsSection.classList.remove('resizing');
        expandedFrom = null;
        setHeight(logsSection.getBoundingClientRect().height, true);
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
    logsResizer.addEventListener('dblclick', () => { expandedFrom = null; setHeight(DEFAULT_HEIGHT, true); });
  }

  if (logsExpand) {
    logsExpand.addEventListener('click', () => {
      if (!logsOpen) toggleLogs();
      if (expandedFrom === null) {
        expandedFrom = logsSection.getBoundingClientRect().height;
        setHeight(maxHeight(), false);
        logsExpand.textContent = '⤡';
      } else {
        setHeight(expandedFrom, false);
        expandedFrom = null;
        logsExpand.textContent = '⤢';
      }
    });
  }

  /* ── Toggle ───────────────────────────────────────────────────────────── */

  function toggleLogs() {
    logsOpen = !logsOpen;
    logsSection.classList.toggle('collapsed', !logsOpen);
    if (logsToggle) logsToggle.textContent = logsOpen ? '▼' : '▶';
  }

  if (logsToggle) {
    logsToggle.addEventListener('click', toggleLogs);
  }

  /* ── Clear ────────────────────────────────────────────────────────────── */

  if (logsClear) {
    logsClear.addEventListener('click', () => {
      if (activeSource) { activeSource.close(); activeSource = null; }
      logsState = makeLogsState();
      renderLogs();
    });
  }

  /* ── Initial render ────────────────────────────────────────────────────── */
  renderLogs();

}()); // end browser-only IIFE
