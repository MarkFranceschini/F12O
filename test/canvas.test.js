const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  CanvasModel,
  VALIDATOR_PRESETS,
  VALIDATOR_SUBTYPES,
  NODE_TYPES,
  NODE_W,
  NODE_H,
  PROVIDERS,
  DEFAULT_PROVIDER,
  DEFAULT_MODEL,
  DEFAULT_AUTH,
  PLANNER_INSTRUCTIONS
} = require('../public/canvas-model.js');
const {
  modelsForProvider,
  panelFieldVisibility,
  defaultModelForProvider,
  buildNodeUpdates,
  showApiKeyField,
  apiKeyValueForAuth,
  resolveConnectionDrop,
  shouldOpenSettings,
  connectionLabelVisible,
  handleNodeDblClick,
  shouldCloseSettingsOnClick,
  panelValuesForNode
} = require('../public/canvas-ui-helpers.js');
const { COLORS } = require('../public/canvas-ui.js');
const { canvasToLine } = require('../public/studio-io.js');

/* ── helpers ──────────────────────────────────────────────────────────────── */
function fresh() { return new CanvasModel(); }

/* ── NODE_TYPES / constants ───────────────────────────────────────────────── */
test('NODE_TYPES includes start, planner, doer, validator, finish', () => {
  for (const t of ['start', 'planner', 'doer', 'validator', 'finish']) {
    assert.ok(NODE_TYPES.includes(t), `missing ${t}`);
  }
});

test('VALIDATOR_SUBTYPES includes all four presets', () => {
  for (const s of ['single-responsibility', 'usability', 'internationalisation', 'security']) {
    assert.ok(VALIDATOR_SUBTYPES.includes(s), `missing ${s}`);
    assert.ok(typeof VALIDATOR_PRESETS[s] === 'string' && VALIDATOR_PRESETS[s].length > 0);
  }
});

test('NODE_W has entries for each type', () => {
  for (const t of NODE_TYPES) {
    assert.ok(NODE_W[t] > 0, `NODE_W missing ${t}`);
  }
});

test('NODE_H is a positive number', () => {
  assert.ok(typeof NODE_H === 'number' && NODE_H > 0);
});

/* ── addNode ──────────────────────────────────────────────────────────────── */
test('addNode returns a unique id and stores the node', () => {
  const m = fresh();
  const id = m.addNode('planner', 50, 80);
  assert.ok(typeof id === 'string' && id.length > 0);
  assert.ok(m.nodes.has(id));
  const n = m.nodes.get(id);
  assert.equal(n.type, 'planner');
  assert.equal(n.x, 50);
  assert.equal(n.y, 80);
});

test('addNode assigns different ids for successive calls', () => {
  const m = fresh();
  const a = m.addNode('start');
  const b = m.addNode('finish');
  assert.notEqual(a, b);
});

test('addNode throws for an unknown type', () => {
  const m = fresh();
  assert.throws(() => m.addNode('unknown'), /Unknown node type/);
});

test('addNode sets default label equal to type for non-validator nodes', () => {
  const m = fresh();
  for (const t of ['start', 'planner', 'doer', 'finish']) {
    const id = m.addNode(t);
    assert.equal(m.nodes.get(id).label, t);
  }
});

test('addNode for validator sets default subtype and preset instructions', () => {
  const m = fresh();
  const id = m.addNode('validator');
  const n = m.nodes.get(id);
  assert.equal(n.subtype, 'single-responsibility');
  assert.equal(n.instructions, VALIDATOR_PRESETS['single-responsibility']);
});

test('addNode for validator respects explicit subtype and loads its preset', () => {
  const m = fresh();
  const id = m.addNode('validator', 0, 0, { subtype: 'security' });
  const n = m.nodes.get(id);
  assert.equal(n.subtype, 'security');
  assert.equal(n.instructions, VALIDATOR_PRESETS['security']);
});

test('addNode for planner initialises seed to empty string', () => {
  const m = fresh();
  const id = m.addNode('planner');
  assert.equal(m.nodes.get(id).seed, '');
});

test('addNode for planner accepts an initial seed', () => {
  const m = fresh();
  const id = m.addNode('planner', 0, 0, { seed: 'build a thing' });
  assert.equal(m.nodes.get(id).seed, 'build a thing');
});

/* ── removeNode ───────────────────────────────────────────────────────────── */
test('removeNode deletes the node', () => {
  const m = fresh();
  const id = m.addNode('doer');
  m.removeNode(id);
  assert.ok(!m.nodes.has(id));
});

test('removeNode throws for an unknown id', () => {
  const m = fresh();
  assert.throws(() => m.removeNode('n999'), /Node not found/);
});

test('removeNode deletes all connections that touch the node', () => {
  const m = fresh();
  const a = m.addNode('start');
  const b = m.addNode('planner');
  const c = m.addNode('finish');
  const c1 = m.addConnection(a, b);
  const c2 = m.addConnection(b, c);
  m.removeNode(b);
  assert.ok(!m.connections.has(c1));
  assert.ok(!m.connections.has(c2));
});

/* ── addConnection ────────────────────────────────────────────────────────── */
test('addConnection creates a connection and returns its id', () => {
  const m = fresh();
  const a = m.addNode('start');
  const b = m.addNode('finish');
  const id = m.addConnection(a, b);
  assert.ok(m.connections.has(id));
  const conn = m.connections.get(id);
  assert.equal(conn.from, a);
  assert.equal(conn.to, b);
  assert.equal(conn.label, '');
});

test('addConnection stores an explicit label', () => {
  const m = fresh();
  const a = m.addNode('planner');
  const b = m.addNode('doer');
  const id = m.addConnection(a, b, 'not complete');
  assert.equal(m.connections.get(id).label, 'not complete');
});

test('addConnection throws for unknown from node', () => {
  const m = fresh();
  const b = m.addNode('finish');
  assert.throws(() => m.addConnection('n999', b), /Node not found/);
});

test('addConnection throws for unknown to node', () => {
  const m = fresh();
  const a = m.addNode('start');
  assert.throws(() => m.addConnection(a, 'n999'), /Node not found/);
});

test('addConnection throws when connecting a node to itself', () => {
  const m = fresh();
  const a = m.addNode('planner');
  assert.throws(() => m.addConnection(a, a), /Cannot connect/);
});

test('addConnection throws when from is a finish node', () => {
  const m = fresh();
  const a = m.addNode('finish');
  const b = m.addNode('planner');
  assert.throws(() => m.addConnection(a, b), /finish node/);
});

test('addConnection throws when to is a start node', () => {
  const m = fresh();
  const a = m.addNode('planner');
  const b = m.addNode('start');
  assert.throws(() => m.addConnection(a, b), /start node/);
});

test('addConnection allows multiple outgoing connections from one node', () => {
  const m = fresh();
  const a = m.addNode('planner');
  const b = m.addNode('doer');
  const c = m.addNode('finish');
  const c1 = m.addConnection(a, b, 'not complete');
  const c2 = m.addConnection(a, c, 'complete');
  assert.ok(m.connections.has(c1));
  assert.ok(m.connections.has(c2));
  assert.equal(m.connections.size, 2);
});

/* ── removeConnection ─────────────────────────────────────────────────────── */
test('removeConnection deletes the connection', () => {
  const m = fresh();
  const a = m.addNode('start');
  const b = m.addNode('finish');
  const id = m.addConnection(a, b);
  m.removeConnection(id);
  assert.ok(!m.connections.has(id));
});

test('removeConnection throws for an unknown id', () => {
  const m = fresh();
  assert.throws(() => m.removeConnection('c999'), /Connection not found/);
});

/* ── updateConnectionLabel ────────────────────────────────────────────────── */
test('updateConnectionLabel changes the label', () => {
  const m = fresh();
  const a = m.addNode('planner');
  const b = m.addNode('doer');
  const id = m.addConnection(a, b);
  m.updateConnectionLabel(id, 'satisfied');
  assert.equal(m.connections.get(id).label, 'satisfied');
});

test('updateConnectionLabel throws for unknown id', () => {
  const m = fresh();
  assert.throws(() => m.updateConnectionLabel('c999', 'x'), /Connection not found/);
});

/* ── updateNode ───────────────────────────────────────────────────────────── */
test('updateNode changes arbitrary properties', () => {
  const m = fresh();
  const id = m.addNode('planner');
  m.updateNode(id, { seed: 'build tetris', label: 'my planner' });
  const n = m.nodes.get(id);
  assert.equal(n.seed, 'build tetris');
  assert.equal(n.label, 'my planner');
});

