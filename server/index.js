const express = require('express');
const path = require('path');
const { readLine, writeLine, listLines, validateTarget, validateIdentifier } = require('./line.js');
const { mountRoutes: mountFactoryRoutes, stopFactory, factoryStatus } = require('./factory.js');
const { mountRoutes: mountTailRoutes } = require('./tail.js');
const { mountRoutes: mountAuthRoutes } = require('./auth.js');
const { mountRoutes: mountGithubRoutes } = require('./github.js');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
// The page's files change between runs of the factory; make the browser
// check for a fresh copy every time rather than serving a stale canvas.
app.use(express.static(path.join(__dirname, '../public'), { etag: true, setHeaders: res => res.set('Cache-Control', 'no-cache') }));

// GET /api/lines?target=<path> — list lines in a target
app.get('/api/lines', (req, res) => {
  const { target } = req.query;
  if (!target) return res.status(400).json({ error: 'target is required' });
  try {
    validateTarget(target);
    res.json({ lines: listLines(target) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// GET /api/lines/:line?target=<path> — read a line
app.get('/api/lines/:line', (req, res) => {
  const { target } = req.query;
  const { line } = req.params;
  if (!target) return res.status(400).json({ error: 'target is required' });
  try {
    validateTarget(target);
    validateIdentifier(line);
    res.json(readLine(target, line));
  } catch (err) {
    const status = err.message.startsWith('target must') || err.message.startsWith('name must') ? 400 : 500;
    res.status(status).json({ error: err.message });
  }
});

// PUT /api/lines/:line?target=<path> — write a line
app.put('/api/lines/:line', (req, res) => {
  const { target } = req.query;
  const { line } = req.params;
  if (!target) return res.status(400).json({ error: 'target is required' });
  try {
    validateTarget(target);
    validateIdentifier(line);
    writeLine(target, line, req.body);
    res.json({ ok: true });
  } catch (err) {
    const status = err.message.startsWith('target must') || err.message.startsWith('name must') ? 400 : 500;
    res.status(status).json({ error: err.message });
  }
});

mountFactoryRoutes(app);
mountTailRoutes(app);
mountAuthRoutes(app);
mountGithubRoutes(app);

if (require.main === module) {
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`Factory Studio running at http://localhost:${PORT}`);
    console.log(`factory: ${factoryStatus().binary}`);
  });
  // The factory daemon is the studio's: it goes when the studio goes.
  const quit = () => {
    try { stopFactory(); } catch (_err) { /* nothing to stop */ }
    process.exit(0);
  };
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
}

module.exports = app;
