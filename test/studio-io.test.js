'use strict';
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const os       = require('os');
const path     = require('path');
const fs       = require('fs');

const {
  DEFAULT_LINE_NAME,
  inferNodeType,
  topoSort,
  layoutPositions,
  canvasToLine,
  lineToCanvas
} = require('../public/studio-io.js');

const { CanvasModel, VALIDATOR_SUBTYPES } = require('../public/canvas-model.js');
const { readLine, writeLine, listLines, validateTarget, validateIdentifier, buildDot, parseDot } = require('../server/line.js');

/* ── helpers ──────────────────────────────────────────────────────────────── */

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'studio-io-test-'));
}

/* ── inferNodeType ────────────────────────────────────────────────────────── */

test('inferNodeType start → start', () => {
  assert.equal(inferNodeType('start', VALIDATOR_SUBTYPES), 'start');
});

test('inferNodeType finish → finish', () => {
  assert.equal(inferNodeType('finish', VALIDATOR_SUBTYPES), 'finish');
});

test('inferNodeType planner → planner', () => {
  assert.equal(inferNodeType('planner', VALIDATOR_SUBTYPES), 'planner');
});

test('inferNodeType doer → doer', () => {
  assert.equal(inferNodeType('doer', VALIDATOR_SUBTYPES), 'doer');
});

test('inferNodeType validator → validator', () => {
  assert.equal(inferNodeType('validator', VALIDATOR_SUBTYPES), 'validator');
});

test('inferNodeType known subtype → validator', () => {
  for (const sub of VALIDATOR_SUBTYPES) {
    assert.equal(inferNodeType(sub, VALIDATOR_SUBTYPES), 'validator', `expected validator for ${sub}`);
  }
});

test('inferNodeType unknown → doer', () => {
  assert.equal(inferNodeType('my-custom-machine', VALIDATOR_SUBTYPES), 'doer');
});

/* ── topoSort ─────────────────────────────────────────────────────────────── */

test('topoSort returns roots before their descendants', () => {
  const names = ['start', 'planner', 'doer', 'finish'];
  const conns = [
    { from: 'start',   to: 'planner' },
    { from: 'planner', to: 'doer' },
    { from: 'doer',    to: 'finish' }
  ];
  const result = topoSort(names, conns);
  assert.equal(result[0], 'start');
  assert.ok(result.indexOf('planner') > result.indexOf('start'));
  assert.ok(result.indexOf('doer')    > result.indexOf('planner'));
  assert.ok(result.indexOf('finish')  > result.indexOf('doer'));
});

test('topoSort includes all names even with cycles', () => {
  const names = ['a', 'b', 'c'];
  const conns = [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }];
  const result = topoSort(names, conns);
  assert.equal(result.length, 3);
  assert.ok(result.includes('a'));
  assert.ok(result.includes('b'));
  assert.ok(result.includes('c'));
});

/* ── layoutPositions ──────────────────────────────────────────────────────── */

test('layoutPositions assigns x/y to every name', () => {
  const names = ['start', 'planner', 'doer', 'finish'];
  const conns = [
    { from: 'start',   to: 'planner' },
    { from: 'planner', to: 'doer' },
    { from: 'doer',    to: 'finish' }
  ];
  const pos = layoutPositions(names, conns);
  for (const n of names) {
    assert.ok(n in pos, `missing position for ${n}`);
    assert.equal(typeof pos[n].x, 'number');
    assert.equal(typeof pos[n].y, 'number');
  }
});

test('layoutPositions places start to the left of planner (depth 0 < depth 1)', () => {
  const names = ['start', 'planner'];
  const conns = [{ from: 'start', to: 'planner' }];
  const pos   = layoutPositions(names, conns);
  assert.ok(pos['start'].x < pos['planner'].x);
});

/* ── canvasToLine ─────────────────────────────────────────────────────────── */

test('canvasToLine converts the standard-loop template correctly', () => {
  const m = new CanvasModel();
  m.loadTemplate('standard-loop');
  const { connections, machines, seed } = canvasToLine(m.toJSON());

  // Should have start and finish in connections but not machines
  const names = connections.flatMap(c => [c.from, c.to]);
  assert.ok(names.includes('start'));
  assert.ok(names.includes('finish'));
  assert.ok(!('start'  in machines));
  assert.ok(!('finish' in machines));

  // Should have machine entries for planner, doer and the validator subtype
  assert.ok('planner' in machines);
  assert.ok('doer'    in machines);

  // The validator subtype key (default is 'single-responsibility')
  const validatorName = Object.keys(machines).find(k =>
    VALIDATOR_SUBTYPES.includes(k) || k === 'validator'
  );
  assert.ok(validatorName, 'no validator machine found');

  // Model strings should include provider/model
  for (const [, m] of Object.entries(machines)) {
    assert.ok(m.model.includes('/'), `model "${m.model}" should contain a slash`);
  }

  // Seed comes from the planner node (template fills in a tic-tac-toe spec)
  assert.ok(typeof seed === 'string', 'seed must be a string');
});

