'use strict';
// studio-io.js — Save / Open logic for Factory Studio
// Converts between the canvas model format and the server's line format.
// No DOM dependencies in the pure conversion functions; only saveLine/openLine
// touch the network.

/* ── Pure conversion helpers ─────────────────────────────────────────────── */

/**
 * Infer the canvas node type from a machine name.
 * @param {string} name
 * @param {string[]} validatorSubtypes  e.g. VALIDATOR_SUBTYPES
 * @returns {string}  One of: start | finish | planner | doer | validator
 */
function inferNodeType(name, validatorSubtypes) {
  if (name === 'start')  return 'start';
  if (name === 'finish') return 'finish';
  if (name === 'planner') return 'planner';
  if (name === 'doer')    return 'doer';
  if (name === 'validator' || (validatorSubtypes && validatorSubtypes.includes(name))) {
    return 'validator';
  }
  return 'doer'; // generic default
}

/**
 * Topological sort of node names.
 * Returns a list of names ordered from roots to leaves.
 * Any cycle nodes are appended at the end.
 *
 * @param {string[]} names
 * @param {Array<{from:string, to:string}>} connections
 * @returns {string[]}
 */
function topoSort(names, connections) {
  const inDegree = {};
  for (const n of names) inDegree[n] = 0;
  for (const conn of connections) {
    if (inDegree[conn.to] !== undefined) inDegree[conn.to]++;
  }
  const queue = names.filter(n => inDegree[n] === 0).slice();
  const result = [];
  const visited = new Set();
  while (queue.length > 0) {
    const n = queue.shift();
    if (visited.has(n)) continue;
    visited.add(n);
    result.push(n);
    for (const conn of connections) {
      if (conn.from === n && !visited.has(conn.to)) {
        inDegree[conn.to]--;
        if (inDegree[conn.to] <= 0) queue.push(conn.to);
      }
    }
  }
  // Append cycle nodes that weren't reached
  for (const n of names) {
    if (!visited.has(n)) result.push(n);
  }
  return result;
}

/**
 * Assign x/y positions to node names based on the connection graph.
 * Uses BFS from root nodes (nodes with no incoming edges) to assign depth
 * columns, spreading nodes vertically within each column.
 *
 * @param {string[]} names
 * @param {Array<{from:string, to:string}>} connections
 * @returns {Object<string, {x:number, y:number}>}
 */
function layoutPositions(names, connections) {
  // Build adjacency list
  const adj = {};
  for (const n of names) adj[n] = [];
  for (const conn of connections) {
    if (adj[conn.from]) adj[conn.from].push(conn.to);
  }

  // Find roots (no incoming edges)
  const hasIncoming = new Set(connections.map(c => c.to));
  const roots = names.filter(n => !hasIncoming.has(n));
  if (roots.length === 0 && names.length > 0) roots.push(names[0]);

  // BFS to assign depth
  const depth = {};
  const bfsQueue = roots.map(r => ({ name: r, d: 0 }));
  const seen = new Set();
  while (bfsQueue.length > 0) {
    const { name, d } = bfsQueue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    depth[name] = d;
    for (const next of (adj[name] || [])) {
      if (!seen.has(next)) bfsQueue.push({ name: next, d: d + 1 });
    }
  }
  // Assign depth 0 to any unreached nodes
  for (const n of names) {
    if (!(n in depth)) depth[n] = 0;
  }

  // Group by depth
  const byDepth = {};
  for (const n of names) {
    const d = depth[n];
    if (!byDepth[d]) byDepth[d] = [];
    byDepth[d].push(n);
  }

  const COL_W  = 220;
  const ROW_H  = 100;
  const START_X = 60;
  const START_Y = 80;

  const positions = {};
  for (const [d, bucket] of Object.entries(byDepth)) {
    const x = START_X + parseInt(d, 10) * COL_W;
    for (let i = 0; i < bucket.length; i++) {
      positions[bucket[i]] = { x, y: START_Y + i * ROW_H };
    }
  }
  return positions;
}

