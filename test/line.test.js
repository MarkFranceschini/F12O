const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { readLine, writeLine, listLines, buildDot, parseDot } = require('../server/line.js');
const app = require('../server/index.js');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'line-test-'));
}

// --- DOT round-trip ---------------------------------------------------------

test('buildDot then parseDot round-trips connections without labels', (t) => {
  const conns = [
    { from: 'start', to: 'planner' },
    { from: 'planner', to: 'finish' },
  ];
  const dot = buildDot(conns);
  const parsed = parseDot(dot);
  assert.deepEqual(parsed, conns);
});

test('buildDot then parseDot round-trips connections with labels', (t) => {
  const conns = [
    { from: 'start', to: 'planner' },
    { from: 'planner', to: 'doer', label: 'not complete' },
    { from: 'planner', to: 'finish', label: 'complete' },
    { from: 'doer', to: 'validator' },
    { from: 'validator', to: 'doer', label: 'not satisfied' },
    { from: 'validator', to: 'planner', label: 'satisfied' },
  ];
  const dot = buildDot(conns);
  assert.ok(dot.includes('digraph assembly_line {'), 'should start with digraph header');
  assert.ok(dot.includes('[label="not complete"]'), 'should include label');
  const parsed = parseDot(dot);
  assert.deepEqual(parsed, conns);
});

test('parseDot reads the real careful assembly-line.dot format', (t) => {
  const dot = `digraph assembly_line {
  start -> planner
  planner -> doer        [label="not complete"]
  planner -> finish      [label="complete"]
  doer -> validator
  validator -> doer      [label="not satisfied"]
  validator -> planner   [label="satisfied"]
}`;
  const conns = parseDot(dot);
  assert.equal(conns.length, 6);
  assert.deepEqual(conns[0], { from: 'start', to: 'planner' });
  assert.deepEqual(conns[1], { from: 'planner', to: 'doer', label: 'not complete' });
  assert.deepEqual(conns[4], { from: 'validator', to: 'doer', label: 'not satisfied' });
});

// --- writeLine / readLine round-trip ----------------------------------------

test('writeLine creates the expected file layout', (t) => {
  const target = tmpDir();
  const data = {
    connections: [
      { from: 'start', to: 'planner' },
      { from: 'planner', to: 'doer', label: 'not complete' },
      { from: 'planner', to: 'finish', label: 'complete' },
    ],
    machines: {
      planner: {
        instructions: '# Planner\nWrite the plan.',
        model: 'anthropic/claude-opus-4-7',
      },
    },
  };

  writeLine(target, 'careful', data);

  const base = path.join(target, '.assembly-lines', 'careful');
  assert.ok(fs.existsSync(path.join(base, 'assembly-line.dot')), 'dot file should exist');

  const mDir = path.join(base, 'machines', 'planner');
  assert.ok(fs.existsSync(path.join(mDir, 'AGENTS.md')), 'AGENTS.md should exist');
  assert.ok(fs.existsSync(path.join(mDir, 'machine.json')), 'machine.json should exist');
  assert.ok(fs.existsSync(path.join(mDir, '.gitignore')), '.gitignore should exist');

  const json = JSON.parse(fs.readFileSync(path.join(mDir, 'machine.json'), 'utf8'));
  assert.equal(json.harness, 'pi');
  assert.equal(json.model, 'anthropic/claude-opus-4-7');

  const gitignore = fs.readFileSync(path.join(mDir, '.gitignore'), 'utf8');
  assert.ok(gitignore.includes('*'), '.gitignore should ignore everything by default');
  assert.ok(gitignore.includes('!AGENTS.md'), '.gitignore should allow AGENTS.md');
  assert.ok(gitignore.includes('!machine.json'), '.gitignore should allow machine.json');
  assert.ok(gitignore.includes('!.gitignore'), '.gitignore should allow .gitignore itself');
});

test('writeLine then readLine round-trips data exactly', (t) => {
  const target = tmpDir();
  const data = {
    connections: [
      { from: 'start', to: 'planner' },
      { from: 'planner', to: 'doer', label: 'not complete' },
      { from: 'planner', to: 'finish', label: 'complete' },
      { from: 'doer', to: 'validator' },
      { from: 'validator', to: 'doer', label: 'not satisfied' },
      { from: 'validator', to: 'planner', label: 'satisfied' },
    ],
    machines: {
      planner: {
        instructions: '# Planner\nWrite the plan.',
        model: 'anthropic/claude-opus-4-7',
      },
      doer: {
        instructions: '# Doer\nDo the task.',
        model: 'anthropic/claude-sonnet-4-5',
      },
      validator: {
        instructions: '# Validator\nCheck the work.',
        model: 'openai/gpt-4o',
      },
    },
  };

  writeLine(target, 'careful', data);
  const result = readLine(target, 'careful');

  assert.deepEqual(result.connections, data.connections, 'connections should round-trip');

  for (const [name, machine] of Object.entries(data.machines)) {
    assert.ok(result.machines[name], `machine ${name} should be present`);
    assert.equal(result.machines[name].instructions, machine.instructions,
      `instructions for ${name} should round-trip`);
    assert.equal(result.machines[name].model, machine.model,
      `model for ${name} should round-trip`);
  }
});