test('updateNode on validator auto-applies preset when subtype changes', () => {
  const m = fresh();
  const id = m.addNode('validator', 0, 0, { subtype: 'usability' });
  m.updateNode(id, { subtype: 'security' });
  assert.equal(m.nodes.get(id).instructions, VALIDATOR_PRESETS['security']);
});

test('updateNode on validator does not overwrite explicit instructions', () => {
  const m = fresh();
  const id = m.addNode('validator');
  m.updateNode(id, { subtype: 'security', instructions: 'custom check' });
  assert.equal(m.nodes.get(id).instructions, 'custom check');
});

test('updateNode throws for unknown id', () => {
  const m = fresh();
  assert.throws(() => m.updateNode('n999', {}), /Node not found/);
});

/* ── moveNode ─────────────────────────────────────────────────────────────── */
test('moveNode changes x and y', () => {
  const m = fresh();
  const id = m.addNode('doer', 10, 20);
  m.moveNode(id, 300, 400);
  const n = m.nodes.get(id);
  assert.equal(n.x, 300);
  assert.equal(n.y, 400);
});

test('moveNode throws for unknown id', () => {
  const m = fresh();
  assert.throws(() => m.moveNode('n999', 0, 0), /Node not found/);
});

/* ── toJSON / fromJSON round-trip ─────────────────────────────────────────── */
test('toJSON / fromJSON round-trips nodes and connections', () => {
  const m = fresh();
  const a = m.addNode('start', 10, 20);
  const b = m.addNode('planner', 200, 100, { seed: 'build it' });
  const c = m.addNode('validator', 400, 100, { subtype: 'security' });
  const d = m.addNode('finish', 600, 100);
  const c1 = m.addConnection(a, b);
  const c2 = m.addConnection(b, c, 'not complete');
  const c3 = m.addConnection(b, d, 'complete');

  const json = m.toJSON();
  const m2 = fresh();
  m2.fromJSON(json);

  assert.equal(m2.nodes.size, 4);
  assert.equal(m2.connections.size, 3);

  const nb = m2.nodes.get(b);
  assert.equal(nb.seed, 'build it');

  const nc = m2.nodes.get(c);
  assert.equal(nc.subtype, 'security');

  assert.equal(m2.connections.get(c2).label, 'not complete');
  assert.equal(m2.connections.get(c3).label, 'complete');
});

test('fromJSON leaves no stale data from previous state', () => {
  const m = fresh();
  m.addNode('doer');
  m.fromJSON({ nodes: [], connections: [] });
  assert.equal(m.nodes.size, 0);
  assert.equal(m.connections.size, 0);
});

test('toJSON output is serialisable as JSON', () => {
  const m = fresh();
  m.addNode('planner', 1, 2, { seed: 'hello' });
  const str = JSON.stringify(m.toJSON());
  const obj = JSON.parse(str);
  assert.equal(obj.nodes[0].seed, 'hello');
});

/* ── loadTemplate ────────────────────────────────────────────────────────── */
test('loadTemplate throws for an unknown template name', () => {
  const m = fresh();
  assert.throws(() => m.loadTemplate('unknown-template'), /Unknown template/);
});

test('loadTemplate standard-loop creates 3 nodes: planner, doer, validator (no start or finish)', () => {
  const m = fresh();
  const ids = m.loadTemplate('standard-loop');
  assert.equal(m.nodes.size, 3);
  assert.equal(m.nodes.get(ids.planner).type,   'planner');
  assert.equal(m.nodes.get(ids.doer).type,      'doer');
  assert.equal(m.nodes.get(ids.validator).type, 'validator');
  // start and finish are not placed on the canvas; they are added automatically on Save
  assert.equal(ids.start,  undefined);
  assert.equal(ids.finish, undefined);
});

test('loadTemplate standard-loop creates 4 connections (no start→planner or planner→finish)', () => {
  const m = fresh();
  m.loadTemplate('standard-loop');
  assert.equal(m.connections.size, 4);
});

test('loadTemplate standard-loop does not wire start → planner on the canvas (auto-added on Save)', () => {
  const m = fresh();
  m.loadTemplate('standard-loop');
  // No start node exists on the canvas
  const startNode = Array.from(m.nodes.values()).find(n => n.type === 'start');
  assert.equal(startNode, undefined, 'start node must not be on canvas');
});

test('loadTemplate standard-loop wires planner → doer with label "not complete"', () => {
  const m = fresh();
  const ids = m.loadTemplate('standard-loop');
  const conns = Array.from(m.connections.values());
  const c = conns.find(c => c.from === ids.planner && c.to === ids.doer);
  assert.ok(c, 'planner → doer connection missing');
  assert.equal(c.label, 'not complete');
});

test('loadTemplate standard-loop does not wire planner → finish on the canvas (auto-added on Save)', () => {
  const m = fresh();
  m.loadTemplate('standard-loop');
  // No finish node exists on the canvas
  const finishNode = Array.from(m.nodes.values()).find(n => n.type === 'finish');
  assert.equal(finishNode, undefined, 'finish node must not be on canvas');
});

test('loadTemplate standard-loop: on-canvas edge list contains no edges touching start or finish', () => {
  const m = fresh();
  m.loadTemplate('standard-loop');
  const conns   = Array.from(m.connections.values());
  const nodeIds = new Set(m.nodes.keys());
  // Every connection endpoint must refer to a real canvas node
  for (const conn of conns) {
    assert.ok(nodeIds.has(conn.from), `edge from "${conn.from}" has no matching canvas node`);
    assert.ok(nodeIds.has(conn.to),   `edge to "${conn.to}" has no matching canvas node`);
    // And the endpoint types must not be start or finish
    const fromNode = m.nodes.get(conn.from);
    const toNode   = m.nodes.get(conn.to);
    assert.notEqual(fromNode.type, 'start',  'no edge should originate from a start node');
    assert.notEqual(fromNode.type, 'finish', 'no edge should originate from a finish node');
    assert.notEqual(toNode.type,   'start',  'no edge should terminate at a start node');
    assert.notEqual(toNode.type,   'finish', 'no edge should terminate at a finish node');
  }
});

test('loadTemplate standard-loop wires doer → validator', () => {
  const m = fresh();
  const ids = m.loadTemplate('standard-loop');
  const conns = Array.from(m.connections.values());
  const c = conns.find(c => c.from === ids.doer && c.to === ids.validator);
  assert.ok(c, 'doer → validator connection missing');
});

test('loadTemplate standard-loop wires validator → doer with label "not satisfied"', () => {
  const m = fresh();
  const ids = m.loadTemplate('standard-loop');
  const conns = Array.from(m.connections.values());
  const c = conns.find(c => c.from === ids.validator && c.to === ids.doer);
  assert.ok(c, 'validator → doer connection missing');
  assert.equal(c.label, 'not satisfied');
});

test('loadTemplate standard-loop wires validator → planner with label "satisfied"', () => {
  const m = fresh();
  const ids = m.loadTemplate('standard-loop');
  const conns = Array.from(m.connections.values());
  const c = conns.find(c => c.from === ids.validator && c.to === ids.planner);
  assert.ok(c, 'validator → planner connection missing');
  assert.equal(c.label, 'satisfied');
});

test('loadTemplate clears any existing canvas state', () => {
  const m = fresh();
  m.addNode('doer');
  m.addNode('doer');
  m.loadTemplate('standard-loop');
  // Should have exactly the 3 template nodes (planner, doer, validator), not the extra ones
  assert.equal(m.nodes.size, 3);
});

test('loadTemplate after fromJSON: new ids do not collide with template ids', () => {
  const m = fresh();
  m.loadTemplate('standard-loop');
  const newId = m.addNode('doer');
  // All existing node ids must still exist
  for (const id of m.nodes.keys()) {
    if (id !== newId) assert.ok(m.nodes.has(id));
  }
  assert.ok(m.nodes.has(newId));
  assert.equal(m.nodes.size, 4); // 3 template nodes + 1 new doer
});

test('loadTemplate standard-loop returns ids for planner, doer, validator (no start/finish)', () => {
  const m = fresh();
  const ids = m.loadTemplate('standard-loop');
  for (const role of ['planner', 'doer', 'validator']) {
    assert.ok(ids[role], `missing id for role ${role}`);
    assert.ok(m.nodes.has(ids[role]), `node not in model for role ${role}`);
  }
  assert.equal(ids.start,  undefined, 'start must not be in template ids');
  assert.equal(ids.finish, undefined, 'finish must not be in template ids');
});