test('canvasToLine includes seed from planner node', () => {
  const m  = new CanvasModel();
  const id = m.addNode('planner', 100, 100, { seed: 'build tetris' });
  const { seed } = canvasToLine(m.toJSON());
  assert.equal(seed, 'build tetris');
});

test('canvasToLine uses node.label as the machine name', () => {
  const m         = new CanvasModel();
  const plannerId = m.addNode('planner', 0, 0);
  const id        = m.addNode('doer', 200, 0);
  m.nodes.get(id).label = 'my-doer';
  m.addConnection(plannerId, id, 'not complete');
  const { connections, machines } = canvasToLine(m.toJSON());
  assert.ok('my-doer' in machines, 'machine key should be node.label');
  // The user connection from planner to the renamed doer should use node.label
  assert.ok(connections.some(c => c.from === 'planner' && c.to === 'my-doer'),
    'connection should use node.label as the name');
});

test('canvasToLine never includes start or finish as machines', () => {
  const m = new CanvasModel();
  m.loadTemplate('standard-loop');
  const { machines } = canvasToLine(m.toJSON());
  assert.ok(!('start'  in machines));
  assert.ok(!('finish' in machines));
});

test('canvasToLine connection labels are preserved', () => {
  const m  = new CanvasModel();
  const a  = m.addNode('planner', 0, 0);
  const b  = m.addNode('doer',   200, 0);
  m.addConnection(a, b, 'not complete');
  const { connections } = canvasToLine(m.toJSON());
  const conn = connections.find(c => c.label === 'not complete');
  assert.ok(conn, 'labelled connection not found');
});

/* ── lineToCanvas ─────────────────────────────────────────────────────────── */

test('lineToCanvas creates nodes for unique names in connections, dropping start and finish', () => {
  const lineData = {
    connections: [
      { from: 'start',   to: 'planner' },
      { from: 'planner', to: 'doer',   label: 'not complete' },
      { from: 'planner', to: 'finish', label: 'complete' }
    ],
    machines: {
      planner: { instructions: 'plan it', model: 'anthropic/claude-opus-4-5' },
      doer:    { instructions: 'do it',   model: 'anthropic/claude-opus-4-5' }
    }
  };
  const snap = lineToCanvas(lineData, VALIDATOR_SUBTYPES);
  const types = snap.nodes.map(n => n.type);
  // start and finish are dropped; only machine nodes remain
  assert.ok(!types.includes('start'),  'start must be dropped by lineToCanvas');
  assert.ok(!types.includes('finish'), 'finish must be dropped by lineToCanvas');
  assert.ok(types.includes('planner'), 'planner must be present');
  assert.ok(types.includes('doer'),    'doer must be present');
});

test('lineToCanvas infers validator type from subtype name', () => {
  const lineData = {
    connections: [{ from: 'doer', to: 'security' }],
    machines: {
      doer:     { instructions: '', model: 'anthropic/claude-haiku-3-5' },
      security: { instructions: 'check security', model: 'anthropic/claude-opus-4-5' }
    }
  };
  const snap = lineToCanvas(lineData, VALIDATOR_SUBTYPES);
  const security = snap.nodes.find(n => n.label === 'security');
  assert.ok(security, 'security node not found');
  assert.equal(security.type, 'validator');
  assert.equal(security.subtype, 'security');
});

test('lineToCanvas parses provider/model correctly', () => {
  const lineData = {
    connections: [{ from: 'start', to: 'doer' }],
    machines: {
      doer: { instructions: '', model: 'openai/gpt-4o' }
    }
  };
  const snap = lineToCanvas(lineData, VALIDATOR_SUBTYPES);
  const doer = snap.nodes.find(n => n.label === 'doer');
  assert.equal(doer.provider, 'openai');
  assert.equal(doer.model,    'gpt-4o');
});

test('lineToCanvas restores connection labels for non-start/finish connections', () => {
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
  const labels = snap.connections.map(c => c.label);
  // The planner→doer connection is kept and its label is preserved
  assert.ok(labels.includes('not complete'), 'not complete label must be restored');
  // The start→planner and planner→finish connections are dropped
  assert.ok(!labels.includes('complete'), 'complete (planner→finish) must be dropped by lineToCanvas');
});

