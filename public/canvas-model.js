'use strict';
// canvas-model.js — pure data model for the Factory Studio canvas
// No DOM dependencies; can be required in Node.js for testing.

const PROVIDERS = {
  anthropic: {
    label: 'Anthropic',
    models: ['claude-opus-4-7', 'claude-sonnet-4-6', 'claude-haiku-4-5']
  },
  openai: {
    label: 'OpenAI',
    models: ['gpt-5', 'gpt-5-mini', 'o3', 'gpt-4.1']
  }
};

const DEFAULT_PROVIDER = 'anthropic';
const DEFAULT_MODEL    = PROVIDERS.anthropic.models[0];
const DEFAULT_AUTH     = 'pi-login';

// Preset instructions written to the planner's AGENTS.md on Save.
// Not shown in the UI; the user sets only the seed.
const PLANNER_INSTRUCTIONS = 'You are the planner for this assembly line. ' +
  'Read the seed to understand the goal, then break it into tasks for the doer. ' +
  'When all tasks are complete, declare the plan complete.';

const VALIDATOR_PRESETS = {
  'single-responsibility': 'Check that this change does exactly one thing and that nothing has been mixed in that belongs elsewhere.',
  'usability': 'Check that the user interface is clear, consistent and easy to use. Flag any confusing labels, missing feedback or accessibility issues.',
  'internationalisation': 'Check that no user-visible text is hard-coded in English. Strings must come from a translation layer; dates and numbers must use locale-aware formatting.',
  'security': 'Check for security vulnerabilities: injection, broken access control, exposed secrets, unvalidated input and insecure dependencies.',
  'testability': 'Check that each part of the code can be checked on its own, without the rest of the program running, and that there is a way to run such checks and they are there.',
  'decider': 'Several validators have looked at the doer\'s work on one task, each through one lens, and you are given their results. ' +
    'You decide: weigh their findings against each other, discount a finding the others contradict, and keep the ones that hold up. ' +
    'You change neither the plan nor the work: write no files and don\'t commit. You need not look at the work yourself; the reports are your input. ' +
    'Your result says whether you are satisfied, and your findings: the ones you kept, one per problem, empty if the work holds up.'
};

// The templates the palette offers, in order.
const TEMPLATES = {
  'standard-loop': 'Standard loop',
  'fan-out':       'Fan out'
};

// The seed every template starts with.
const TIC_TAC_TOE_SEED =
  'Build a game of tic-tac-toe. ' +
  'Two players share one keyboard. ' +
  'The game runs in the terminal. ' +
  'Start it with `npm start`.';

const NODE_TYPES = ['start', 'planner', 'doer', 'validator', 'finish'];
const VALIDATOR_SUBTYPES = Object.keys(VALIDATOR_PRESETS);

// Visual dimensions (used by UI for port position arithmetic; kept here so
// tests that check port math can share the same constants).
const NODE_W = { start: 100, finish: 100, planner: 170, doer: 150, validator: 170 };
const NODE_H = 44;

class CanvasModel {
  constructor() {
    /** @type {Map<string, object>} */
    this.nodes = new Map();
    /** @type {Map<string, object>} */
    this.connections = new Map();
    this._nextId = 1;
  }

  _genId(prefix) {
    return `${prefix}${this._nextId++}`;
  }