test('after fromJSON new nodes get ids that do not collide', () => {
  const m = fresh();
  const a = m.addNode('start');
  const json = m.toJSON();
  m.fromJSON(json);
  const b = m.addNode('finish'); // must not reuse a's id
  assert.notEqual(a, b);
  assert.ok(m.nodes.has(a));
  assert.ok(m.nodes.has(b));
});

/* ── PROVIDERS / provider-model-auth ─────────────────────────────────────── */
test('PROVIDERS has anthropic and openai entries', () => {
  assert.ok(PROVIDERS.anthropic, 'missing anthropic');
  assert.ok(PROVIDERS.openai,    'missing openai');
});

test('PROVIDERS.anthropic.models is a non-empty array of strings', () => {
  assert.ok(Array.isArray(PROVIDERS.anthropic.models));
  assert.ok(PROVIDERS.anthropic.models.length > 0);
  for (const m of PROVIDERS.anthropic.models) assert.equal(typeof m, 'string');
});

test('PROVIDERS.openai.models is a non-empty array of strings', () => {
  assert.ok(Array.isArray(PROVIDERS.openai.models));
  assert.ok(PROVIDERS.openai.models.length > 0);
  for (const m of PROVIDERS.openai.models) assert.equal(typeof m, 'string');
});

test('DEFAULT_PROVIDER is a key of PROVIDERS', () => {
  assert.ok(PROVIDERS[DEFAULT_PROVIDER], `DEFAULT_PROVIDER "${DEFAULT_PROVIDER}" not in PROVIDERS`);
});

test('DEFAULT_MODEL is a model of the default provider', () => {
  assert.ok(PROVIDERS[DEFAULT_PROVIDER].models.includes(DEFAULT_MODEL));
});

test('DEFAULT_AUTH is pi-login', () => {
  assert.equal(DEFAULT_AUTH, 'pi-login');
});

test('addNode for planner sets default provider, model and auth', () => {
  const m = fresh();
  const id = m.addNode('planner');
  const n = m.nodes.get(id);
  assert.equal(n.provider, DEFAULT_PROVIDER);
  assert.ok(PROVIDERS[DEFAULT_PROVIDER].models.includes(n.model));
  assert.equal(n.auth, DEFAULT_AUTH);
});

test('addNode for doer sets default provider, model and auth', () => {
  const m = fresh();
  const id = m.addNode('doer');
  const n = m.nodes.get(id);
  assert.equal(n.provider, DEFAULT_PROVIDER);
  assert.ok(PROVIDERS[DEFAULT_PROVIDER].models.includes(n.model));
  assert.equal(n.auth, DEFAULT_AUTH);
});

test('addNode for validator sets default provider, model and auth', () => {
  const m = fresh();
  const id = m.addNode('validator');
  const n = m.nodes.get(id);
  assert.equal(n.provider, DEFAULT_PROVIDER);
  assert.ok(PROVIDERS[DEFAULT_PROVIDER].models.includes(n.model));
  assert.equal(n.auth, DEFAULT_AUTH);
});

test('addNode start has no provider, model or auth', () => {
  const m = fresh();
  const id = m.addNode('start');
  const n = m.nodes.get(id);
  assert.equal(n.provider, undefined);
  assert.equal(n.model,    undefined);
  assert.equal(n.auth,     undefined);
});

test('addNode finish has no provider, model or auth', () => {
  const m = fresh();
  const id = m.addNode('finish');
  const n = m.nodes.get(id);
  assert.equal(n.provider, undefined);
  assert.equal(n.model,    undefined);
  assert.equal(n.auth,     undefined);
});

test('addNode for planner accepts explicit provider and model', () => {
  const m = fresh();
  const id = m.addNode('planner', 0, 0, { provider: 'openai', model: 'gpt-4o' });
  const n = m.nodes.get(id);
  assert.equal(n.provider, 'openai');
  assert.equal(n.model,    'gpt-4o');
});

test('addNode for planner accepts explicit auth', () => {
  const m = fresh();
  const id = m.addNode('planner', 0, 0, { auth: 'api-key' });
  assert.equal(m.nodes.get(id).auth, 'api-key');
});

test('updateNode can change provider and model on a machine node', () => {
  const m = fresh();
  const id = m.addNode('doer');
  m.updateNode(id, { provider: 'openai', model: 'gpt-4o-mini', auth: 'api-key' });
  const n = m.nodes.get(id);
  assert.equal(n.provider, 'openai');
  assert.equal(n.model,    'gpt-4o-mini');
  assert.equal(n.auth,     'api-key');
});

test('toJSON / fromJSON round-trips provider, model and auth', () => {
  const m = fresh();
  const id = m.addNode('doer', 10, 10, { provider: 'openai', model: 'gpt-4o', auth: 'api-key' });
  const json = m.toJSON();
  const m2 = fresh();
  m2.fromJSON(json);
  const n = m2.nodes.get(id);
  assert.equal(n.provider, 'openai');
  assert.equal(n.model,    'gpt-4o');
  assert.equal(n.auth,     'api-key');
});

/* ── canvas-ui-helpers (pure, DOM-free) ───────────────────────────────────── */

test('modelsForProvider returns the model list for a known provider', () => {
  const models = modelsForProvider(PROVIDERS, 'anthropic');
  assert.ok(Array.isArray(models) && models.length > 0);
  assert.deepEqual(models, PROVIDERS.anthropic.models);
});

test('modelsForProvider returns [] for an unknown provider', () => {
  assert.deepEqual(modelsForProvider(PROVIDERS, 'unknown-llm'), []);
});

test('modelsForProvider returns a copy, not the original array', () => {
  const models = modelsForProvider(PROVIDERS, 'openai');
  models.push('fake-model');
  assert.ok(!PROVIDERS.openai.models.includes('fake-model'), 'original must not be mutated');
});

test('panelFieldVisibility seed is true only for planner', () => {
  assert.equal(panelFieldVisibility('planner').seed, true);
  assert.equal(panelFieldVisibility('doer').seed, false);
  assert.equal(panelFieldVisibility('validator').seed, false);
});

test('panelFieldVisibility instructions is false for planner, true for others', () => {
  assert.equal(panelFieldVisibility('planner').instructions,   false, 'planner instructions must be hidden');
  assert.equal(panelFieldVisibility('doer').instructions,      true,  'doer instructions must be shown');
  assert.equal(panelFieldVisibility('validator').instructions, true,  'validator instructions must be shown');
});

test('panelFieldVisibility providerModel / auth are always true', () => {
  for (const t of ['planner', 'doer', 'validator']) {
    const v = panelFieldVisibility(t);
    assert.equal(v.providerModel, true,  `providerModel false for ${t}`);
    assert.equal(v.auth,          true,  `auth false for ${t}`);
  }
});

test('defaultModelForProvider returns first model for known provider', () => {
  const m = defaultModelForProvider(PROVIDERS, 'openai');
  assert.equal(m, PROVIDERS.openai.models[0]);
});

test('defaultModelForProvider returns null for unknown provider', () => {
  assert.equal(defaultModelForProvider(PROVIDERS, 'bogus'), null);
});

test('buildNodeUpdates includes instructions for doer, provider, model, auth but never apiKey', () => {
  const updates = buildNodeUpdates('doer', {
    seed: 'ignored',
    instructions: 'do it',
    provider: 'openai',
    model: 'gpt-4o',
    auth: 'api-key',
    apiKey: 'sk-secret'
  });
  assert.equal(updates.instructions, 'do it');
  assert.equal(updates.provider, 'openai');
  assert.equal(updates.model, 'gpt-4o');
  assert.equal(updates.auth, 'api-key');
  assert.ok(!('apiKey' in updates), 'apiKey must not appear in updates');
  assert.ok(!('seed'   in updates), 'seed must not appear for non-planner');
});

test('buildNodeUpdates includes seed for planner but not instructions and never apiKey', () => {
  const updates = buildNodeUpdates('planner', {
    seed: 'build a thing',
    instructions: 'plan it',
    provider: 'anthropic',
    model: 'claude-opus-4-5',
    auth: 'pi-login',
    apiKey: 'sk-secret'
  });
  assert.equal(updates.seed, 'build a thing');
  assert.ok(!('instructions' in updates), 'instructions must not appear for planner — it is preset');
  assert.ok(!('apiKey' in updates), 'apiKey must not appear for planner either');
});

