const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const app = require('../server/index.js');

function request(server, path) {
  return new Promise((resolve, reject) => {
    const { address, port } = server.address();
    const req = http.get(`http://${address}:${port}${path}`, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
  });
}

test('GET / returns 200 and serves public/index.html', async (t) => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const { status, body } = await request(server, '/');
    assert.equal(status, 200, 'status should be 200');
    assert.ok(body.includes('Factory Studio'), 'body should contain Factory Studio');
    assert.ok(body.includes('<!DOCTYPE html>'), 'body should be an HTML document');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