  /**
   * Add a node to the canvas.
   * @param {string} type  One of NODE_TYPES.
   * @param {number} x
   * @param {number} y
   * @param {object} [opts]  Optional overrides (seed, instructions, subtype, label).
   * @returns {string} The new node id.
   */
  addNode(type, x = 100, y = 100, opts = {}) {
    if (!NODE_TYPES.includes(type)) throw new Error(`Unknown node type: ${type}`);
    if (type === 'planner') {
      for (const n of this.nodes.values()) {
        if (n.type === 'planner') throw new Error('A planner node already exists on the canvas');
      }
    }
    const id = this._genId('n');
    const node = { id, type, x, y };

    if (type === 'validator') {
      node.subtype = opts.subtype || 'single-responsibility';
      node.label = opts.label || node.subtype;
      node.instructions = opts.instructions || VALIDATOR_PRESETS[node.subtype] || '';
    } else {
      node.label = opts.label || type;
      node.instructions = opts.instructions || '';
    }

    if (type === 'planner') {
      node.seed = opts.seed || '';
      // instructions for planner are always the preset; the UI hides this field
      node.instructions = opts.instructions || PLANNER_INSTRUCTIONS;
    }

    // Machine nodes get provider / model / auth settings
    if (type === 'planner' || type === 'doer' || type === 'validator') {
      node.provider = opts.provider || DEFAULT_PROVIDER;
      node.model    = opts.model    || (PROVIDERS[node.provider] ? PROVIDERS[node.provider].models[0] : DEFAULT_MODEL);
      node.auth     = opts.auth     || DEFAULT_AUTH;
    }

    this.nodes.set(id, node);
    return id;
  }

  /**
   * Remove a node and all connections that touch it.
   */
  removeNode(id) {
    if (!this.nodes.has(id)) throw new Error(`Node not found: ${id}`);
    for (const [cid, conn] of this.connections) {
      if (conn.from === id || conn.to === id) this.connections.delete(cid);
    }
    this.nodes.delete(id);
  }

  /**
   * Add a directed connection between two nodes.
   * @returns {string} The new connection id.
   */
  addConnection(fromId, toId, label = '') {
    if (!this.nodes.has(fromId)) throw new Error(`Node not found: ${fromId}`);
    if (!this.nodes.has(toId)) throw new Error(`Node not found: ${toId}`);
    if (fromId === toId) throw new Error('Cannot connect a node to itself');
    const from = this.nodes.get(fromId);
    const to   = this.nodes.get(toId);
    if (from.type === 'finish') throw new Error('finish node has no output port');
    if (to.type   === 'start')  throw new Error('start node has no input port');
    const id = this._genId('c');
    this.connections.set(id, { id, from: fromId, to: toId, label });
    return id;
  }

  /** Remove a connection by id. */
  removeConnection(id) {
    if (!this.connections.has(id)) throw new Error(`Connection not found: ${id}`);
    this.connections.delete(id);
  }

  /**
   * Rename a node: validates the new name as a plain identifier, then updates
   * the node's label. Connections are stored by node id so they reference the
   * renamed node automatically; canvasToLine reads node.label as the machine
   * name, so the rename propagates to what Save writes.
   *
   * Plain identifier: starts with a letter or digit, then only letters,
   * digits, underscores or hyphens (same rule as server validateIdentifier).
   *
   * @param {string} id       Node id.
   * @param {string} newName  New label / machine name.
   */
  renameNode(id, newName) {
    if (!this.nodes.has(id)) throw new Error(`Node not found: ${id}`);
    if (!newName || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(newName)) {
      throw new Error(
        `name must be a plain identifier (letters, digits, _ or -, starting with letter or digit), got: ${newName}`
      );
    }
    this.nodes.get(id).label = newName;
  }

  /** Update the label of a connection. */
  updateConnectionLabel(id, label) {
    if (!this.connections.has(id)) throw new Error(`Connection not found: ${id}`);
    this.connections.get(id).label = label;
  }

  /**
   * Update properties of a node.
   * When subtype changes on a validator and no instructions are supplied,
   * the preset instructions are applied automatically.
   */
  updateNode(id, updates) {
    if (!this.nodes.has(id)) throw new Error(`Node not found: ${id}`);
    const node = this.nodes.get(id);
    // Strip apiKey — it must never be stored in the node model.
    const { apiKey: _dropped, ...safeUpdates } = updates;
    Object.assign(node, safeUpdates);
    if (node.type === 'validator' && updates.subtype && !updates.instructions) {
      node.instructions = VALIDATOR_PRESETS[updates.subtype] || '';
    }
  }