test('showApiKeyField returns true only for api-key auth', () => {
  assert.equal(showApiKeyField('api-key'),  true);
  assert.equal(showApiKeyField('pi-login'), false);
  assert.equal(showApiKeyField(''),         false);
});

test('apiKeyValueForAuth preserves value when auth is api-key', () => {
  assert.equal(apiKeyValueForAuth('api-key', 'sk-abc'), 'sk-abc');
});

test('apiKeyValueForAuth clears value when switching away from api-key', () => {
  assert.equal(apiKeyValueForAuth('pi-login', 'sk-abc'), '');
});

/* ── security: apiKey never stored in model ───────────────────────────────── */

test('updateNode strips apiKey — the key must not be stored on the node', () => {
  const m = new CanvasModel();
  const id = m.addNode('doer');
  m.updateNode(id, { instructions: 'do stuff', apiKey: 'sk-should-not-be-stored' });
  const n = m.nodes.get(id);
  assert.ok(!('apiKey' in n), 'apiKey must not appear in the node after updateNode');
});

test('toJSON output never contains an apiKey field on any node', () => {
  const m = new CanvasModel();
  const id = m.addNode('planner');
  // Force apiKey onto the raw object to simulate a worst-case scenario
  m.nodes.get(id).apiKey = 'sk-leaked';
  const json = m.toJSON();
  for (const node of json.nodes) {
    assert.ok(!('apiKey' in node), `apiKey must not appear in toJSON output for node ${node.id}`);
  }
});

test('fromJSON → toJSON round-trip never re-introduces apiKey', () => {
  const m = new CanvasModel();
  const id = m.addNode('validator', 10, 10, { subtype: 'security' });
  const json = m.toJSON();
  const m2 = new CanvasModel();
  m2.fromJSON(json);
  const json2 = m2.toJSON();
  for (const node of json2.nodes) {
    assert.ok(!('apiKey' in node), 'apiKey must not survive a round-trip');
  }
});

/* ── light-mode colour palette ─────────────────────────────────────────────────── */

