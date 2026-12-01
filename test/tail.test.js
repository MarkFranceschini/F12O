/**
 * Tests for server/tail.js and the GET /api/runs/events SSE endpoint.
 *
 * The tailJsonl function is tested directly (no network) and the HTTP route
 * is tested by appending lines to a real file and reading them from the SSE
 * stream.
 *
 * ALLOWED_TARGET_ROOT is set to the real tmpdir so test directories pass
 * the path security check.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

// ---- environment setup ------------------------------------------------------

before(() => {
  process.env.ALLOWED_TARGET_ROOT = fs.realpathSync(os.tmpdir());
});

after(() => {
  delete process.env.ALLOWED_TARGET_ROOT;
});

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tail-test-'));
}

function makeRecordFile(target, line, name) {
  const dir = path.join(target, '.assembly-lines', line, 'runs', name);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'record.jsonl');
}

// ---- unit tests for tailJsonl -----------------------------------------------

test('tailJsonl delivers existing lines immediately', () => {
  const { tailJsonl } = require('../server/tail.js');
  const target = tmpDir();
  const recordFile = makeRecordFile(target, 'careful', 'run1');

  const events = [
    { type: 'text', machine: 'planner', text: 'planning' },
    { type: 'usage', machine: 'planner', tokens: 100 },
  ];
  fs.writeFileSync(recordFile, events.map(e => JSON.stringify(e)).join('\n') + '\n');

  const received = [];
  const stop = tailJsonl(recordFile, (evt) => received.push(evt));
  stop();

  assert.equal(received.length, 2);
  assert.deepEqual(received[0], events[0]);
  assert.deepEqual(received[1], events[1]);
});

test('tailJsonl delivers nothing when file does not exist yet', () => {
  const { tailJsonl } = require('../server/tail.js');
  const recordFile = path.join(tmpDir(), 'missing', 'record.jsonl');

  const received = [];
  const stop = tailJsonl(recordFile, (evt) => received.push(evt));
  stop();

  assert.equal(received.length, 0);
});

test('tailJsonl picks up lines appended after start', async () => {
  const { tailJsonl } = require('../server/tail.js');
  const target = tmpDir();
  const recordFile = makeRecordFile(target, 'careful', 'run2');

  // Start with an empty file
  fs.writeFileSync(recordFile, '');

  const received = [];
  const stop = tailJsonl(recordFile, (evt) => received.push(evt));

  // Append two lines after a short delay
  await new Promise(resolve => setTimeout(resolve, 50));
  fs.appendFileSync(recordFile, JSON.stringify({ type: 'text', machine: 'doer', text: 'working' }) + '\n');
  fs.appendFileSync(recordFile, JSON.stringify({ type: 'done', machine: 'doer' }) + '\n');

  // Wait for the poller to pick them up (poll interval is 100 ms)
  await new Promise(resolve => setTimeout(resolve, 300));
  stop();

  assert.equal(received.length, 2, 'should receive both appended lines');
  assert.equal(received[0].machine, 'doer');
  assert.equal(received[0].text, 'working');
  assert.equal(received[1].type, 'done');
});

test('tailJsonl delivers pre-existing lines then picks up new ones', async () => {
  const { tailJsonl } = require('../server/tail.js');
  const target = tmpDir();
  const recordFile = makeRecordFile(target, 'careful', 'run3');

  fs.writeFileSync(recordFile, JSON.stringify({ type: 'text', machine: 'planner', text: 'first' }) + '\n');

  const received = [];
  const stop = tailJsonl(recordFile, (evt) => received.push(evt));

  // Should have the first line immediately
  assert.equal(received.length, 1);
  assert.equal(received[0].text, 'first');

  // Append a second line
  await new Promise(resolve => setTimeout(resolve, 50));
  fs.appendFileSync(recordFile, JSON.stringify({ type: 'text', machine: 'doer', text: 'second' }) + '\n');

  await new Promise(resolve => setTimeout(resolve, 300));
  stop();

  assert.equal(received.length, 2);
  assert.equal(received[1].text, 'second');
});

test('recordPath builds the expected path', () => {
  const { recordPath } = require('../server/tail.js');
  const result = recordPath('/my/target', 'careful', 'run-1');
  assert.equal(result, '/my/target/.assembly-lines/careful/runs/run-1/record.jsonl');
});

// ---- HTTP / SSE route tests -------------------------------------------------

/**
 * Subscribe to the SSE endpoint and collect events until `count` are received
 * or `timeoutMs` elapses, then close the connection and resolve with what was
 * collected.
 */