/**
 * Convert a canvas model snapshot (from model.toJSON()) to the server
 * line format { connections, machines, seed }.
 *
 * Node labels are used as machine names in the DOT graph.
 * start/finish nodes are included in DOT but have no machine folder.
 * The seed from the planner node (if any) is returned as the `seed` field.
 *
 * @param {object} snapshot  Result of CanvasModel.toJSON()
 * @returns {{ connections: Array, machines: Object, seed: string }}
 */
function canvasToLine(snapshot) {
  const { nodes, connections } = snapshot;

  // Build id → name map using node.label as the machine name
  const nameOf = {};
  for (const node of nodes) {
    nameOf[node.id] = node.label || node.type;
  }

  // Find the planner node (required)
  const plannerNode = nodes.find(n => n.type === 'planner');
  if (!plannerNode) {
    throw new Error('Cannot save: the canvas has no planner node');
  }
  const plannerName = nameOf[plannerNode.id];

  // Build connections list — skip connections touching start/finish nodes
  // (they are added automatically below)
  const nodeById = {};
  for (const node of nodes) nodeById[node.id] = node;

  const lineConnections = connections
    .filter(conn => {
      const fromNode = nodeById[conn.from];
      const toNode   = nodeById[conn.to];
      if (!fromNode || !toNode) return false;
      return fromNode.type !== 'start' && fromNode.type !== 'finish' &&
             toNode.type   !== 'start' && toNode.type   !== 'finish';
    })
    .map(conn => ({
      from:  nameOf[conn.from] || conn.from,
      to:    nameOf[conn.to]   || conn.to,
      label: conn.label || ''
    }));

  // Auto-add start → planner and planner → finish[complete]
  lineConnections.unshift({ from: 'start', to: plannerName, label: '' });
  lineConnections.push({ from: plannerName, to: 'finish', label: 'complete' });

  // Build machines object (non-start, non-finish nodes)
  const machines = {};
  let seed = '';
  for (const node of nodes) {
    if (node.type === 'start' || node.type === 'finish') continue;
    const name     = nameOf[node.id];
    const provider = node.provider || 'anthropic';
    const model    = node.model    || '';
    machines[name] = {
      instructions: node.instructions || '',
      model: `${provider}/${model}`
    };
    if (node.type === 'planner' && node.seed) {
      seed = node.seed;
    }
  }

  return { connections: lineConnections, machines, seed };
}

/**
 * Convert server line data back to a canvas snapshot for CanvasModel.fromJSON().
 *
 * @param {{ connections: Array, machines: Object, seed?: string }} lineData
 * @param {string[]} validatorSubtypes  e.g. VALIDATOR_SUBTYPES
 * @returns {{ nodes: Array, connections: Array }}
 */