// Helper: convert a hex colour to its luminance (0=dark, 1=light)
function hexLuminance(hex) {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test('COLORS is exported from canvas-ui.js', () => {
  assert.ok(COLORS, 'COLORS is undefined');
  for (const type of ['start', 'finish', 'planner', 'doer', 'validator']) {
    assert.ok(COLORS[type], `COLORS missing entry for ${type}`);
    assert.ok(typeof COLORS[type].fill   === 'string', `${type}.fill missing`);
    assert.ok(typeof COLORS[type].stroke === 'string', `${type}.stroke missing`);
    assert.ok(typeof COLORS[type].text   === 'string', `${type}.text missing`);
  }
});

test('COLORS node fills are light (luminance >= 0.7) for light mode', () => {
  for (const [type, c] of Object.entries(COLORS)) {
    const lum = hexLuminance(c.fill);
    assert.ok(lum >= 0.7, `${type}.fill "${c.fill}" is too dark for light mode (luminance ${lum.toFixed(3)})`);
  }
});

test('COLORS node text colours are dark (luminance < 0.3) for readability', () => {
  for (const [type, c] of Object.entries(COLORS)) {
    const lum = hexLuminance(c.text);
    assert.ok(lum < 0.3, `${type}.text "${c.text}" is too light for dark text on light bg (luminance ${lum.toFixed(3)})`);
  }
});

/* ── renameNode ───────────────────────────────────────────────────────────── */

test('renameNode changes the label of the node', () => {
  const m = fresh();
  const id = m.addNode('doer');
  m.renameNode(id, 'my-doer');
  assert.equal(m.nodes.get(id).label, 'my-doer');
});

test('renameNode throws for unknown node id', () => {
  const m = fresh();
  assert.throws(() => m.renameNode('n999', 'newname'), /Node not found/);
});

test('identifier validation: renameNode rejects names starting with a special char', () => {
  const m = fresh();
  const id = m.addNode('doer');
  assert.throws(() => m.renameNode(id, '-bad'), /plain identifier/);
});

test('identifier validation: renameNode rejects names with spaces', () => {
  const m = fresh();
  const id = m.addNode('doer');
  assert.throws(() => m.renameNode(id, 'my node'), /plain identifier/);
});

test('identifier validation: renameNode rejects names with slashes', () => {
  const m = fresh();
  const id = m.addNode('doer');
  assert.throws(() => m.renameNode(id, 'a/b'), /plain identifier/);
});

test('identifier validation: renameNode rejects empty string', () => {
  const m = fresh();
  const id = m.addNode('doer');
  assert.throws(() => m.renameNode(id, ''), /plain identifier/);
});

test('identifier validation: renameNode accepts letters, digits, underscores and hyphens', () => {
  const m = fresh();
  const id = m.addNode('doer');
  m.renameNode(id, 'my_doer-2');
  assert.equal(m.nodes.get(id).label, 'my_doer-2');
});

test('rename propagates to connections: canvasToLine uses the new label as machine name', () => {
  const m = fresh();
  const plannerId = m.addNode('planner');
  const doerId    = m.addNode('doer');
  const finishId  = m.addNode('finish');
  m.addConnection(plannerId, doerId, 'not complete');
  m.addConnection(plannerId, finishId, 'complete');

  // Rename the doer node
  m.renameNode(doerId, 'builder');

  const line = canvasToLine(m.toJSON());
  // The connection from planner to the renamed doer should use the new name
  const conn = line.connections.find(c => c.label === 'not complete');
  assert.ok(conn, 'connection with label "not complete" not found');
  assert.equal(conn.to, 'builder', 'renamed node label must appear as the connection target');

  // The machines object must use the new name
  assert.ok('builder' in line.machines, '"builder" must appear in machines after rename');
  assert.ok(!('doer' in line.machines), 'old name "doer" must not appear in machines after rename');
});

test('rename propagates to connections: both from and to sides update', () => {
  const m = fresh();
  const a = m.addNode('planner');
  const b = m.addNode('doer');
  m.addConnection(a, b, 'go');

  m.renameNode(a, 'architect');
  m.renameNode(b, 'coder');

  const line = canvasToLine(m.toJSON());
  const conn = line.connections.find(c => c.label === 'go');
  assert.ok(conn, 'connection not found');
  assert.equal(conn.from, 'architect');
  assert.equal(conn.to,   'coder');
});

/* ── planner preset instructions ─────────────────────────────────────────── */

test('PLANNER_INSTRUCTIONS is a non-empty string', () => {
  assert.ok(typeof PLANNER_INSTRUCTIONS === 'string' && PLANNER_INSTRUCTIONS.length > 0);
});

test('addNode for planner sets instructions to PLANNER_INSTRUCTIONS by default', () => {
  const m = fresh();
  const id = m.addNode('planner');
  assert.equal(m.nodes.get(id).instructions, PLANNER_INSTRUCTIONS);
});

test('save (canvasToLine) writes preset instructions for planner even when UI hides the field', () => {
  const m = fresh();
  // Simulate what happens when the UI creates a planner node: seed is set via
  // panel (which does not touch instructions since the field is hidden)
  const id = m.addNode('planner');
  m.updateNode(id, { seed: 'build a game' }); // instructions NOT updated — field is hidden

  const line = canvasToLine(m.toJSON());
  const plannerMachine = line.machines['planner'];
  assert.ok(plannerMachine, 'planner must appear in machines');
  assert.equal(
    plannerMachine.instructions,
    PLANNER_INSTRUCTIONS,
    'preset instructions must be written to Save output even though the UI hides the field'
  );
});

/* ── resolveConnectionDrop (drag-to-connect helper) ───────────────────── */

test('resolveConnectionDrop: drop on a valid target node creates a connection', () => {
  const m = fresh();
  const from = m.addNode('planner');
  const to   = m.addNode('doer');
  const result = resolveConnectionDrop(from, to, m);
  assert.equal(result.create, true);
  assert.equal(result.toId, to);
  assert.equal(result.reason, null);
});

test('resolveConnectionDrop: drop on empty canvas (null target) creates nothing', () => {
  const m = fresh();
  const from = m.addNode('planner');
  const result = resolveConnectionDrop(from, null, m);
  assert.equal(result.create, false);
  assert.ok(result.reason, 'reason should be set');
});

test('resolveConnectionDrop: drop on undefined target creates nothing', () => {
  const m = fresh();
  const from = m.addNode('doer');
  const result = resolveConnectionDrop(from, undefined, m);
  assert.equal(result.create, false);
});

test('resolveConnectionDrop: drop on same node creates nothing', () => {
  const m = fresh();
  const id = m.addNode('planner');
  const result = resolveConnectionDrop(id, id, m);
  assert.equal(result.create, false);
  assert.match(result.reason, /self/);
});

test('resolveConnectionDrop: dragging from finish node creates nothing', () => {
  const m = fresh();
  const from = m.addNode('finish');
  const to   = m.addNode('planner');
  const result = resolveConnectionDrop(from, to, m);
  assert.equal(result.create, false);
  assert.match(result.reason, /finish/);
});

test('resolveConnectionDrop: dropping onto start node creates nothing', () => {
  const m = fresh();
  const from = m.addNode('planner');
  const to   = m.addNode('start');
  const result = resolveConnectionDrop(from, to, m);
  assert.equal(result.create, false);
  assert.match(result.reason, /start/);
});

/* ── connection label: set, clear, and save format ───────────────────────── */

test('updateConnectionLabel: setting to empty string clears the label', () => {
  const m = fresh();
  const a = m.addNode('planner');
  const b = m.addNode('doer');
  const id = m.addConnection(a, b, 'not complete');
  assert.equal(m.connections.get(id).label, 'not complete');
  m.updateConnectionLabel(id, '');
  assert.equal(m.connections.get(id).label, '', 'label must be empty after clearing');
});

test('canvasToLine: unlabelled connection has empty label in save output', () => {
  const m = fresh();
  const a = m.addNode('planner');
  const b = m.addNode('doer');
  m.addConnection(a, b); // no label — means "taken whatever the result"
  const line = canvasToLine(m.toJSON());
  // 3 connections total: auto start→planner, planner→doer (user), auto planner→finish[complete]
  assert.equal(line.connections.length, 3);
  // The user connection (planner→doer) must have an empty label
  const userConn = line.connections.find(c => c.from === 'planner' && c.to === 'doer');
  assert.ok(userConn, 'planner→doer connection must be present');
  assert.equal(userConn.label, '', 'unlabelled connection must have empty label in save output');
});

test('canvasToLine: labelled connection keeps its label in save output', () => {
  const m = fresh();
  const a = m.addNode('planner');
  const b = m.addNode('doer');
  m.addConnection(a, b, 'not complete');
  const line = canvasToLine(m.toJSON());
  const conn = line.connections.find(c => c.from === 'planner' && c.to === 'doer');
  assert.ok(conn, 'planner→doer connection must be present');
  assert.equal(conn.label, 'not complete');
});

/* ── shouldOpenSettings (double-click-opens-settings helper) ──────────────── */

test('shouldOpenSettings returns true for planner', () => {
  assert.equal(shouldOpenSettings('planner'), true);
});

test('shouldOpenSettings returns true for doer', () => {
  assert.equal(shouldOpenSettings('doer'), true);
});

test('shouldOpenSettings returns true for validator', () => {
  assert.equal(shouldOpenSettings('validator'), true);
});

test('shouldOpenSettings returns false for start node', () => {
  assert.equal(shouldOpenSettings('start'), false);
});

test('shouldOpenSettings returns false for finish node', () => {
  assert.equal(shouldOpenSettings('finish'), false);
});

test('shouldOpenSettings returns false for unknown node type', () => {
  assert.equal(shouldOpenSettings('unknown'), false);
});

/* ── at-most-one-planner constraint ─────────────────────────────────────────── */

test('at-most-one-planner: addNode throws when a planner already exists', () => {
  const m = fresh();
  m.addNode('planner');
  assert.throws(
    () => m.addNode('planner'),
    /planner.*already exists/,
    'adding a second planner must throw'
  );
});

test('at-most-one-planner: addNode allows a planner after the first is removed', () => {
  const m = fresh();
  const id = m.addNode('planner');
  m.removeNode(id);
  assert.doesNotThrow(() => m.addNode('planner'), 'should allow planner after removal');
});

test('at-most-one-planner: loadTemplate clears canvas so a fresh planner can be added', () => {
  const m = fresh();
  m.addNode('planner'); // first planner
  // loadTemplate clears, so it must succeed even with a planner already present
  assert.doesNotThrow(() => m.loadTemplate('standard-loop'));
  const planners = Array.from(m.nodes.values()).filter(n => n.type === 'planner');
  assert.equal(planners.length, 1, 'exactly one planner after loadTemplate');
});

/* ── save-requires-planner and save-adds-start-finish ───────────────────────── */

test('save-requires-planner: canvasToLine throws when the canvas has no planner', () => {
  const m = fresh();
  m.addNode('doer');
  assert.throws(
    () => canvasToLine(m.toJSON()),
    /no planner/,
    'canvasToLine must throw when no planner is on the canvas'
  );
});

test('save-requires-planner: canvasToLine throws on empty canvas', () => {
  const m = fresh();
  assert.throws(
    () => canvasToLine(m.toJSON()),
    /no planner/
  );
});

test('save-adds-start-finish: canvasToLine adds start→planner connection automatically', () => {
  const m = fresh();
  const pid = m.addNode('planner');
  const did = m.addNode('doer');
  m.addConnection(pid, did, 'not complete');
  const line = canvasToLine(m.toJSON());
  const startConn = line.connections.find(c => c.from === 'start' && c.to === 'planner');
  assert.ok(startConn, 'start→planner connection must be auto-added on Save');
});

test('save-adds-start-finish: canvasToLine adds planner→finish[complete] automatically', () => {
  const m = fresh();
  m.addNode('planner');
  const line = canvasToLine(m.toJSON());
  const finishConn = line.connections.find(c => c.from === 'planner' && c.to === 'finish');
  assert.ok(finishConn, 'planner→finish connection must be auto-added on Save');
  assert.equal(finishConn.label, 'complete', 'auto-added finish connection must have label "complete"');
});

test('save-adds-start-finish: auto connections use the planner\'s label (after rename)', () => {
  const m = fresh();
  const pid = m.addNode('planner');
  m.renameNode(pid, 'mastermind');
  const line = canvasToLine(m.toJSON());
  const startConn  = line.connections.find(c => c.from === 'start');
  const finishConn = line.connections.find(c => c.to   === 'finish');
  assert.ok(startConn,  'start connection must be present');
  assert.ok(finishConn, 'finish connection must be present');
  assert.equal(startConn.to,   'mastermind', 'start must connect to the renamed planner');
  assert.equal(finishConn.from,'mastermind', 'finish must come from the renamed planner');
});

/* ── open-drops-start-finish ──────────────────────────────────────────────── */

test('open-drops-start-finish: lineToCanvas drops start and finish nodes', () => {
  const { lineToCanvas } = require('../public/studio-io.js');
  const lineData = {
    connections: [
      { from: 'start',   to: 'planner', label: '' },
      { from: 'planner', to: 'doer',    label: 'not complete' },
      { from: 'planner', to: 'finish',  label: 'complete' }
    ],
    machines: {
      planner: { instructions: 'plan', model: 'anthropic/claude-opus-4-5' },
      doer:    { instructions: 'do',   model: 'anthropic/claude-opus-4-5' }
    }
  };
  const snap = lineToCanvas(lineData, VALIDATOR_SUBTYPES);
  const types = snap.nodes.map(n => n.type);
  assert.ok(!types.includes('start'),  'start must be dropped by lineToCanvas');
  assert.ok(!types.includes('finish'), 'finish must be dropped by lineToCanvas');
  assert.ok(types.includes('planner'), 'planner must be present');
  assert.ok(types.includes('doer'),    'doer must be present');
});

test('open-drops-start-finish: lineToCanvas drops connections touching start/finish', () => {
  const { lineToCanvas } = require('../public/studio-io.js');
  const lineData = {
    connections: [
      { from: 'start',   to: 'planner', label: '' },
      { from: 'planner', to: 'doer',    label: 'not complete' },
      { from: 'planner', to: 'finish',  label: 'complete' }
    ],
    machines: {
      planner: { instructions: '', model: 'anthropic/claude-opus-4-5' },
      doer:    { instructions: '', model: 'anthropic/claude-opus-4-5' }
    }
  };
  const snap = lineToCanvas(lineData, VALIDATOR_SUBTYPES);
  for (const conn of snap.connections) {
    const fromNode = snap.nodes.find(n => n.id === conn.from);
    const toNode   = snap.nodes.find(n => n.id === conn.to);
    assert.ok(fromNode, `connection ${conn.id} has unknown from node`);
    assert.ok(toNode,   `connection ${conn.id} has unknown to node`);
    assert.notEqual(fromNode.type, 'start',  'no connection should start from start');
    assert.notEqual(toNode.type,   'finish', 'no connection should end at finish');
  }
  // Only the planner→doer connection should survive
  assert.equal(snap.connections.length, 1);
  assert.equal(snap.connections[0].label, 'not complete');
});

/* ── connectionLabelVisible — hidden by default, visible on hover/select ──── */

test('connectionLabelVisible: default state (not hovered, not selected) is hidden', () => {
  assert.equal(connectionLabelVisible(false, false), false,
    'label must be hidden when neither hovered nor selected');
});

test('connectionLabelVisible: hovered makes the label visible', () => {
  assert.equal(connectionLabelVisible(true, false), true,
    'label must be visible when hovered');
});

test('connectionLabelVisible: selected makes the label visible', () => {
  assert.equal(connectionLabelVisible(false, true), true,
    'label must be visible when selected');
});

test('connectionLabelVisible: hovered and selected is also visible', () => {
  assert.equal(connectionLabelVisible(true, true), true,
    'label must be visible when both hovered and selected');
});

test('connectionLabelVisible: return value is a boolean', () => {
  assert.equal(typeof connectionLabelVisible(false, false), 'boolean');
  assert.equal(typeof connectionLabelVisible(true,  false), 'boolean');
});

test('connection labels persist through toJSON/fromJSON round-trip', () => {
  // Labels are always kept in the model regardless of render visibility
  const m = fresh();
  const a = m.addNode('planner');
  const b = m.addNode('doer');
  const cid = m.addConnection(a, b, 'not complete');
  const json = m.toJSON();
  const m2 = fresh();
  m2.fromJSON(json);
  // Label must survive the round-trip; the render state is a UI concern separate from the model
  assert.equal(m2.connections.get(cid).label, 'not complete',
    'connection label must survive a toJSON/fromJSON round-trip');
});

test('connection label persists through canvasToLine save (used for routing)', () => {
  // Even though labels are hidden in the UI by default, they are always written to the saved file
  const m = fresh();
  const a = m.addNode('planner');
  const b = m.addNode('doer');
  m.addConnection(a, b, 'not complete');
  const line = canvasToLine(m.toJSON());
  const conn = line.connections.find(c => c.from === 'planner' && c.to === 'doer');
  assert.ok(conn, 'connection must appear in save output');
  assert.equal(conn.label, 'not complete',
    'label must be written to save output for routing even though it is hidden by default in the UI');
});

/* ── handleNodeDblClick — dblclick-opens-settings simulation ──────────────── */

test('dblclick on a planner node calls openPanel with the node id', () => {
  const m = fresh();
  const id = m.addNode('planner');
  let opened = null;
  const result = handleNodeDblClick(id, m, nodeId => { opened = nodeId; });
  assert.equal(result, true, 'handleNodeDblClick must return true for a machine node');
  assert.equal(opened, id, 'openPanel must be called with the planner node id');
});

test('dblclick on a doer node calls openPanel with the node id', () => {
  const m = fresh();
  const id = m.addNode('doer');
  let opened = null;
  handleNodeDblClick(id, m, nodeId => { opened = nodeId; });
  assert.equal(opened, id, 'openPanel must be called with the doer node id');
});

test('dblclick on a validator node calls openPanel with the node id', () => {
  const m = fresh();
  const id = m.addNode('validator');
  let opened = null;
  handleNodeDblClick(id, m, nodeId => { opened = nodeId; });
  assert.equal(opened, id, 'openPanel must be called with the validator node id');
});

test('dblclick on a start node does NOT call openPanel', () => {
  const m = fresh();
  const id = m.addNode('start');
  let opened = null;
  const result = handleNodeDblClick(id, m, nodeId => { opened = nodeId; });
  assert.equal(result, false, 'handleNodeDblClick must return false for a start node');
  assert.equal(opened, null, 'openPanel must NOT be called for a start node');
});

test('dblclick on a finish node does NOT call openPanel', () => {
  const m = fresh();
  const id = m.addNode('finish');
  let opened = null;
  const result = handleNodeDblClick(id, m, nodeId => { opened = nodeId; });
  assert.equal(result, false, 'handleNodeDblClick must return false for a finish node');
  assert.equal(opened, null, 'openPanel must NOT be called for a finish node');
});

test('dblclick with null nodeId does nothing and returns false', () => {
  const m = fresh();
  let opened = null;
  const result = handleNodeDblClick(null, m, nodeId => { opened = nodeId; });
  assert.equal(result, false);
  assert.equal(opened, null);
});

test('dblclick with an unknown nodeId does nothing and returns false', () => {
  const m = fresh();
  let opened = null;
  const result = handleNodeDblClick('n-does-not-exist', m, nodeId => { opened = nodeId; });
  assert.equal(result, false);
  assert.equal(opened, null);
});

test('dblclick on a planner node: settings panel receives the correct node id (not another node)', () => {
  const m = fresh();
  const p = m.addNode('planner');
  const d = m.addNode('doer');
  let opened = null;
  handleNodeDblClick(d, m, nodeId => { opened = nodeId; });
  assert.equal(opened, d, 'openPanel must receive the doer id, not the planner id');
  assert.notEqual(opened, p);
});

/* ── shouldCloseSettingsOnClick — edge-click keeps settings open ────────────────── */

test('shouldCloseSettingsOnClick: background click (not on node, not port, no prior node mousedown) closes panel', () => {
  assert.equal(shouldCloseSettingsOnClick(false, false, false), true,
    'a plain background click must close the panel');
});

test('shouldCloseSettingsOnClick: click inside a node does not close panel', () => {
  assert.equal(shouldCloseSettingsOnClick(true, false, false), false,
    'clicking inside a [data-id] element must not close the panel');
});

test('shouldCloseSettingsOnClick: click on a port does not close panel', () => {
  assert.equal(shouldCloseSettingsOnClick(false, true, false), false,
    'clicking on a port must not close the panel');
});

test('shouldCloseSettingsOnClick: edge-click sequence — mousedown was on node, click lands outside node — panel stays open', () => {
  // Simulates: mousedown on node body near edge → small move → mouseup → click
  // The click target may land outside the [data-id] boundary (e.g. on a connection
  // hit path or the SVG background) even though the gesture started on the node.
  assert.equal(shouldCloseSettingsOnClick(false, false, true), false,
    'when mousedown was on a node the subsequent click must not close the panel');
});

test('shouldCloseSettingsOnClick: returns a boolean', () => {
  assert.equal(typeof shouldCloseSettingsOnClick(false, false, false), 'boolean');
  assert.equal(typeof shouldCloseSettingsOnClick(true,  false, false), 'boolean');
  assert.equal(typeof shouldCloseSettingsOnClick(false, false, true),  'boolean');
});

test('shouldCloseSettingsOnClick: mousedownWasOnNode flag overrides background-click logic', () => {
  // Even if the target ends up on empty canvas, the gesture started on a node.
  // All three combinations of insideNode/isPort should keep the panel open
  // when mousedownWasOnNode is true.
  assert.equal(shouldCloseSettingsOnClick(false, false, true), false);
  assert.equal(shouldCloseSettingsOnClick(true,  false, true), false);
  assert.equal(shouldCloseSettingsOnClick(false, true,  true), false);
});

/* ── panelValuesForNode — settings panel values for every node type ─────────── */

test('panelValuesForNode returns name, instructions, provider, model, auth for a doer node', () => {
  const m = fresh();
  const id = m.addNode('doer', 100, 200);
  m.updateNode(id, { instructions: 'do stuff', provider: 'openai', model: 'gpt-4o', auth: 'api-key' });
  const vals = panelValuesForNode(m.nodes.get(id));
  assert.equal(vals.name,         'doer',     'name should equal node label');
  assert.equal(vals.instructions, 'do stuff', 'instructions should reflect node instructions');
  assert.equal(vals.provider,     'openai',   'provider should reflect node provider');
  assert.equal(vals.model,        'gpt-4o',   'model should reflect node model');
  assert.equal(vals.auth,         'api-key',  'auth should reflect node auth');
});

test('panelValuesForNode returns name, seed, provider, model, auth for a planner node', () => {
  const m = fresh();
  const id = m.addNode('planner', 50, 50, { seed: 'build a thing' });
  const vals = panelValuesForNode(m.nodes.get(id));
  assert.equal(vals.name, 'planner', 'name should equal node label');
  assert.equal(vals.seed, 'build a thing', 'seed should reflect node seed');
  assert.equal(vals.provider, DEFAULT_PROVIDER, 'provider should equal default provider');
});

test('panelValuesForNode returns name reflecting validator subtype label', () => {
  const m = fresh();
  const id = m.addNode('validator', 0, 0, { subtype: 'security' });
  const node = m.nodes.get(id);
  const vals = panelValuesForNode(node);
  // Validator label equals its subtype (the displayed name in the canvas)
  assert.equal(vals.name, node.label, 'name must equal the node\'s actual label');
  assert.ok(vals.instructions.length > 0, 'instructions should contain the preset text');
});

test('panelValuesForNode: after rename, name field reflects new label', () => {
  const m = fresh();
  const id = m.addNode('doer');
  m.renameNode(id, 'my-builder');
  const vals = panelValuesForNode(m.nodes.get(id));
  assert.equal(vals.name, 'my-builder',
    'name must reflect the renamed label — this is what the edit panel name field shows');
});

test('panelValuesForNode: settings for non-planner doer reflect that node, not the planner', () => {
  const m = fresh();
  const pid = m.addNode('planner', 0, 0, { seed: 'planner seed' });
  const did = m.addNode('doer',   100, 0);
  m.updateNode(did, { instructions: 'doer instructions', provider: 'openai', model: 'gpt-4o' });
  m.renameNode(did, 'my-doer');

  const doerVals = panelValuesForNode(m.nodes.get(did));
  assert.equal(doerVals.name,         'my-doer',          'name must be the doer label, not the planner label');
  assert.equal(doerVals.instructions, 'doer instructions','instructions must be the doer instructions');
  assert.equal(doerVals.provider,     'openai',           'provider must be the doer provider');
  assert.equal(doerVals.model,        'gpt-4o',           'model must be the doer model');
  // Seed should be empty for a doer node
  assert.equal(doerVals.seed, '', 'doer must have no seed');
});

test('settings for non-planner: editing instructions via model.updateNode persists', () => {
  const m = fresh();
  const id = m.addNode('doer');
  m.updateNode(id, { instructions: 'custom instructions for doer' });
  // Round-trip to confirm persistence
  const json = m.toJSON();
  const m2 = fresh();
  m2.fromJSON(json);
  assert.equal(m2.nodes.get(id).instructions, 'custom instructions for doer',
    'instructions must persist through save/load');
});

test('settings for non-planner: editing provider and model via model.updateNode persists', () => {
  const m = fresh();
  const id = m.addNode('doer');
  m.updateNode(id, { provider: 'openai', model: 'gpt-4o-mini' });
  const json = m.toJSON();
  const m2 = fresh();
  m2.fromJSON(json);
  const n = m2.nodes.get(id);
  assert.equal(n.provider, 'openai',      'provider must persist through save/load');
  assert.equal(n.model,    'gpt-4o-mini', 'model must persist through save/load');
});

test('settings for every machine node type open: shouldOpenSettings true for all three', () => {
  for (const type of ['planner', 'doer', 'validator']) {
    assert.equal(shouldOpenSettings(type), true,
      `shouldOpenSettings must be true for ${type} — settings must open for every machine node`);
  }
});

test('panelValuesForNode: empty node fields return empty strings, not undefined', () => {
  // A node with no optional fields set must still return strings from panelValuesForNode
  const m = fresh();
  const id = m.addNode('doer');
  const node = m.nodes.get(id);
  const vals = panelValuesForNode(node);
  assert.equal(typeof vals.name,         'string', 'name must be a string');
  assert.equal(typeof vals.seed,         'string', 'seed must be a string');
  assert.equal(typeof vals.instructions, 'string', 'instructions must be a string');
  assert.equal(typeof vals.provider,     'string', 'provider must be a string');
  assert.equal(typeof vals.model,        'string', 'model must be a string');
  assert.equal(typeof vals.auth,         'string', 'auth must be a string');
});

/* ── rubber-band selection: nodesInRect ──────────────────────────────────── */

test('nodesInRect: returns ids of nodes whose centre is inside the rectangle', () => {
  const m = fresh();
  // planner at (100,100), width=170, height=44, centre=(185,122)
  const pid = m.addNode('planner', 100, 100);
  // doer at (400,100), width=150, height=44, centre=(475,122)
  const did = m.addNode('doer', 400, 100);
  // Rectangle that covers the planner centre but not the doer centre
  const ids = m.nodesInRect(50, 50, 200, 150);
  assert.ok(ids.includes(pid),  'planner should be inside the rect');
  assert.ok(!ids.includes(did), 'doer should be outside the rect');
});

test('nodesInRect: rectangle covering both nodes returns both ids', () => {
  const m = fresh();
  const pid = m.addNode('planner', 100, 100);
  const did = m.addNode('doer', 400, 100);
  const ids = m.nodesInRect(0, 0, 700, 300);
  assert.ok(ids.includes(pid), 'planner should be in result');
  assert.ok(ids.includes(did), 'doer should be in result');
  assert.equal(ids.length, 2);
});

test('nodesInRect: empty rectangle selects nothing', () => {
  const m = fresh();
  m.addNode('doer', 100, 100);
  const ids = m.nodesInRect(600, 600, 100, 100);
  assert.equal(ids.length, 0, 'no node should be selected by a far-away rectangle');
});

test('nodesInRect: negative width/height (dragging up-left) normalises correctly', () => {
  const m = fresh();
  // doer at (100,100), centre ~(175,122)
  const did = m.addNode('doer', 100, 100);
  // Rectangle from (300,250) dragged to (50,50): w=-250, h=-200, normalises to (50,50,250,200)
  const ids = m.nodesInRect(300, 250, -250, -200);
  assert.ok(ids.includes(did), 'node should be found when rectangle is dragged in reverse direction');
});

test('nodesInRect: returns empty array when model has no nodes', () => {
  const m = fresh();
  const ids = m.nodesInRect(0, 0, 500, 500);
  assert.deepEqual(ids, []);
});

/* ── rubber-band selection: moveNodesByDelta (group move) ───────────────── */

test('moveNodesByDelta: moves all listed nodes by the given delta', () => {
  const m = fresh();
  const pid = m.addNode('planner', 100, 100);
  const did = m.addNode('doer',    300, 100);
  m.moveNodesByDelta([pid, did], 50, 25);
  assert.equal(m.nodes.get(pid).x, 150);
  assert.equal(m.nodes.get(pid).y, 125);
  assert.equal(m.nodes.get(did).x, 350);
  assert.equal(m.nodes.get(did).y, 125);
});

test('moveNodesByDelta: does not move nodes not in the list', () => {
  const m = fresh();
  const pid = m.addNode('planner', 100, 100);
  const did = m.addNode('doer',    300, 100);
  m.moveNodesByDelta([pid], 40, 0);
  assert.equal(m.nodes.get(did).x, 300, 'doer must not move');
  assert.equal(m.nodes.get(did).y, 100, 'doer must not move');
});

test('moveNodesByDelta: negative delta moves nodes left and up', () => {
  const m = fresh();
  const did = m.addNode('doer', 200, 150);
  m.moveNodesByDelta([did], -30, -50);
  assert.equal(m.nodes.get(did).x, 170);
  assert.equal(m.nodes.get(did).y, 100);
});

test('moveNodesByDelta: empty array is a no-op', () => {
  const m = fresh();
  const did = m.addNode('doer', 100, 100);
  assert.doesNotThrow(() => m.moveNodesByDelta([], 999, 999));
  assert.equal(m.nodes.get(did).x, 100);
});

test('moveNodesByDelta: throws for unknown node id', () => {
  const m = fresh();
  assert.throws(() => m.moveNodesByDelta(['n-nope'], 10, 10), /Node not found/);
});

test('moveNodesByDelta: group move preserves relative offsets', () => {
  const m = fresh();
  const pid = m.addNode('planner', 50, 50);
  const did = m.addNode('doer',   250, 80);
  // Initial relative offset: doer is 200px right, 30px below planner
  m.moveNodesByDelta([pid, did], 100, 100);
  const p = m.nodes.get(pid);
  const d = m.nodes.get(did);
  assert.equal(d.x - p.x, 200, 'x offset between nodes must be preserved');
  assert.equal(d.y - p.y, 30,  'y offset between nodes must be preserved');
});

/* ── rubber-band selection: removeNodes (group delete) ───────────────────── */

test('removeNodes: deletes all listed nodes', () => {
  const m = fresh();
  const pid = m.addNode('planner', 100, 100);
  const did = m.addNode('doer',    300, 100);
  const vid = m.addNode('validator', 500, 100);
  m.removeNodes([pid, did]);
  assert.ok(!m.nodes.has(pid), 'planner must be removed');
  assert.ok(!m.nodes.has(did), 'doer must be removed');
  assert.ok(m.nodes.has(vid),  'validator must still be present');
});

test('removeNodes: removes all connections incident to any removed node', () => {
  const m = fresh();
  const pid = m.addNode('planner', 100, 100);
  const did = m.addNode('doer',    300, 100);
  const vid = m.addNode('validator', 500, 100);
  const c1  = m.addConnection(pid, did, 'not complete');
  const c2  = m.addConnection(did, vid, '');
  const c3  = m.addConnection(vid, pid, 'satisfied');
  // Remove planner and doer: should take c1 (p→d), c2 (d→v), and c3 (v→p) with them
  m.removeNodes([pid, did]);
  assert.ok(!m.connections.has(c1), 'planner→doer connection must be removed');
  assert.ok(!m.connections.has(c2), 'doer→validator connection must be removed');
  assert.ok(!m.connections.has(c3), 'validator→planner connection must be removed (planner removed)');
  assert.equal(m.connections.size, 0, 'no connections should remain');
});

test('removeNodes: connections not touching any removed node survive', () => {
  const m = fresh();
  const pid = m.addNode('planner', 100, 100);
  const d1  = m.addNode('doer',    300, 100);
  const d2  = m.addNode('doer',    300, 200);
  const c1  = m.addConnection(pid, d1, 'a');
  const c2  = m.addConnection(pid, d2, 'b');
  // Remove only d1; connection to d2 must survive
  m.removeNodes([d1]);
  assert.ok(!m.connections.has(c1), 'connection to removed node must be deleted');
  assert.ok(m.connections.has(c2),  'connection to surviving node must remain');
});

test('removeNodes: empty array is a no-op', () => {
  const m = fresh();
  const did = m.addNode('doer', 100, 100);
  assert.doesNotThrow(() => m.removeNodes([]));
  assert.ok(m.nodes.has(did), 'node must still exist after removeNodes([])');
});

test('removeNodes: throws for unknown node id', () => {
  const m = fresh();
  assert.throws(() => m.removeNodes(['n-nope']), /Node not found/);
});

test('removeNodes: does not partially delete when an id is invalid', () => {
  const m = fresh();
  const did = m.addNode('doer', 100, 100);
  // The valid id comes first; the invalid one should cause the whole call to fail
  assert.throws(() => m.removeNodes([did, 'n-invalid']), /Node not found/);
  // The doer must still be present (no partial deletion)
  assert.ok(m.nodes.has(did), 'valid node must not be deleted when call throws');
});

/* ── rubber-band selection: nodesInRect + moveNodesByDelta + removeNodes integration ── */

test('rectangle-select then group-delete removes exactly the selected nodes and edges', () => {
  const m = fresh();
  // Three nodes in a line; rubber-band covers only the first two
  const pid = m.addNode('planner',   100, 100);  // centre ~(185,122) — inside rect
  const did = m.addNode('doer',      300, 100);  // centre ~(375,122) — inside rect
  const vid = m.addNode('validator', 700, 100);  // centre ~(785,122) — outside rect
  const c1  = m.addConnection(pid, did, 'not complete');
  const c2  = m.addConnection(did, vid, '');
  const c3  = m.addConnection(vid, pid, 'satisfied');

  const selected = m.nodesInRect(0, 0, 500, 300);
  assert.ok(selected.includes(pid), 'planner in rect');
  assert.ok(selected.includes(did), 'doer in rect');
  assert.ok(!selected.includes(vid), 'validator outside rect');

  m.removeNodes(selected);
  assert.ok(!m.nodes.has(pid), 'planner deleted');
  assert.ok(!m.nodes.has(did), 'doer deleted');
  assert.ok(m.nodes.has(vid),  'validator survives');
  // All three connections touch pid or did, so all must be removed
  assert.ok(!m.connections.has(c1));
  assert.ok(!m.connections.has(c2));
  assert.ok(!m.connections.has(c3));
});

/* ── loadTemplate standard-loop planner seed ─────────────────────────────── */

test('loadTemplate standard-loop: planner node seed contains tic-tac-toe requirements', () => {
  const m = fresh();
  const ids = m.loadTemplate('standard-loop');
  const planner = m.nodes.get(ids.planner);
  const seed = planner.seed;
  assert.ok(typeof seed === 'string' && seed.length > 0,
    'planner seed must be a non-empty string');
  assert.ok(/tic.tac.toe/i.test(seed),
    'seed must mention tic-tac-toe');
  assert.ok(/two players/i.test(seed),
    'seed must mention two players');
  assert.ok(/keyboard/i.test(seed),
    'seed must mention keyboard (players share one keyboard)');
  assert.ok(/terminal/i.test(seed),
    'seed must mention terminal (game runs in the terminal)');
  assert.ok(/npm start/i.test(seed),
    'seed must mention npm start');
});

test('rectangle-select then group-move shifts all selected nodes by equal delta', () => {
  const m = fresh();
  const pid = m.addNode('planner', 100, 100);
  const did = m.addNode('doer',    300, 100);
  // Rubber-band selects both
  const selected = m.nodesInRect(0, 0, 700, 300);
  assert.equal(selected.length, 2);
  // Simulate group drag: pointer moved (+80, +40) from start
  m.moveNodesByDelta(selected, 80, 40);
  assert.equal(m.nodes.get(pid).x, 180);
  assert.equal(m.nodes.get(pid).y, 140);
  assert.equal(m.nodes.get(did).x, 380);
  assert.equal(m.nodes.get(did).y, 140);
});

/* ── loadTemplate fan-out ────────────────────────────────────────────────── */
test('loadTemplate fan-out creates planner, doer, three validators and a decider', () => {
  const m = fresh();
  const ids = m.loadTemplate('fan-out');
  assert.equal(m.nodes.size, 6);
  assert.equal(m.nodes.get(ids.planner).type, 'planner');
  assert.equal(m.nodes.get(ids.doer).type, 'doer');
  assert.deepEqual(Object.keys(ids.validators), ['single-responsibility', 'testability', 'security']);
  for (const [lens, id] of Object.entries(ids.validators)) {
    assert.equal(m.nodes.get(id).type, 'validator');
    assert.equal(m.nodes.get(id).subtype, lens);
    assert.equal(m.nodes.get(id).label, lens);
  }
  assert.equal(m.nodes.get(ids.decider).type, 'validator');
  assert.equal(m.nodes.get(ids.decider).subtype, 'decider');
  assert.match(m.nodes.get(ids.decider).instructions, /weigh their findings/);
});

test('loadTemplate fan-out has the same seed as the standard loop', () => {
  const a = fresh(); const ia = a.loadTemplate('standard-loop');
  const b = fresh(); const ib = b.loadTemplate('fan-out');
  assert.equal(b.nodes.get(ib.planner).seed, a.nodes.get(ia.planner).seed);
  assert.match(b.nodes.get(ib.planner).seed, /tic-tac-toe/);
});

test('loadTemplate fan-out: the doer fans out to every validator, unlabelled, and they meet at the decider', () => {
  const m = fresh();
  const ids = m.loadTemplate('fan-out');
  const conns = Array.from(m.connections.values());
  for (const id of Object.values(ids.validators)) {
    const out = conns.find(c => c.from === ids.doer && c.to === id);
    assert.ok(out, 'doer → validator missing');
    assert.equal(out.label, '');
    const back = conns.filter(c => c.from === id);
    assert.equal(back.length, 1, 'a branch has exactly one edge out');
    assert.equal(back[0].to, ids.decider);
    assert.equal(back[0].label, '');
  }
});

test('loadTemplate fan-out: the decider sends the doer back or the planner on', () => {
  const m = fresh();
  const ids = m.loadTemplate('fan-out');
  const conns = Array.from(m.connections.values());
  assert.equal(conns.find(c => c.from === ids.decider && c.to === ids.doer).label, 'not satisfied');
  assert.equal(conns.find(c => c.from === ids.decider && c.to === ids.planner).label, 'satisfied');
  assert.equal(conns.find(c => c.from === ids.planner && c.to === ids.doer).label, 'not complete');
  assert.equal(conns.length, 9);
});
