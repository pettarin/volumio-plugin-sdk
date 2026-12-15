import { test } from 'node:test';
import assert from 'node:assert/strict';
import { g5, LIMITS, pendingNote } from '../src/g5.js';

const clean = { restarts: 0, stopSeconds: 1, leftovers: [], startedOffline: true };
const rules = (findings) => findings.map((f) => `${f.rule} ${f.severity}`);

test('a plugin that stops in time, leaves nothing and starts offline passes', () => {
  assert.deepEqual(g5(clean), []);
});

test('a backend restart fails, unless the hello example restarted it as often', () => {
  assert.deepEqual(rules(g5({ ...clean, restarts: 1 })), ['G5.crash error']);
  assert.deepEqual(g5({ ...clean, restarts: 1 }, { baseline: { ...clean, restarts: 1 } }), []);
});

test('a slow stop, or none, fails', () => {
  assert.deepEqual(rules(g5({ ...clean, stopSeconds: LIMITS.stop + 1 })), ['G5.stop error']);
  assert.deepEqual(rules(g5({ ...clean, stopSeconds: undefined })), ['G5.stop error']);
});

test('processes left running are reported, but not those the hello example leaves too', () => {
  const faults = { ...clean, leftovers: ['sleep 600', '/usr/bin/some-backend-helper'] };
  const findings = g5(faults, { baseline: { ...clean, leftovers: ['/usr/bin/some-backend-helper'] } });
  assert.deepEqual(findings.map((f) => f.message), ['still running after the plugin stopped: sleep 600']);
});

test('a plugin that does not start with the network cut fails; one never tried does not', () => {
  assert.deepEqual(rules(g5({ ...clean, startedOffline: false })), ['G5.offline error']);
  assert.deepEqual(g5({ ...clean, startedOffline: undefined }), []);
});

test('a run that broke is reported once, without a stop finding of its own', () => {
  assert.deepEqual(rules(g5({ restarts: 0, leftovers: [], broken: 'socket closed' })), ['G5.crash error']);
});

test('a plugin that never started is judged for crashes only', () => {
  assert.deepEqual(rules(g5({ restarts: 1, leftovers: [], started: false })), ['G5.crash error']);
  assert.deepEqual(g5({ restarts: 0, leftovers: [], started: false }), []);
});

test('every finding is an error', () => {
  const findings = g5({ restarts: 1, stopSeconds: LIMITS.stop + 1, leftovers: ['sleep 600'], startedOffline: false });
  assert.deepEqual(rules(findings), ['G5.crash error', 'G5.stop error', 'G5.leftover error', 'G5.offline error']);
});

test('a slow stop names the systemd jobs pending then, and those pending before the start', () => {
  const jobs = { beforeStart: ['bluetooth.service restart'], stop: ['bluetooth.service restart', 'volumio-flightmode.service start'] };
  const [finding] = g5({ ...clean, stopSeconds: 17, jobs });
  assert.equal(finding.message, `it took 17 s to stop, more than ${LIMITS.stop}\npending systemd jobs: bluetooth.service restart, volumio-flightmode.service start (before the plugin started: bluetooth.service restart)`);
});

test('a stop that never ends and a start offline that never ends name their pending jobs', () => {
  const jobs = { stop: ['bluealsa.service restart'], offline: ['bluetooth.service restart'] };
  const messages = g5({ ...clean, stopSeconds: undefined, startedOffline: false, jobs }).map((f) => f.message);
  assert.deepEqual(messages, [
    'it did not stop\npending systemd jobs: bluealsa.service restart',
    `with the network cut it did not start within ${LIMITS.start} s\npending systemd jobs: bluetooth.service restart`,
  ]);
});

test('with no pending job the message is as before, and its first line stays the same for a second run', () => {
  const [plain] = g5({ ...clean, stopSeconds: 17 });
  const [none] = g5({ ...clean, stopSeconds: 17, jobs: { beforeStart: [], stop: [] } });
  const [some] = g5({ ...clean, stopSeconds: 17, jobs: { stop: ['bluetooth.service restart'] } });
  assert.equal(plain.message, `it took 17 s to stop, more than ${LIMITS.stop}`);
  assert.equal(none.message, plain.message);
  assert.equal(some.message.split('\n')[0], plain.message);
});

test('the jobs before the start are named even when none is pending after', () => {
  assert.equal(pendingNote([], ['bluetooth.service restart']), '\npending systemd jobs: none (before the plugin started: bluetooth.service restart)');
  assert.equal(pendingNote(), '');
});