test('lineToCanvas restores seed to planner node', () => {
  const lineData = {
    connections: [{ from: 'start', to: 'planner' }],
    machines: { planner: { instructions: '', model: 'anthropic/claude-opus-4-5' } },
    seed: 'build a thing'
  };
  const snap = lineToCanvas(lineData, VALIDATOR_SUBTYPES);
  const planner = snap.nodes.find(n => n.label === 'planner');
  assert.equal(planner.seed, 'build a thing');
});

test('lineToCanvas result is accepted by CanvasModel.fromJSON without throwing', () => {
  const lineData = {
    connections: [
      { from: 'start',     to: 'planner',   label: '' },
      { from: 'planner',   to: 'doer',      label: 'not complete' },
      { from: 'planner',   to: 'finish',    label: 'complete' },
      { from: 'doer',      to: 'validator', label: '' },
      { from: 'validator', to: 'doer',      label: 'not satisfied' },
      { from: 'validator', to: 'planner',   label: 'satisfied' }
    ],
    machines: {
      planner:   { instructions: 'plan it',    model: 'anthropic/claude-opus-4-5' },
      doer:      { instructions: 'do it',      model: 'anthropic/claude-opus-4-5' },
      validator: { instructions: 'validate it',model: 'anthropic/claude-opus-4-5' }
    }
  };
  const snap = lineToCanvas(lineData, VALIDATOR_SUBTYPES);
  const model = new CanvasModel();
  assert.doesNotThrow(() => model.fromJSON(snap));
  // start and finish are dropped; 3 machine nodes remain
  assert.equal(model.nodes.size, 3);
  // start→planner and planner→finish connections are dropped; 4 canvas connections remain
  assert.equal(model.connections.size, 4);
});

/* ── canvasToLine → writeLine → readLine → lineToCanvas round-trip ─────── */

test('save and open round-trip preserves the standard-loop structure', () => {
  const target = tmpDir();
  const lineName = 'test-loop';

  // Build a canvas with the standard loop
  const m = new CanvasModel();
  m.loadTemplate('standard-loop');
  // Add a custom seed to the planner
  for (const node of m.nodes.values()) {
    if (node.type === 'planner') node.seed = 'build something';
  }

  // Save
  const lineData = canvasToLine(m.toJSON());
  writeLine(target, lineName, lineData);

  // Open
  const loaded = readLine(target, lineName);
  assert.equal(loaded.seed, 'build something');

  // Convert back to canvas
  const snap = lineToCanvas(loaded, VALIDATOR_SUBTYPES);
  const m2 = new CanvasModel();
  m2.fromJSON(snap);

  // Template has 3 canvas nodes (planner, doer, validator); start/finish are dropped on open
  assert.equal(m2.nodes.size, 3);
  // Template has 4 canvas connections; start→planner and planner→finish are dropped on open
  assert.equal(m2.connections.size, 4);

  // Find types
  const types = Array.from(m2.nodes.values()).map(n => n.type).sort();
  assert.deepEqual(types, ['doer', 'planner', 'validator']);

  // Connection labels should be preserved (complete is not on canvas; it is auto-added on save)
  const labels = Array.from(m2.connections.values()).map(c => c.label).sort();
  assert.ok(labels.includes('not complete'),  'not complete label must be preserved');
  assert.ok(labels.includes('not satisfied'), 'not satisfied label must be preserved');
  assert.ok(labels.includes('satisfied'),     'satisfied label must be preserved');
});

test('round-trip preserves machine instructions and model', () => {
  const target = tmpDir();
  const m = new CanvasModel();
  m.addNode('start', 0, 0);
  const pid = m.addNode('planner', 200, 0, {
    instructions: 'plan it carefully',
    provider: 'openai',
    model: 'gpt-4o'
  });
  m.addNode('finish', 400, 0);

  writeLine(target, 'rt', canvasToLine(m.toJSON()));
  const loaded = readLine(target, 'rt');
  const snap   = lineToCanvas(loaded, VALIDATOR_SUBTYPES);
  const m2     = new CanvasModel();
  m2.fromJSON(snap);

  const planner = Array.from(m2.nodes.values()).find(n => n.type === 'planner');
  assert.equal(planner.instructions, 'plan it carefully');
  assert.equal(planner.provider, 'openai');
  assert.equal(planner.model, 'gpt-4o');
});

