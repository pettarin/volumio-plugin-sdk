import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const script = new URL('../scripts/changed-plugins.sh', import.meta.url).pathname;
const git = (cwd, ...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).stdout.trim();
const write = (root, file, content) => {
  mkdirSync(join(root, file, '..'), { recursive: true });
  const [folder, name] = file.split('/');
  const id = name === 'volumio-plugin.json' ? { id: folder } : name === 'package.json' ? { name: folder } : {};
  writeFileSync(join(root, file), content ?? JSON.stringify(id));
};
const commit = (repo, message) => {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', message);
  return git(repo, 'rev-parse', 'HEAD');
};
const sources = () => {
  const repo = mkdtempSync(join(tmpdir(), 'sources-'));
  git(repo, 'init', '-q', '-b', 'master');
  write(repo, 'README.md');
  write(repo, 'spotify/package.json', JSON.stringify({ name: 'spop' }));
  return { repo, base: commit(repo, 'base') };
};
const changed = (cwd, ...args) => spawnSync('bash', [script, ...args], { cwd, encoding: 'utf8' });

test('lists the plugin folders a change touches, or every plugin folder', () => {
  const repo = mkdtempSync(join(tmpdir(), 'sources-'));
  git(repo, 'init', '-q', '-b', 'master');
  for (const file of ['edited/package.json', 'removed/package.json', 'untouched/package.json', 'moved/package.json', 'docs/notes.md', 'README.md']) write(repo, file);
  write(repo, 'moved/lib.js', 'module.exports = 42;');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');

  write(repo, 'edited/index.js', 'x');
  write(repo, 'added/package.json');
  write(repo, 'docs/notes.md', 'changed');
  write(repo, 'README.md', 'changed');
  rmSync(join(repo, 'removed'), { recursive: true });
  renameSync(join(repo, 'moved/lib.js'), join(repo, 'docs/lib.js'));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'head');

  assert.deepEqual(JSON.parse(changed(repo, base, 'HEAD').stdout), ['added', 'edited', 'moved']);
  assert.deepEqual(JSON.parse(changed(repo, 'all').stdout), ['added', 'edited', 'moved', 'untouched']);
  assert.equal(changed(repo, base).status, 2);
});

test('lists a folder that has only volumio-plugin.json', () => {
  const repo = mkdtempSync(join(tmpdir(), 'sources-'));
  git(repo, 'init', '-q', '-b', 'master');
  write(repo, 'README.md');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');

  write(repo, 'sdk/volumio-plugin.json');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'head');

  assert.deepEqual(JSON.parse(changed(repo, base, 'HEAD').stdout), ['sdk']);
  assert.deepEqual(JSON.parse(changed(repo, 'all').stdout), ['sdk']);
});

test('a pull request fails when a plugin folder it changes is not named after the plugin id', () => {
  const { repo, base } = sources();
  write(repo, 'nts-radio/volumio-plugin.json', JSON.stringify({ id: 'nts_radio' }));
  commit(repo, 'head');
  const result = changed(repo, base, 'HEAD');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /nts-radio: name the folder nts_radio, the plugin id/);
});

test('a pull request fails when it changes an old plugin whose folder is not named after its id', () => {
  const { repo, base } = sources();
  write(repo, 'spotify/index.js', 'x');
  commit(repo, 'head');
  const result = changed(repo, base, 'HEAD');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /spotify: name the folder spop, the plugin id/);
});

test('a pull request fails when it commits node_modules in a plugin folder', () => {
  const { repo, base } = sources();
  write(repo, 'nts_radio/volumio-plugin.json');
  write(repo, 'nts_radio/node_modules/kew/index.js', 'x');
  commit(repo, 'head');
  const result = changed(repo, base, 'HEAD');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /nts_radio: node_modules is committed/);
});

test('a pull request that leaves an old misnamed folder alone, and a full rebuild, do not fail on it', () => {
  const { repo, base } = sources();
  write(repo, 'nts_radio/volumio-plugin.json');
  commit(repo, 'head');
  assert.deepEqual(JSON.parse(changed(repo, base, 'HEAD').stdout), ['nts_radio']);
  assert.deepEqual(JSON.parse(changed(repo, 'all').stdout), ['nts_radio', 'spotify']);
});
