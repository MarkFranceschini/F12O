'use strict';
/**
 * Tests for the pure helpers in public/logs-ui.js:
 *   makeLogsState, processLogEvent, summariseMachines, summariseTokens
 */

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { makeLogsState, processLogEvent, summariseMachines, summariseTokens } = require('../public/logs-ui.js');

/* ── makeLogsState ─────────────────────────────────────────────────────── */

test('makeLogsState returns empty machines and null runState', () => {
  const s = makeLogsState();
  assert.deepEqual(s.machines, {});
  assert.equal(s.runState, null);
});

/* ── processLogEvent — kind:line ───────────────────────────────────────── */

test('processLogEvent line event appends text to machine', () => {
  const s0 = makeLogsState();
  const s1 = processLogEvent(s0, { kind: 'line', machine: 'planner', text: 'planning...' });
  assert.deepEqual(s1.machines.planner.lines, ['planning...']);
});

test('processLogEvent line event creates machine entry if absent', () => {
  const s0 = makeLogsState();
  const s1 = processLogEvent(s0, { kind: 'line', machine: 'doer', text: 'working' });
  assert.ok(s1.machines.doer);
  assert.equal(s1.machines.doer.running, false);
});

test('processLogEvent line events accumulate in order', () => {
  let s = makeLogsState();
  s = processLogEvent(s, { kind: 'line', machine: 'doer', text: 'line1' });
  s = processLogEvent(s, { kind: 'line', machine: 'doer', text: 'line2' });
  assert.deepEqual(s.machines.doer.lines, ['line1', 'line2']);
});

test('processLogEvent line event with missing machine field is ignored', () => {
  const s0 = makeLogsState();
  const s1 = processLogEvent(s0, { kind: 'line', text: 'oops' });
  assert.deepEqual(Object.keys(s1.machines), []);
});

/* ── processLogEvent — kind:machine ────────────────────────────────────── */

test('processLogEvent machine started sets running=true', () => {
  const s0 = makeLogsState();
  const s1 = processLogEvent(s0, { kind: 'machine', name: 'doer', state: 'started' });
  assert.equal(s1.machines.doer.running, true);
});

test('processLogEvent machine finished sets running=false', () => {
  let s = makeLogsState();
  s = processLogEvent(s, { kind: 'machine', name: 'doer', state: 'started' });
  s = processLogEvent(s, { kind: 'machine', name: 'doer', state: 'finished' });
  assert.equal(s.machines.doer.running, false);
});

test('processLogEvent machine event preserves existing lines', () => {
  let s = makeLogsState();
  s = processLogEvent(s, { kind: 'line',    machine: 'doer', text: 'hello' });
  s = processLogEvent(s, { kind: 'machine', name: 'doer',    state: 'started' });
  assert.deepEqual(s.machines.doer.lines, ['hello']);
  assert.equal(s.machines.doer.running, true);
});

test('processLogEvent machine event with missing name is ignored', () => {
  const s0 = makeLogsState();
  const s1 = processLogEvent(s0, { kind: 'machine', state: 'started' });
  assert.deepEqual(Object.keys(s1.machines), []);
});

/* ── processLogEvent — kind:run ────────────────────────────────────────── */

test('processLogEvent run event updates runState', () => {
  const s0 = makeLogsState();
  const s1 = processLogEvent(s0, { kind: 'run', name: 'run1', state: 'started' });
  assert.equal(s1.runState, 'started');
});

test('processLogEvent run finished state', () => {
  let s = makeLogsState();
  s = processLogEvent(s, { kind: 'run', state: 'started' });
  s = processLogEvent(s, { kind: 'run', state: 'finished' });
  assert.equal(s.runState, 'finished');
});

test('processLogEvent run event preserves machine state', () => {
  let s = makeLogsState();
  s = processLogEvent(s, { kind: 'line', machine: 'planner', text: 'x' });
  s = processLogEvent(s, { kind: 'run',  state: 'started' });
  assert.deepEqual(s.machines.planner.lines, ['x']);
});

/* ── processLogEvent — kind:message ────────────────────────────────────── */