test('round-trip writes seed.md to target root', () => {
  const target = tmpDir();
  const m = new CanvasModel();
  m.addNode('start', 0, 0);
  const pid = m.addNode('planner', 200, 0, { seed: 'my seed content' });
  m.addNode('finish', 400, 0);

  writeLine(target, 'seed-test', canvasToLine(m.toJSON()));

  const seedFile = path.join(target, 'seed.md');
  assert.ok(fs.existsSync(seedFile), 'seed.md should exist in target');
  assert.equal(fs.readFileSync(seedFile, 'utf8'), 'my seed content');
});

/* ── security: validateTarget ───────────────────────────────────────────────────── */

test('validateTarget accepts an absolute path', () => {
  assert.doesNotThrow(() => validateTarget('/tmp/my-project'));
});

test('validateTarget rejects a relative path', () => {
  assert.throws(() => validateTarget('relative/path'), /absolute/);
});

test('validateTarget rejects ../ traversal', () => {
  assert.throws(() => validateTarget('../etc'), /absolute/);
});

test('validateTarget rejects empty string', () => {
  assert.throws(() => validateTarget(''), /absolute/);
});

/* ── security: validateIdentifier ───────────────────────────────────────────── */

test('validateIdentifier accepts plain names', () => {
  for (const name of ['planner', 'doer', 'my-machine', 'machine_1', 'single-responsibility']) {
    assert.doesNotThrow(() => validateIdentifier(name), `should accept ${name}`);
  }
});

test('validateIdentifier rejects path traversal with ..', () => {
  assert.throws(() => validateIdentifier('../etc'), /plain identifier/);
});

test('validateIdentifier rejects names with slashes', () => {
  assert.throws(() => validateIdentifier('a/b'), /plain identifier/);
  assert.throws(() => validateIdentifier('/abs'), /plain identifier/);
});

test('validateIdentifier rejects names with dots', () => {
  assert.throws(() => validateIdentifier('a.b'), /plain identifier/);
});

test('validateIdentifier rejects empty string', () => {
  assert.throws(() => validateIdentifier(''), /plain identifier/);
});

/* ── security: machine names in writeLine ────────────────────────────────────── */

test('writeLine rejects machine names with path traversal', () => {
  const target = tmpDir();
  assert.throws(() => writeLine(target, 'myline', {
    connections: [],
    machines: { '../outside': { instructions: '', model: 'anthropic/claude-opus-4-5' } },
    seed: ''
  }), /plain identifier/);
});

test('writeLine rejects machine names with slashes', () => {
  const target = tmpDir();
  assert.throws(() => writeLine(target, 'myline', {
    connections: [],
    machines: { 'sub/dir': { instructions: '', model: 'anthropic/claude-opus-4-5' } },
    seed: ''
  }), /plain identifier/);
});

/* ── security: DOT label escaping ───────────────────────────────────────────────── */

test('buildDot escapes double quotes in labels so they cannot inject DOT', () => {
  const dot = buildDot([{ from: 'a', to: 'b', label: 'say "hello"' }]);
  // The raw " must be escaped as \" in the DOT output
  assert.ok(dot.includes('\\"'), 'double quote should be escaped');
  // The DOT must not contain an unescaped bare " inside the label value
  // (opening quote of [label="..." is fine, but then the value must not contain bare ")
  const labelValue = dot.match(/\[label="(.*?)"\]/s);
  assert.ok(labelValue, 'label attribute should be present');
  assert.ok(!labelValue[1].match(/(?<!\\)"/), 'unescaped " inside label value would break DOT');
});

test('buildDot / parseDot round-trip preserves labels with double quotes', () => {
  const original = [{ from: 'a', to: 'b', label: 'say "hi" and go' }];
  const dot    = buildDot(original);
  const parsed = parseDot(dot);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].label, 'say "hi" and go');
});

test('buildDot / parseDot round-trip preserves labels with backslashes', () => {
  const original = [{ from: 'a', to: 'b', label: 'path\\to\\thing' }];
  const dot    = buildDot(original);
  const parsed = parseDot(dot);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].label, 'path\\to\\thing');
});

/* ── DEFAULT_LINE_NAME and listLines ────────────────────────────────────────────────────────── */

test('DEFAULT_LINE_NAME is "main"', () => {
  assert.equal(DEFAULT_LINE_NAME, 'main');
});

test('listLines returns empty array when target has no lines', () => {
  const target = tmpDir();
  const lines = listLines(target);
  assert.deepEqual(lines, []);
});