function lineToCanvas(lineData, validatorSubtypes) {
  const { connections: lineConnections, machines, seed } = lineData;

  // Drop start/finish connections — they are implicit and not shown on the canvas
  const filteredConnections = lineConnections.filter(conn =>
    conn.from !== 'start' && conn.to !== 'start' &&
    conn.from !== 'finish' && conn.to !== 'finish'
  );

  // Collect all node names from filtered connections + machine list (excluding start/finish)
  const nameSet = new Set();
  for (const conn of filteredConnections) {
    nameSet.add(conn.from);
    nameSet.add(conn.to);
  }
  for (const name of Object.keys(machines || {})) {
    if (name !== 'start' && name !== 'finish') nameSet.add(name);
  }

  const names = Array.from(nameSet);
  const positions = layoutPositions(names, filteredConnections);

  const idOf = {};
  const nodes = [];
  let nodeCounter = 1;

  // Sort names for determinism (topological order if possible)
  const ordered = topoSort(names, filteredConnections);

  for (const name of ordered) {
    const pos  = positions[name] || { x: 60, y: 60 };
    const type = inferNodeType(name, validatorSubtypes);
    const machine = (machines || {})[name] || {};

    // Parse "provider/model"
    const slash = (machine.model || '').indexOf('/');
    const provider = slash > -1 ? machine.model.slice(0, slash) : 'anthropic';
    const model    = slash > -1 ? machine.model.slice(slash + 1) : (machine.model || '');

    const id = `n${nodeCounter++}`;
    idOf[name] = id;

    const node = {
      id,
      type,
      x: pos.x,
      y: pos.y,
      label: name,
      instructions: machine.instructions || ''
    };

    if (type === 'validator') {
      // If the name is a known subtype, use it; otherwise default
      node.subtype = (validatorSubtypes && validatorSubtypes.includes(name))
        ? name
        : 'single-responsibility';
    }

    if (type === 'planner' || type === 'doer' || type === 'validator') {
      node.provider = provider || 'anthropic';
      node.model    = model || '';
      node.auth     = 'pi-login';
    }

    if (type === 'planner') {
      node.seed = seed || '';
    }

    nodes.push(node);
  }

  // Build connection objects (filtered — no start/finish)
  let connCounter = 1;
  const conns = filteredConnections
    .map(conn => ({
      id:    `c${connCounter++}`,
      from:  idOf[conn.from],
      to:    idOf[conn.to],
      label: conn.label || ''
    }))
    .filter(c => c.from && c.to);

  return { nodes, connections: conns };
}

/* ── Network calls ───────────────────────────────────────────────────────── */

/**
 * The default name for a line saved from the canvas.
 * @type {string}
 */
const DEFAULT_LINE_NAME = 'main';

/**
 * List the assembly line names available in a target folder.
 * @param {string} target  Absolute path to the target folder.
 * @returns {Promise<string[]>}
 */
async function listLineNames(target) {
  const url  = `/api/lines?target=${encodeURIComponent(target)}`;
  const resp = await fetch(url);
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error(err.error || `List failed (${resp.status})`);
  }
  const data = await resp.json();
  return data.lines || [];
}

/**
 * Save the canvas to the server.
 * Writes the assembly-line.dot, machine folders, and optionally seed.md.
 *
 * @param {string} target   Absolute path to the target folder.
 * @param {string} lineName Assembly line name.
 * @param {object} snapshot Result of CanvasModel.toJSON().
 * @returns {Promise<void>}
 */
async function saveLine(target, lineName, snapshot) {
  const body = canvasToLine(snapshot);
  const url  = `/api/lines/${encodeURIComponent(lineName)}?target=${encodeURIComponent(target)}`;
  const resp = await fetch(url, {
    method:  'PUT',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(body)
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error(err.error || `Save failed (${resp.status})`);
  }
}

/**
 * Open an assembly line from the server and return a canvas snapshot
 * suitable for CanvasModel.fromJSON().
 *
 * @param {string}   target            Absolute path to the target folder.
 * @param {string}   lineName          Assembly line name.
 * @param {string[]} validatorSubtypes e.g. VALIDATOR_SUBTYPES.
 * @returns {Promise<{ nodes: Array, connections: Array }>}
 */
async function openLine(target, lineName, validatorSubtypes) {
  const url  = `/api/lines/${encodeURIComponent(lineName)}?target=${encodeURIComponent(target)}`;
  const resp = await fetch(url);
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error(err.error || `Open failed (${resp.status})`);
  }
  const lineData = await resp.json();
  return lineToCanvas(lineData, validatorSubtypes);
}

/* ── Export ──────────────────────────────────────────────────────────────── */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    DEFAULT_LINE_NAME,
    inferNodeType,
    topoSort,
    layoutPositions,
    canvasToLine,
    lineToCanvas,
    saveLine,
    openLine,
    listLineNames
  };
} else {
  window.StudioIO = {
    DEFAULT_LINE_NAME,
    inferNodeType,
    topoSort,
    layoutPositions,
    canvasToLine,
    lineToCanvas,
    saveLine,
    openLine,
    listLineNames
  };
}