test('processLogEvent message event prefixes text with [msg]', () => {
  const s0 = makeLogsState();
  const s1 = processLogEvent(s0, { kind: 'message', machine: 'doer', text: 'hello?' });
  assert.deepEqual(s1.machines.doer.lines, ['[msg] hello?']);
});

/* ── processLogEvent — unknown kind ────────────────────────────────────── */

test('processLogEvent ignores unknown event kinds', () => {
  const s0 = makeLogsState();
  const s1 = processLogEvent(s0, { kind: 'unknown', machine: 'doer', text: 'x' });
  assert.deepEqual(s1, s0);
});

test('processLogEvent ignores null/undefined events', () => {
  const s0 = makeLogsState();
  assert.deepEqual(processLogEvent(s0, null),      s0);
  assert.deepEqual(processLogEvent(s0, undefined), s0);
});

/* ── processLogEvent — immutability ────────────────────────────────────── */

test('processLogEvent does not mutate input state', () => {
  const s0 = makeLogsState();
  const original = JSON.stringify(s0);
  processLogEvent(s0, { kind: 'line', machine: 'doer', text: 'hi' });
  assert.equal(JSON.stringify(s0), original);
});

/* ── summariseMachines ─────────────────────────────────────────────────── */

test('summariseMachines returns empty array for empty state', () => {
  const s = makeLogsState();
  assert.deepEqual(summariseMachines(s), []);
});

test('summariseMachines returns machines sorted by name', () => {
  let s = makeLogsState();
  s = processLogEvent(s, { kind: 'line', machine: 'validator', text: 'v' });
  s = processLogEvent(s, { kind: 'line', machine: 'doer',      text: 'd' });
  s = processLogEvent(s, { kind: 'line', machine: 'planner',   text: 'p' });
  const names = summariseMachines(s).map(m => m.name);
  assert.deepEqual(names, ['doer', 'planner', 'validator']);
});

test('summariseMachines includes running flag and lines', () => {
  let s = makeLogsState();
  s = processLogEvent(s, { kind: 'machine', name: 'doer', state: 'started' });
  s = processLogEvent(s, { kind: 'line',    machine: 'doer', text: 'working' });
  const [entry] = summariseMachines(s);
  assert.equal(entry.name,    'doer');
  assert.equal(entry.running, true);
  assert.deepEqual(entry.lines, ['working']);
});

/* ── processLogEvent — kind:usage ──────────────────────────────────────── */

test('processLogEvent usage event accumulates tokens per machine', () => {
  let s = makeLogsState();
  s = processLogEvent(s, { kind: 'usage', machine: 'doer', provider: 'anthropic', in: 100, out: 50 });
  s = processLogEvent(s, { kind: 'usage', machine: 'doer', provider: 'anthropic', in: 200, out: 80 });
  assert.equal(s.tokens.byMachine.doer.in,  300);
  assert.equal(s.tokens.byMachine.doer.out, 130);
});

test('processLogEvent usage event accumulates tokens per provider', () => {
  let s = makeLogsState();
  s = processLogEvent(s, { kind: 'usage', machine: 'planner', provider: 'anthropic', in: 100, out: 40 });
  s = processLogEvent(s, { kind: 'usage', machine: 'doer',    provider: 'openai',    in: 200, out: 60 });
  assert.equal(s.tokens.byProvider.anthropic.in,  100);
  assert.equal(s.tokens.byProvider.anthropic.out,  40);
  assert.equal(s.tokens.byProvider.openai.in,     200);
  assert.equal(s.tokens.byProvider.openai.out,     60);
});

test('processLogEvent usage event accumulates overall totals', () => {
  let s = makeLogsState();
  s = processLogEvent(s, { kind: 'usage', machine: 'planner', provider: 'anthropic', in: 100, out: 40 });
  s = processLogEvent(s, { kind: 'usage', machine: 'doer',    provider: 'openai',    in: 200, out: 60 });
  assert.equal(s.tokens.total.in,  300);
  assert.equal(s.tokens.total.out, 100);
});

test('processLogEvent usage event updates machine tokensIn and tokensOut', () => {
  let s = makeLogsState();
  s = processLogEvent(s, { kind: 'usage', machine: 'doer', provider: 'anthropic', in: 50, out: 25 });
  const [m] = summariseMachines(s);
  assert.equal(m.name,       'doer');
  assert.equal(m.tokensIn,   50);
  assert.equal(m.tokensOut,  25);
});