test('listLines returns line names in a target', (t) => {
  const target = tmpDir();
  const data = {
    connections: [{ from: 'start', to: 'finish' }],
    machines: {},
  };

  writeLine(target, 'careful', data);
  writeLine(target, 'quick', data);

  const lines = listLines(target).sort();
  assert.deepEqual(lines, ['careful', 'quick']);
});

test('listLines returns empty array when target has no lines', (t) => {
  const target = tmpDir();
  assert.deepEqual(listLines(target), []);
});

test('readLine reads the real tetris-005 careful line', (t) => {
  const target = path.join(
    __dirname,
    '../../../../tetris/tetris-005'
  );
  // Skip if the example doesn't exist in this environment
  if (!fs.existsSync(path.join(target, '.assembly-lines', 'careful', 'assembly-line.dot'))) {
    t.skip('example tetris-005 not available');
    return;
  }

  const result = readLine(target, 'careful');
  assert.ok(result.connections.length > 0, 'should have connections');
  assert.ok(result.machines['planner'], 'should have planner machine');
  assert.ok(result.machines['doer'], 'should have doer machine');
  assert.ok(result.machines['validator'], 'should have validator machine');
  assert.match(result.machines['planner'].model, /^anthropic\/|^openai\//, 'model should have provider prefix');
});

// --- HTTP route tests -------------------------------------------------------

/**
 * Make an HTTP request against the app without binding to a port.
 * Returns a promise that resolves to { status, body }.
 */
function request(method, url, body) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const opts = {
        hostname: '127.0.0.1',
        port,
        path: url,
        method: method.toUpperCase(),
        headers: { 'Content-Type': 'application/json' },
      };
      const req = http.request(opts, (res) => {
        let raw = '';
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          server.close();
          try {
            resolve({ status: res.statusCode, body: JSON.parse(raw) });
          } catch (e) {
            resolve({ status: res.statusCode, body: raw });
          }
        });
      });
      req.on('error', (err) => { server.close(); reject(err); });
      if (body !== undefined) req.write(JSON.stringify(body));
      req.end();
    });
  });
}

test('GET /api/lines returns 400 when target is missing', async () => {
  const { status, body } = await request('GET', '/api/lines');
  assert.equal(status, 400);
  assert.ok(body.error, 'should return error message');
});

test('GET /api/lines/:line returns 400 when target is missing', async () => {
  const { status, body } = await request('GET', '/api/lines/careful');
  assert.equal(status, 400);
  assert.ok(body.error, 'should return error message');
});

test('PUT /api/lines/:line returns 400 when target is missing', async () => {
  const { status, body } = await request('PUT', '/api/lines/careful', { connections: [], machines: {} });
  assert.equal(status, 400);
  assert.ok(body.error, 'should return error message');
});

test('HTTP list/read/write round-trip via API routes', async () => {
  const target = tmpDir();
  const lineData = {
    connections: [
      { from: 'start', to: 'planner' },
      { from: 'planner', to: 'finish', label: 'complete' },
    ],
    machines: {
      planner: {
        instructions: '# Planner\nWrite the plan.',
        model: 'anthropic/claude-opus-4-7',
      },
    },
  };

  // Write via PUT
  const encTarget = encodeURIComponent(target);
  const putRes = await request('PUT', `/api/lines/careful?target=${encTarget}`, lineData);
  assert.equal(putRes.status, 200, 'PUT should succeed');
  assert.deepEqual(putRes.body, { ok: true });

  // Read via GET /api/lines/:line
  const getRes = await request('GET', `/api/lines/careful?target=${encTarget}`);
  assert.equal(getRes.status, 200, 'GET line should succeed');
  assert.deepEqual(getRes.body.connections, lineData.connections, 'connections should round-trip');
  assert.ok(getRes.body.machines.planner, 'planner machine should be present');
  assert.equal(getRes.body.machines.planner.model, lineData.machines.planner.model);

  // List via GET /api/lines
  const listRes = await request('GET', `/api/lines?target=${encTarget}`);
  assert.equal(listRes.status, 200, 'GET list should succeed');
  assert.deepEqual(listRes.body.lines, ['careful'], 'list should contain the written line');
});