  /**
   * Return ids of nodes whose centre falls within the given rectangle.
   * The rectangle is normalised so negative width/height (dragging up/left) works.
   * @param {number} rx  Rectangle origin x
   * @param {number} ry  Rectangle origin y
   * @param {number} rw  Rectangle width  (may be negative)
   * @param {number} rh  Rectangle height (may be negative)
   * @returns {string[]}
   */
  nodesInRect(rx, ry, rw, rh) {
    const x0 = rw >= 0 ? rx : rx + rw;
    const y0 = rh >= 0 ? ry : ry + rh;
    const x1 = x0 + Math.abs(rw);
    const y1 = y0 + Math.abs(rh);
    const result = [];
    for (const node of this.nodes.values()) {
      const w  = NODE_W[node.type] || 150;
      const cx = node.x + w / 2;
      const cy = node.y + NODE_H / 2;
      if (cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1) {
        result.push(node.id);
      }
    }
    return result;
  }

  /**
   * Move all nodes in the given id array by (dx, dy).
   * @param {string[]} nodeIds
   * @param {number}   dx
   * @param {number}   dy
   */
  moveNodesByDelta(nodeIds, dx, dy) {
    for (const id of nodeIds) {
      if (!this.nodes.has(id)) throw new Error(`Node not found: ${id}`);
    }
    for (const id of nodeIds) {
      const node = this.nodes.get(id);
      node.x += dx;
      node.y += dy;
    }
  }

  /**
   * Remove all nodes in the given id array and all connections that touch any of them.
   * @param {string[]} nodeIds
   */
  removeNodes(nodeIds) {
    for (const id of nodeIds) {
      if (!this.nodes.has(id)) throw new Error(`Node not found: ${id}`);
    }
    const idSet = new Set(nodeIds);
    for (const [cid, conn] of this.connections) {
      if (idSet.has(conn.from) || idSet.has(conn.to)) this.connections.delete(cid);
    }
    for (const id of nodeIds) {
      this.nodes.delete(id);
    }
  }

  /** Move a node to (x, y). */
  moveNode(id, x, y) {
    if (!this.nodes.has(id)) throw new Error(`Node not found: ${id}`);
    const node = this.nodes.get(id);
    node.x = x;
    node.y = y;
  }

  /** Serialise the canvas to a plain JSON-safe object. */
  toJSON() {
    // Strip apiKey from each node — secrets must not be serialised.
    const nodes = Array.from(this.nodes.values()).map(n => {
      const { apiKey: _dropped, ...safe } = n;
      return safe;
    });
    return {
      nodes,
      connections: Array.from(this.connections.values())
    };
  }

  /** Restore the canvas from a serialised object (as returned by toJSON). */
  fromJSON(data) {
    this.nodes.clear();
    this.connections.clear();
    this._nextId = 1;
    for (const node of (data.nodes || [])) {
      this.nodes.set(node.id, { ...node });
      this._trackId(node.id);
    }
    for (const conn of (data.connections || [])) {
      this.connections.set(conn.id, { ...conn });
      this._trackId(conn.id);
    }
  }

  _trackId(id) {
    const num = parseInt(id.replace(/^\D+/, ''), 10);
    if (!isNaN(num) && num >= this._nextId) this._nextId = num + 1;
  }