function collectSseEvents(port, query, count, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const params = new URLSearchParams(query);
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: `/api/runs/events?${params}`,
      method: 'GET',
    });

    const received = [];
    let raw = '';
    let timer;

    function finish() {
      clearTimeout(timer);
      req.destroy();
      resolve(received);
    }

    timer = setTimeout(finish, timeoutMs);

    req.on('response', (res) => {
      res.on('data', (chunk) => {
        raw += chunk.toString();
        const parts = raw.split('\n\n');
        raw = parts.pop(); // keep incomplete trailing segment
        for (const part of parts) {
          for (const messageLine of part.split('\n')) {
            if (messageLine.startsWith('data: ')) {
              try {
                received.push(JSON.parse(messageLine.slice(6)));
              } catch { /* skip malformed */ }
            }
          }
        }
        if (received.length >= count) finish();
      });
      res.on('error', reject);
    });

    req.on('error', reject);
    req.end();
  });
}

test('GET /api/runs/events streams pre-existing lines as SSE', async () => {
  const target = tmpDir();
  const recordFile = makeRecordFile(target, 'careful', 'run4');
  fs.writeFileSync(
    recordFile,
    JSON.stringify({ type: 'text', machine: 'planner', text: 'planning' }) + '\n' +
    JSON.stringify({ type: 'usage', machine: 'planner', tokens: 42 }) + '\n',
  );

  const app = require('../server/index.js');
  const server = http.createServer(app);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const events = await collectSseEvents(port, { target, line: 'careful', name: 'run4' }, 2);
    assert.equal(events.length, 2);
    assert.equal(events[0].machine, 'planner');
    assert.equal(events[0].text, 'planning');
    assert.equal(events[1].tokens, 42);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GET /api/runs/events picks up lines appended after subscribe', async () => {
  const target = tmpDir();
  const recordFile = makeRecordFile(target, 'careful', 'run5');
  fs.writeFileSync(recordFile, '');

  const app = require('../server/index.js');
  const server = http.createServer(app);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const eventsPromise = collectSseEvents(port, { target, line: 'careful', name: 'run5' }, 2);

    // Give the SSE connection time to establish before writing
    await new Promise((resolve) => setTimeout(resolve, 150));
    fs.appendFileSync(recordFile, JSON.stringify({ type: 'text', machine: 'doer', text: 'line-a' }) + '\n');
    fs.appendFileSync(recordFile, JSON.stringify({ type: 'done', machine: 'doer' }) + '\n');

    const events = await eventsPromise;
    assert.equal(events.length, 2);
    assert.equal(events[0].text, 'line-a');
    assert.equal(events[1].type, 'done');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GET /api/runs/events returns 400 when target is missing', async () => {
  const app = require('../server/index.js');
  const server = http.createServer(app);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const res = await new Promise((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/api/runs/events?line=careful&name=run1', method: 'GET' },
        (res) => {
          let raw = '';
          res.on('data', (c) => { raw += c; });
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
        },
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(res.status, 400);
    assert.ok(res.body.error);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GET /api/runs/events returns 400 when line is missing', async () => {
  const target = tmpDir();
  const app = require('../server/index.js');
  const server = http.createServer(app);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const res = await new Promise((resolve, reject) => {
      const params = new URLSearchParams({ target, name: 'run1' });
      const req = http.request(
        { hostname: '127.0.0.1', port, path: `/api/runs/events?${params}`, method: 'GET' },
        (res) => {
          let raw = '';
          res.on('data', (c) => { raw += c; });
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
        },
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(res.status, 400);
    assert.ok(res.body.error);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GET /api/runs/events returns 400 when name is missing', async () => {
  const target = tmpDir();
  const app = require('../server/index.js');
  const server = http.createServer(app);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const res = await new Promise((resolve, reject) => {
      const params = new URLSearchParams({ target, line: 'careful' });
      const req = http.request(
        { hostname: '127.0.0.1', port, path: `/api/runs/events?${params}`, method: 'GET' },
        (res) => {
          let raw = '';
          res.on('data', (c) => { raw += c; });
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
        },
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(res.status, 400);
    assert.ok(res.body.error);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GET /api/runs/events returns 400 for target outside allowed root', async () => {
  const app = require('../server/index.js');
  const server = http.createServer(app);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const params = new URLSearchParams({ target: '/etc', line: 'careful', name: 'run1' });
    const res = await new Promise((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port, path: `/api/runs/events?${params}`, method: 'GET' },
        (res) => {
          let raw = '';
          res.on('data', (c) => { raw += c; });
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
        },
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(res.status, 400);
    assert.ok(res.body.error);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GET /api/runs/events sets correct SSE headers', async () => {
  const target = tmpDir();
  const recordFile = makeRecordFile(target, 'careful', 'run6');
  fs.writeFileSync(recordFile, JSON.stringify({ type: 'text', text: 'hi' }) + '\n');

  const app = require('../server/index.js');
  const server = http.createServer(app);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const headers = await new Promise((resolve, reject) => {
      const params = new URLSearchParams({ target, line: 'careful', name: 'run6' });
      const req = http.request(
        { hostname: '127.0.0.1', port, path: `/api/runs/events?${params}`, method: 'GET' },
        (res) => { req.destroy(); resolve(res.headers); },
      );
      req.on('error', () => {}); // ignore destroy error
      req.end();
    });
    assert.equal(headers['content-type'], 'text/event-stream');
    assert.equal(headers['cache-control'], 'no-cache');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
