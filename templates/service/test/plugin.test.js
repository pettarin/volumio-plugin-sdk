'use strict';

// Runs the plugin as Volumio does, with a fake Volumio around it: `npm test`.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const libQ = require('kew');
const Plugin = require('..');
const { fakeVolumio, isKew } = require('./volumio');

const withFakeSystemctl = (plugin) => {
  const calls = [];
  plugin.systemctl = (verb) => {
    calls.push(verb);
    return libQ.resolve();
  };
  return calls;
};

test('every lifecycle method returns a kew promise', () => {
  const plugin = new Plugin(fakeVolumio().context);
  withFakeSystemctl(plugin);
  for (const method of ['onVolumioStart', 'onStart', 'onStop']) assert.ok(isKew(plugin[method]()), method);
});

test('start writes the message for the service and starts it, stop stops it', async () => {
  const plugin = new Plugin(fakeVolumio().context);
  const calls = withFakeSystemctl(plugin);
  plugin.onVolumioStart();
  await plugin.onStart();
  assert.equal(fs.readFileSync(plugin.configFile('message'), 'utf8'), 'Hello from Volumio\n');
  await plugin.onStop();
  assert.deepEqual(calls, ['start', 'stop']);
});

test('the settings page shows the saved message, and Save writes a new one and restarts the service', async () => {
  const volumio = fakeVolumio();
  const plugin = new Plugin(volumio.context);
  const calls = withFakeSystemctl(plugin);
  plugin.onVolumioStart();
  await plugin.onStart();
  assert.equal((await plugin.getUIConfig()).sections[0].content[0].value, 'Hello from Volumio');

  const saved = plugin.saveSettings({ message: 'Ciao' });
  assert.ok(isKew(saved));
  await saved;
  assert.equal(plugin.config.get('message'), 'Ciao');
  assert.equal(fs.readFileSync(plugin.configFile('message'), 'utf8'), 'Ciao\n');
  assert.deepEqual(calls, ['start', 'restart']);
  assert.equal(volumio.toasts[0].type, 'success');
});
