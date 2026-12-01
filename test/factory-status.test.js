'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { formatFactoryStatus } = require('../public/factory-status.js');

test('a stopped factory shows as stopped', () => {
  assert.deepStrictEqual(formatFactoryStatus({ running: false }), { text: 'factory: stopped', className: 'factory-status off' });
});

test('an idle factory shows as idle', () => {
  assert.deepStrictEqual(formatFactoryStatus({ running: true, run: null, machines: [] }), { text: 'factory: idle', className: 'factory-status on' });
});

test('a busy factory names the run and the machines at work', () => {
  const fmt = formatFactoryStatus({ running: true, run: 'tetris', machines: ['reviewer_1', 'reviewer_2'] });
  assert.strictEqual(fmt.text, 'factory: running tetris (reviewer_1, reviewer_2)');
  assert.strictEqual(fmt.className, 'factory-status busy');
});

test('an idle factory says how the last run ended', () => {
  const idle = { running: true, run: null, machines: [] };
  assert.strictEqual(formatFactoryStatus(idle, { name: 'test', state: 'finished' }).text, 'factory: idle · test finished ✓');
  assert.strictEqual(formatFactoryStatus(idle, { name: 'test', state: 'failed' }).text, 'factory: idle · test failed ✕');
  assert.strictEqual(formatFactoryStatus(idle, { name: 'test', state: 'failed' }).className, 'factory-status off');
  assert.strictEqual(formatFactoryStatus(idle, { name: 'test', state: 'stopped' }).text, 'factory: idle · test stopped');
});

test('a busy factory ignores the last run', () => {
  const fmt = formatFactoryStatus({ running: true, run: 'again', machines: ['doer'] }, { name: 'test', state: 'finished' });
  assert.strictEqual(fmt.text, 'factory: running again (doer)');
});