  /**
   * Load a named template onto the canvas, replacing any existing content.
   * The names are the keys of TEMPLATES.
   * @param {string} name  Template name.
   * @param {object} [opts]  Layout options: { startX, startY, spacingX, spacingY }
   * @returns {object}  Map of role→nodeId for the created nodes.
   */
  loadTemplate(name, opts = {}) {
    if (!TEMPLATES[name]) throw new Error(`Unknown template: ${name}`);
    this.nodes.clear();
    this.connections.clear();
    this._nextId = 1;

    const sx  = opts.startX   !== undefined ? opts.startX   : 60;
    const sy  = opts.startY   !== undefined ? opts.startY   : 180;
    const spx = opts.spacingX !== undefined ? opts.spacingX : 200;
    const spy = opts.spacingY !== undefined ? opts.spacingY : 110;

    // start and finish are not shown on the canvas; they are added automatically on Save.
    if (name === 'standard-loop') {
      //  planner(sx,sy) → doer(sx+spx,sy) → validator(sx+2*spx,sy)
      //       ↑  "satisfied"                    │
      //       └────────────────────────────────-┘ "not satisfied" → doer
      const plannerId   = this.addNode('planner',   sx,            sy, { seed: TIC_TAC_TOE_SEED });
      const doerId      = this.addNode('doer',      sx + spx,      sy);
      const validatorId = this.addNode('validator', sx + 2 * spx,  sy);

      this.addConnection(plannerId,   doerId,      'not complete');
      this.addConnection(doerId,      validatorId, '');
      this.addConnection(validatorId, doerId,      'not satisfied');
      this.addConnection(validatorId, plannerId,   'satisfied');

      return { planner: plannerId, doer: doerId, validator: validatorId };
    }

    // fan-out: the doer fans out to three validators, one lens each, which
    // meet at a decider; the decider sends the doer back or the planner on.
    //
    //                          ┌→ single-responsibility ─┐
    //  planner → doer ─────────┼→ testability ───────────┼→ decider
    //     ↑       ↑            └→ security ──────────────┘    │ │
    //     │       └──────────────── "not satisfied" ──────────┘ │
    //     └────────────────────────── "satisfied" ──────────────┘
    const plannerId = this.addNode('planner', sx,           sy + spy, { seed: TIC_TAC_TOE_SEED });
    const doerId    = this.addNode('doer',    sx + spx,     sy + spy);
    const lenses    = ['single-responsibility', 'testability', 'security'];
    const validatorIds = lenses.map((subtype, i) =>
      this.addNode('validator', sx + 2 * spx, sy + i * spy, { subtype }));
    const deciderId = this.addNode('validator', sx + 3 * spx, sy + spy, { subtype: 'decider' });

    this.addConnection(plannerId, doerId, 'not complete');
    for (const id of validatorIds) {
      this.addConnection(doerId, id, '');
      this.addConnection(id, deciderId, '');
    }
    this.addConnection(deciderId, doerId,    'not satisfied');
    this.addConnection(deciderId, plannerId, 'satisfied');

    return {
      planner: plannerId, doer: doerId, decider: deciderId,
      validators: Object.fromEntries(lenses.map((l, i) => [l, validatorIds[i]]))
    };
  }
}

/* Export for Node.js (tests) or attach to window (browser). */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CanvasModel, TEMPLATES, VALIDATOR_PRESETS, VALIDATOR_SUBTYPES, NODE_TYPES, NODE_W, NODE_H, PROVIDERS, DEFAULT_PROVIDER, DEFAULT_MODEL, DEFAULT_AUTH, PLANNER_INSTRUCTIONS };
} else {
  window.CanvasModel           = CanvasModel;
  window.TEMPLATES             = TEMPLATES;
  window.VALIDATOR_PRESETS     = VALIDATOR_PRESETS;
  window.VALIDATOR_SUBTYPES    = VALIDATOR_SUBTYPES;
  window.NODE_TYPES            = NODE_TYPES;
  window.NODE_W                = NODE_W;
  window.NODE_H                = NODE_H;
  window.PROVIDERS             = PROVIDERS;
  window.DEFAULT_PROVIDER      = DEFAULT_PROVIDER;
  window.DEFAULT_MODEL         = DEFAULT_MODEL;
  window.DEFAULT_AUTH          = DEFAULT_AUTH;
  window.PLANNER_INSTRUCTIONS  = PLANNER_INSTRUCTIONS;
}