test('listLines returns line names after writeLine calls', () => {
  const target = tmpDir();
  writeLine(target, 'main', { connections: [], machines: {}, seed: '' });
  writeLine(target, 'other', { connections: [], machines: {}, seed: '' });
  const lines = listLines(target).sort();
  assert.deepEqual(lines, ['main', 'other']);
});

test('save with DEFAULT_LINE_NAME and read it back', () => {
  const target = tmpDir();
  const m = new CanvasModel();
  m.addNode('planner', 100, 100, { seed: 'test seed' });
  writeLine(target, DEFAULT_LINE_NAME, canvasToLine(m.toJSON()));
  const loaded = readLine(target, DEFAULT_LINE_NAME);
  assert.equal(loaded.seed, 'test seed');
  const lines = listLines(target);
  assert.ok(lines.includes(DEFAULT_LINE_NAME));
});

/* ── existing assembly line test ───────────────────────────────────────────────────────────── */

test('a saved fan-out line opens again as the same canvas', () => {
  const { writeLine } = require('../server/line.js');
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'f12o-line-'));

  const saved = new CanvasModel();
  saved.loadTemplate('fan-out');
  writeLine(target, 'main', canvasToLine(saved.toJSON()));

  const loaded = readLine(target, 'main');
  const m = new CanvasModel();
  m.fromJSON(lineToCanvas(loaded, VALIDATOR_SUBTYPES));

  const names = (model) => Array.from(model.nodes.values()).map(n => n.label).sort();
  assert.deepEqual(names(m), names(saved));
  const types = (model) => Object.fromEntries(Array.from(model.nodes.values()).map(n => [n.label, n.type]));
  assert.deepEqual(types(m), types(saved));
  // start→planner and planner→finish are implicit on the canvas, so the
  // nine drawn connections come back as nine
  assert.equal(m.connections.size, saved.connections.size);
  assert.match(loaded.seed, /tic-tac-toe/);
  fs.rmSync(target, { recursive: true, force: true });
});

/* ── save-adds-start-finish and open-drops-start-finish (integration) ──────────── */

test('save-adds-start-finish: canvasToLine always adds start→planner and planner→finish', () => {
  const m = new CanvasModel();
  m.addNode('planner');
  const { connections } = canvasToLine(m.toJSON());
  const startConn  = connections.find(c => c.from === 'start'   && c.to === 'planner');
  const finishConn = connections.find(c => c.from === 'planner' && c.to === 'finish');
  assert.ok(startConn,  'start→planner must be auto-added by canvasToLine');
  assert.ok(finishConn, 'planner→finish must be auto-added by canvasToLine');
  assert.equal(finishConn.label, 'complete', 'planner→finish must have label "complete"');
});

test('save-adds-start-finish: auto-connections use the planner label after rename', () => {
  const m = new CanvasModel();
  const pid = m.addNode('planner');
  m.renameNode(pid, 'mastermind');
  const { connections } = canvasToLine(m.toJSON());
  const startConn  = connections.find(c => c.from === 'start');
  const finishConn = connections.find(c => c.to   === 'finish');
  assert.ok(startConn,  'start connection missing');
  assert.ok(finishConn, 'finish connection missing');
  assert.equal(startConn.to,    'mastermind');
  assert.equal(finishConn.from, 'mastermind');
});

test('save-requires-planner: canvasToLine throws when no planner on canvas', () => {
  const m = new CanvasModel();
  m.addNode('doer');
  assert.throws(() => canvasToLine(m.toJSON()), /no planner/);
});

test('open-drops-start-finish: standard-loop save then open yields 3 machine nodes', () => {
  const target = tmpDir();
  const m = new CanvasModel();
  m.loadTemplate('standard-loop');
  writeLine(target, 'main', canvasToLine(m.toJSON()));
  const loaded = readLine(target, 'main');
  const snap = lineToCanvas(loaded, VALIDATOR_SUBTYPES);
  const types = snap.nodes.map(n => n.type);
  assert.ok(!types.includes('start'),  'start must be dropped on open');
  assert.ok(!types.includes('finish'), 'finish must be dropped on open');
  assert.ok(types.includes('planner'),   'planner must be present');
  assert.ok(types.includes('doer'),      'doer must be present');
  assert.ok(types.includes('validator'), 'validator must be present');
  assert.equal(snap.nodes.length, 3);
});

test('inferNodeType knows the fan-out lenses and the decider as validators', () => {
  assert.equal(inferNodeType('testability', VALIDATOR_SUBTYPES), 'validator');
  assert.equal(inferNodeType('decider', VALIDATOR_SUBTYPES), 'validator');
});
