import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schema } from '../src/manifest.js';

const registry = JSON.parse(readFileSync(new URL('../registry/functions.json', import.meta.url), 'utf8'));

test('function ids are unique and valid manifest values', () => {
  const ids = registry.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length);
  const pattern = new RegExp(schema.properties.function.pattern);
  assert.deepEqual(ids.filter((id) => !pattern.test(id)), []);
});

test('a plugin belongs to one function only', () => {
  const plugins = registry.flatMap((f) => [f.plugin, ...(f.duplicates ?? [])]).filter(Boolean);
  assert.deepEqual(plugins.filter((p, i) => plugins.indexOf(p) !== i), []);
});

test('an undecided function lists at least two candidates', () => {
  assert.deepEqual(registry.filter((f) => f.plugin === null && (f.duplicates ?? []).length < 2).map((f) => f.id), []);
});

test('each plugin allowed a dynamic checksum names its hosts and why', () => {
  const dynamic = JSON.parse(readFileSync(new URL('../registry/dynamic-binaries.json', import.meta.url), 'utf8'));
  const hostname = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
  assert.deepEqual(dynamic.filter((d) => !d.plugin || !d.reason || !d.hosts?.length || !d.hosts.every((h) => hostname.test(h))), []);
  assert.equal(new Set(dynamic.map((d) => d.plugin)).size, dynamic.length);
});
