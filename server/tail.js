/**
 * tail.js — tails a record.jsonl file and streams new events over SSE.
 *
 * The file path is:
 *   <target>/.assembly-lines/<line>/runs/<name>/record.jsonl
 *
 * The SSE endpoint is:
 *   GET /api/runs/events?target=<path>&line=<line>&name=<name>
 *
 * Each JSON object on a line of record.jsonl is sent as a `data:` SSE event.
 * The tail polls every 100 ms for new content, which is reliable across
 * platforms and test environments.
 */

const fs = require('fs');
const path = require('path');
const { validateTarget, validateIdentifier } = require('./factory.js');

/**
 * Build the path to a run's record.jsonl.
 */
function recordPath(target, line, name) {
  return path.join(target, '.assembly-lines', line, 'runs', name, 'record.jsonl');
}

/**
 * Tail `filePath`, calling `onEvent(parsedObject)` for every new JSON line.
 * Existing content is delivered immediately on start.
 * New content appended after start is delivered within ~100 ms.
 *
 * Returns a cleanup function; call it to stop tailing.
 */
function tailJsonl(filePath, onEvent) {
  let offset = 0;
  let pending = '';
  let closed = false;

  function readNew() {
    if (closed) return;
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      // file does not exist yet
      return;
    }
    if (stat.size <= offset) return;

    const fd = fs.openSync(filePath, 'r');
    const len = stat.size - offset;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, offset);
    fs.closeSync(fd);
    offset = stat.size;

    pending += buf.toString('utf8');
    const lines = pending.split('\n');
    // Keep the last (possibly incomplete) segment
    pending = lines.pop();

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let event;
      try {
        event = JSON.parse(trimmed);
      } catch {
        event = { raw: trimmed };
      }
      onEvent(event);
    }
  }

  // Deliver any existing content right away
  readNew();

  // Poll for new content every 100 ms
  const interval = setInterval(readNew, 100);

  return () => {
    closed = true;
    clearInterval(interval);
  };
}

/**
 * Mount the SSE route onto an Express app.
 */
function mountRoutes(app) {
  // GET /api/runs/events?target=<path>&line=<line>&name=<name>
  app.get('/api/runs/events', (req, res) => {
    const { target, line, name } = req.query;
    if (!target) return res.status(400).json({ error: 'target is required' });
    if (!line) return res.status(400).json({ error: 'line is required' });
    if (!name) return res.status(400).json({ error: 'name is required' });

    let safeTarget, safeLine, safeName;
    try {
      safeTarget = validateTarget(target);
      safeLine = validateIdentifier(line, 'line');
      safeName = validateIdentifier(name, 'name');
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }

    const filePath = recordPath(safeTarget, safeLine, safeName);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    res.flushHeaders();

    const cleanup = tailJsonl(filePath, (event) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    });

    req.on('close', cleanup);
  });
}

module.exports = { tailJsonl, recordPath, mountRoutes };