test('processLogEvent usage event with zero tokens is ignored', () => {
  const s0 = makeLogsState();
  const s1 = processLogEvent(s0, { kind: 'usage', machine: 'doer', provider: 'anthropic', in: 0, out: 0 });
  assert.deepEqual(s1.tokens.total, { in: 0, out: 0 });
  assert.deepEqual(Object.keys(s1.tokens.byMachine), []);
});

test('processLogEvent usage does not mutate input state', () => {
  const s0 = makeLogsState();
  const original = JSON.stringify(s0);
  processLogEvent(s0, { kind: 'usage', machine: 'doer', provider: 'anthropic', in: 10, out: 5 });
  assert.equal(JSON.stringify(s0), original);
});

/* ── summariseTokens ───────────────────────────────────────────────────── */

test('summariseTokens returns empty totals for fresh state', () => {
  const s = makeLogsState();
  const tok = summariseTokens(s);
  assert.deepEqual(tok.total,      { in: 0, out: 0 });
  assert.deepEqual(tok.byMachine,  {});
  assert.deepEqual(tok.byProvider, {});
});

test('summariseTokens reflects accumulated usage', () => {
  let s = makeLogsState();
  s = processLogEvent(s, { kind: 'usage', machine: 'planner', provider: 'anthropic', in: 300, out: 100 });
  s = processLogEvent(s, { kind: 'usage', machine: 'doer',    provider: 'openai',    in: 400, out: 200 });
  const tok = summariseTokens(s);
  assert.equal(tok.total.in,              700);
  assert.equal(tok.total.out,             300);
  assert.equal(tok.byProvider.anthropic.in,  300);
  assert.equal(tok.byProvider.openai.out,    200);
  assert.equal(tok.byMachine.planner.in,     300);
  assert.equal(tok.byMachine.doer.out,       200);
});

test('summariseTokens multiple providers tracked separately', () => {
  let s = makeLogsState();
  s = processLogEvent(s, { kind: 'usage', machine: 'doer',    provider: 'anthropic', in: 50,  out: 20 });
  s = processLogEvent(s, { kind: 'usage', machine: 'planner', provider: 'anthropic', in: 50,  out: 10 });
  s = processLogEvent(s, { kind: 'usage', machine: 'doer',    provider: 'openai',    in: 100, out: 30 });
  const tok = summariseTokens(s);
  assert.equal(tok.byProvider.anthropic.in,  100);
  assert.equal(tok.byProvider.anthropic.out,  30);
  assert.equal(tok.byProvider.openai.in,     100);
  assert.equal(tok.byProvider.openai.out,     30);
});

/* ── describeRunEnd ────────────────────────────────────────────────────── */
const { describeRunEnd } = require('../public/logs-ui.js');

test('describeRunEnd is null before a run and while it runs', () => {
  assert.equal(describeRunEnd(makeLogsState()), null);
  const s = processLogEvent(makeLogsState(), { kind: 'run', name: 'test', state: 'started' });
  assert.equal(describeRunEnd(s), null);
});

test('describeRunEnd says a finished run is done, by name', () => {
  let s = processLogEvent(makeLogsState(), { kind: 'run', name: 'test', state: 'started' });
  s = processLogEvent(s, { kind: 'run', name: 'test', state: 'finished' });
  const end = describeRunEnd(s);
  assert.match(end.text, /"test" finished/);
  assert.equal(end.className, 'logs-banner done');
});

test('describeRunEnd shows the failure reason from the record', () => {
  const s = processLogEvent(makeLogsState(), { kind: 'run', name: 'test', state: 'failed', error: 'a task hit its limit' });
  const end = describeRunEnd(s);
  assert.match(end.text, /failed/);
  assert.equal(end.detail, 'a task hit its limit');
  assert.equal(end.className, 'logs-banner failed');
});

test('describeRunEnd says a stopped run can be carried on', () => {
  const s = processLogEvent(makeLogsState(), { kind: 'run', name: 'test', state: 'stopped' });
  assert.equal(describeRunEnd(s).className, 'logs-banner stopped');
});
