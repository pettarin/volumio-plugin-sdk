import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initPlugin } from '../src/init.js';
import { MYVOLUMIO_WEB_API_KEY, STORE_URL, storeLogin } from '../src/store.js';
import { submit, submitRecord, terminalPrompt } from '../src/submit.js';

const CLI = fileURLToPath(new URL('../bin/volumio-plugin.js', import.meta.url));
const FUNCTION = JSON.parse(readFileSync(new URL('../registry/functions.json', import.meta.url), 'utf8'))[0].id;
const PASSWORD = 'pw-s3cret-value';
const ENV = { VOLUMIO_STORE_API_KEY: 'K', VOLUMIO_STORE_EMAIL: 'dev@example.com', VOLUMIO_STORE_PASSWORD: PASSWORD };
const TODAY = new Date(2026, 11, 18);
const PR = 'https://github.com/example/plugins/pull/7';
const GAP = 'Not checked here as the Volumio build does: gitleaks is not installed\n';
const ZIP = spawnSync('which', ['zip'], { encoding: 'utf8' }).stdout.trim();
const fakeToken = () => `ghp_${'a'.repeat(36)}`;

const plugin = () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'submit-test-')), 'plugin');
  initPlugin(dir, { id: 'my_radio', type: 'music_service', function: FUNCTION, title: 'My radio', description: 'Plays my radio', author: 'Ann <ann@example.com> (https://ann.example.com)' });
  return dir;
};

const entriesOf = (zipPath) => (existsSync(zipPath) ? spawnSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' }).stdout.trim().split('\n') : null);

const fakes = ({ loginError, postError, uploadAnswer = true, answers = [] } = {}) => {
  const calls = [];
  const login = async (credentials) => {
    calls.push(['login', credentials]);
    if (loginError) throw loginError;
    return 'TOKEN';
  };
  const store = (options) => {
    calls.push(['store', options]);
    return {
      post: async (record) => {
        calls.push(['post', record]);
        if (postError) throw postError;
        return true;
      },
      upload: async (zipPath, fileName) => {
        calls.push(['upload', { zipPath, fileName, entries: entriesOf(zipPath) }]);
        return uploadAnswer;
      },
    };
  };
  const prompt = async (question, options) => {
    calls.push(['prompt', question, options]);
    return answers.shift();
  };
  const zip = (dir, target) => {
    calls.push(['zip', { dir, target }]);
    writeFileSync(target, 'zip');
  };
  const warned = [];
  const warn = (text) => warned.push(text);
  return { calls, warned, login, store, prompt, zip, warn, uuid: () => 'u-1', today: TODAY };
};

const steps = (calls) => calls.map(([step]) => step);

test('a check finding stops it before login', async () => {
  const dir = plugin();
  const manifest = JSON.parse(readFileSync(join(dir, 'volumio-plugin.json'), 'utf8'));
  writeFileSync(join(dir, 'volumio-plugin.json'), JSON.stringify({ ...manifest, version: 'one' }));
  const f = fakes();
  await assert.rejects(submit({ dir, ...f, env: ENV }), (error) => {
    assert.match(error.message, /^Fix the findings first/);
    assert.match(error.message, /G1\.schema/);
    return true;
  });
  assert.deepEqual(f.calls, []);
});

test('a plugin with only package.json is refused before the zip and the sign-in', async () => {
  const dir = plugin();
  rmSync(join(dir, 'volumio-plugin.json'));
  const f = fakes();
  await assert.rejects(submit({ dir, ...f, env: ENV }), { message: 'volumio-plugin submit needs a volumio-plugin.json' });
  assert.deepEqual(f.calls, []);
});

const README_WARNING = '  warning G1.file.readme  README is missing\n        fix: Add a README.md that says what the plugin does and how to set it up\n';

test('a check warning goes to stderr as check prints it, and does not stop it', async () => {
  const dir = plugin();
  rmSync(join(dir, 'README.md'));
  const f = fakes();
  assert.deepEqual(await submit({ dir, ...f, env: ENV }), { id: 'my_radio', version: '0.1.0' });
  assert.ok(f.warned.includes(README_WARNING), f.warned.join(''));
  assert.deepEqual(steps(f.calls), ['zip', 'login', 'store', 'post', 'upload']);
});

test('without an API key it stops before any call', async () => {
  assert.equal(MYVOLUMIO_WEB_API_KEY, '');
  const f = fakes();
  const { VOLUMIO_STORE_API_KEY, ...env } = ENV;
  await assert.rejects(submit({ dir: plugin(), ...f, env }), { message: 'Set VOLUMIO_STORE_API_KEY' });
  assert.deepEqual(steps(f.calls).filter((s) => s !== 'zip'), []);
});

test('a failed login sends nothing to the store', async () => {
  const f = fakes({ loginError: new Error('store POST /accounts:signInWithPassword: HTTP 400') });
  await assert.rejects(submit({ dir: plugin(), ...f, env: ENV }), /signInWithPassword: HTTP 400/);
  assert.deepEqual(steps(f.calls), ['zip', 'login']);
});

test('a failed sign-in says what went wrong, and never echoes the answer', async () => {
  const CHECK = 'MyVolumio sign-in failed: check the email and password';
  const KEY = 'VOLUMIO_STORE_API_KEY is not valid';
  const cases = [
    [400, 'INVALID_LOGIN_CREDENTIALS', CHECK],
    [400, 'INVALID_PASSWORD', CHECK],
    [400, 'EMAIL_NOT_FOUND', CHECK],
    [400, 'USER_DISABLED', 'This MyVolumio account is disabled'],
    [400, 'TOO_MANY_ATTEMPTS_TRY_LATER : Access to this account has been temporarily disabled MARKER', 'Too many sign-in attempts; try again later'],
    [400, 'API key not valid. Please pass a valid API key. MARKER', KEY],
    [400, 'API_KEY_INVALID', KEY],
    [403, 'Requests from this referer are blocked. MARKER', KEY],
    [400, 'SOMETHING_ELSE MARKER', 'store POST /accounts:signInWithPassword: HTTP 400'],
  ];
  const dir = plugin();
  for (const [status, message, expected] of cases) {
    const { login, ...f } = fakes();
    const fetch = async () => new Response(JSON.stringify({ error: { code: status, message } }), { status });
    await assert.rejects(submit({ dir, ...f, login: (credentials) => storeLogin({ ...credentials, fetch }), env: ENV }), (error) => {
      assert.equal(error.message, expected, message);
      assert.doesNotMatch(error.message, /MARKER/);
      return true;
    });
    assert.ok(!steps(f.calls).includes('store'));
  }
});

test('a refused API key names VOLUMIO_STORE_API_KEY when it is set, and the SDK otherwise', async () => {
  const SDK_KEY = "The MyVolumio sign-in refused the SDK's key; update @volumio/plugin-sdk";
  const { VOLUMIO_STORE_API_KEY, ...withoutKey } = ENV;
  const dir = plugin();
  for (const [status, message] of [[400, 'API_KEY_INVALID'], [400, 'API key not valid. Please pass a valid API key.'], [403, 'Requests from this referer are blocked.']]) {
    for (const [env, apiKey, expected] of [[ENV, 'K', 'VOLUMIO_STORE_API_KEY is not valid'], [withoutKey, 'SDK-KEY', SDK_KEY]]) {
      const { login, ...f } = fakes();
      const fetch = async () => new Response(JSON.stringify({ error: { code: status, message } }), { status });
      const used = [];
      const signIn = (credentials) => {
        used.push(credentials.apiKey);
        return storeLogin({ ...credentials, fetch });
      };
      await assert.rejects(submit({ dir, ...f, sdkKey: 'SDK-KEY', login: signIn, env }), { message: expected });
      assert.deepEqual(used, [apiKey]);
    }
  }
});

test('a failed custom token keeps its message, even with HTTP 403', async () => {
  const { login, ...f } = fakes();
  const fetch = async (url) => (String(url).includes('signInWithPassword') ? new Response(JSON.stringify({ idToken: 'ID' })) : new Response('Forbidden', { status: 403 }));
  await assert.rejects(submit({ dir: plugin(), ...f, login: (credentials) => storeLogin({ ...credentials, fetch }), env: ENV }), { message: 'store GET /api/v1/getCustomToken: HTTP 403' });
});

test('a refused post sends nothing more and surfaces the store message', async () => {
  const refusal = Object.assign(new Error('store POST /pluginsv2/plugin: HTTP 400'), { detail: 'package.json has an email in "contributors"' });
  const f = fakes({ postError: refusal });
  await assert.rejects(submit({ dir: plugin(), ...f, env: ENV }), { message: 'package.json has an email in "contributors"' });
  assert.deepEqual(steps(f.calls), ['zip', 'login', 'store', 'post']);
});

test('it runs zip, login, post and upload in order, with one uuid file name, and returns the pull request', async () => {
  const f = fakes({ uploadAnswer: { pr: PR } });
  assert.deepEqual(await submit({ dir: plugin(), ...f, env: ENV }), { id: 'my_radio', version: '0.1.0', pr: PR });
  assert.deepEqual(steps(f.calls), ['zip', 'login', 'store', 'post', 'upload']);
  const [, { target }] = f.calls.find(([s]) => s === 'zip');
  const [, record] = f.calls.find(([s]) => s === 'post');
  const [, upload] = f.calls.find(([s]) => s === 'upload');
  assert.equal(basename(target), 'u-1.zip');
  assert.equal(upload.zipPath, target);
  assert.equal(upload.fileName, 'u-1.zip');
  assert.equal(record.fileName, 'u-1.zip');
  assert.ok(!existsSync(target));
});

test('the env credentials skip the prompt, and the store URL comes from the env or the default', async () => {
  const f = fakes();
  await submit({ dir: plugin(), ...f, env: ENV });
  assert.ok(!steps(f.calls).includes('prompt'));
  assert.deepEqual(f.calls.find(([s]) => s === 'login')[1], { apiKey: 'K', email: 'dev@example.com', password: PASSWORD });
  assert.deepEqual(f.calls.find(([s]) => s === 'store')[1], { token: 'TOKEN', url: STORE_URL });
  const other = fakes();
  await submit({ dir: plugin(), ...other, env: { ...ENV, VOLUMIO_STORE_URL: 'http://localhost:5001' } });
  assert.equal(other.calls.find(([s]) => s === 'store')[1].url, 'http://localhost:5001');
});

test('without the env credentials it asks for them, the password hidden', async () => {
  const f = fakes({ answers: ['typed@example.com', 'typed-pw'] });
  await submit({ dir: plugin(), ...f, env: { VOLUMIO_STORE_API_KEY: 'K' } });
  const prompts = f.calls.filter(([s]) => s === 'prompt');
  assert.equal(prompts.length, 2);
  assert.ok(!prompts[0][2]?.hidden);
  assert.equal(prompts[1][2]?.hidden, true);
  assert.deepEqual(f.calls.find(([s]) => s === 'login')[1], { apiKey: 'K', email: 'typed@example.com', password: 'typed-pw' });
});

test('the record has every field volumio plugin submit sends, and author without an email', async () => {
  const f = fakes();
  const dir = plugin();
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...pkg, repository: 'https://github.com/example/my_radio' }));
  await submit({ dir, ...f, env: ENV });
  const [, record] = f.calls.find(([s]) => s === 'post');
  assert.deepEqual(record, {
    category: 'music_service',
    name: 'my_radio',
    prettyName: 'My radio',
    icon: 'fa-puzzle-piece',
    description: 'Plays my radio',
    license: 'MIT',
    author: 'Ann',
    repository: 'https://github.com/example/my_radio',
    volumioVersion: '>=4.0.0 <5.0.0',
    updated: '18-12-2026',
    details: 'Plays my radio',
    changelog: 'First release',
    screenshots: [{ image: '', thumb: '' }],
    os: ['bookworm'],
    variants: ['volumio'],
    architectures: ['armhf', 'amd64'],
    version: '0.1.0',
    fileName: 'u-1.zip',
    channel: 'beta',
  });
  assert.doesNotMatch(JSON.stringify(record), /@|pw-/);
});

test('submitRecord takes the name of an author string or object, and keeps the repository', () => {
  const pkg = (author) => ({
    name: 'p', version: '1.0.0', description: 'd', license: 'MIT', author, repository: { type: 'git', url: 'https://github.com/a/p' },
    engines: { volumio: '>=4' }, volumio_info: { plugin_type: 'miscellanea', prettyName: 'P', icon: 'fa-x', details: 'dd', changelog: 'c', os: ['bookworm'] },
  });
  const options = { fileName: 'f.zip', today: TODAY };
  for (const [author, name] of [['Ann <ann@example.com> (https://ann.example.com)', 'Ann'], ['Bob (https://bob.example.com)', 'Bob'], ['Cy', 'Cy'], ['Ann ann@x.io', 'Ann'], ['Ann Lee ann@x.io (https://ann.example.com)', 'Ann Lee'], [{ name: 'Di', email: 'di@example.com', url: 'https://di.example.com' }, 'Di']]) {
    const record = submitRecord(pkg(author), { arch: ['arm64'] }, options);
    assert.equal(record.author, name);
    assert.deepEqual(record.repository, { type: 'git', url: 'https://github.com/a/p' });
    assert.deepEqual(record.architectures, ['arm64']);
  }
});

test('the zip holds the source without node_modules, .git, zips, .env files or dist-plugin, at any depth', async () => {
  const dir = plugin();
  const write = (path, text = 'x') => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  write('node_modules/dep/index.js', 'module.exports = 1;\n');
  write('lib/node_modules/dep/index.js', 'module.exports = 1;\n');
  write('.git/HEAD', 'ref: refs/heads/main\n');
  write('lib/.git/HEAD', 'ref: refs/heads/main\n');
  write('.env', 'DEBUG=1\n');
  write('lib/.env.local', 'DEBUG=1\n');
  write('old.zip');
  write('lib/old.zip');
  write('dist-plugin/my_radio-0.1.0-armhf.zip');
  write('lib/dist-plugin/notes.txt');
  write('lib/helper.txt', 'kept\n');
  const { zip, ...f } = fakes();
  await submit({ dir, ...f, env: ENV });
  const [, { entries }] = f.calls.find(([s]) => s === 'upload');
  for (const kept of ['package.json', 'volumio-plugin.json', 'index.js', 'i18n/strings_en.json', '.gitignore', 'lib/helper.txt']) assert.ok(entries.includes(kept), kept);
  assert.deepEqual(entries.filter((e) => /(^|\/)(node_modules|\.git|dist-plugin)(\/|$)|(^|\/)\.env|\.zip$/.test(e)), []);
});

test('the zip leaves out CI workflows, npm settings and editor files, at any depth', async () => {
  const dir = plugin();
  for (const path of ['.github/workflows/ci.yml', '.npmrc', '.DS_Store', '.vscode/settings.json', '.idea/workspace.xml', '.claude/settings.local.json', 'lib/.DS_Store', 'lib/.npmrc', 'lib/.github/x.yml', 'lib/.vscode/a.json', 'lib/.idea/b.xml', 'lib/.claude/c.json']) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), 'x\n');
  }
  const { zip, ...f } = fakes();
  await submit({ dir, ...f, env: ENV });
  const [, { entries }] = f.calls.find(([s]) => s === 'upload');
  assert.ok(entries.includes('index.js'));
  assert.deepEqual(entries.filter((e) => /(^|\/)(\.github|\.vscode|\.idea|\.claude)\/|(^|\/)(\.npmrc|\.DS_Store)$/.test(e)), []);
});

const writeIn = (dir, path, text = 'x\n') => {
  mkdirSync(join(dir, path, '..'), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const git = (dir, ...args) => assert.equal(spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).status, 0);

test('in a git work tree the zip leaves out what git ignores, and keeps tracked and untracked files', async () => {
  const dir = plugin();
  const repo = dirname(dir);
  git(repo, 'init', '-q');
  writeFileSync(join(dir, '.gitignore'), `${readFileSync(join(dir, '.gitignore'), 'utf8')}*.log\ncoverage/\n`);
  for (const path of ['tracked.txt', 'lib/my notes.txt', '.github/workflows/ci.yml']) writeIn(dir, path);
  git(repo, 'add', 'plugin/tracked.txt', 'plugin/lib/my notes.txt', 'plugin/.github/workflows/ci.yml');
  for (const path of ['untracked.txt', 'docs/a b.md', 'npm-debug.log', 'lib/debug.log', 'coverage/lcov.info', '.claude/settings.local.json', '.npmrc']) writeIn(dir, path);
  writeIn(repo, 'outside.txt');
  const { zip, ...f } = fakes();
  await submit({ dir, ...f, env: ENV });
  const [, { entries }] = f.calls.find(([s]) => s === 'upload');
  for (const kept of ['tracked.txt', 'lib/my notes.txt', 'untracked.txt', 'docs/a b.md', 'index.js', '.gitignore']) assert.ok(entries.includes(kept), kept);
  for (const left of ['npm-debug.log', 'lib/debug.log', 'coverage/lcov.info', '.claude/settings.local.json', '.npmrc', '.github/workflows/ci.yml', 'outside.txt', 'plugin/tracked.txt']) assert.ok(!entries.includes(left), left);
});

test('outside git the zip takes every file but the ones it always leaves out, names with spaces too', async () => {
  const dir = plugin();
  writeFileSync(join(dir, '.gitignore'), `${readFileSync(join(dir, '.gitignore'), 'utf8')}*.log\n`);
  for (const path of ['npm-debug.log', 'lib/my notes.txt', '.claude/settings.local.json']) writeIn(dir, path);
  const { zip, ...f } = fakes();
  await submit({ dir, ...f, env: ENV });
  const [, { entries }] = f.calls.find(([s]) => s === 'upload');
  for (const kept of ['npm-debug.log', 'lib/my notes.txt', 'index.js', '.gitignore']) assert.ok(entries.includes(kept), kept);
  assert.ok(!entries.includes('.claude/settings.local.json'));
});

test('a secret in a file check does not read, but submit sends, stops it before login', async () => {
  const dir = plugin();
  mkdirSync(join(dir, 'test', 'fixtures'), { recursive: true });
  writeFileSync(join(dir, 'test', 'fixtures', 'creds.json'), `{"token": "${fakeToken()}"}\n`);
  const f = fakes();
  await assert.rejects(submit({ dir, ...f, env: ENV }), (error) => {
    assert.match(error.message, /^Fix the findings first/);
    assert.match(error.message, /\n {2}error {3}G2\.secret {2}test\/fixtures\/creds\.json:1 {2}a GitHub token in the package\n/);
    assert.ok(!error.message.includes(fakeToken()));
    return true;
  });
  assert.deepEqual(f.calls, []);
});

test('the secret scan reads the exact list of files the zip holds', async () => {
  const dir = plugin();
  mkdirSync(join(dir, 'test', 'fixtures'), { recursive: true });
  writeFileSync(join(dir, 'test', 'fixtures', 'creds.json'), '{}\n');
  writeFileSync(join(dir, '.npmrc'), 'x\n');
  let scanned;
  const secrets = (root, files) => {
    scanned = files;
    return files.includes('test/fixtures/creds.json')
      ? [{ rule: 'G2.secret', severity: 'error', file: 'test/fixtures/creds.json', line: 1, message: 'a GitHub token in the package', fix: 'Remove it' }]
      : [];
  };
  const f = fakes();
  await assert.rejects(submit({ dir, ...f, secrets, env: ENV }), { message: 'Fix the findings first:\n  error   G2.secret  test/fixtures/creds.json:1  a GitHub token in the package\n        fix: Remove it' });
  assert.deepEqual(f.calls, []);
  assert.ok(scanned.includes('AGENTS.md'));
  assert.ok(!scanned.includes('.npmrc'));
  const { zip, ...g } = fakes();
  await submit({ dir, ...g, secrets: (root, files) => { scanned = files; return []; }, env: ENV });
  assert.deepEqual([...g.calls.find(([s]) => s === 'upload')[1].entries].sort(), [...scanned].sort());
});

test('a secret warning goes to stderr as check prints it, and does not stop it', async () => {
  const warning = { rule: 'G2.secret.generic-api-key', severity: 'warning', file: 'index.js', line: 2, message: 'generic-api-key (gitleaks): a string that looks like a secret, in the package', fix: 'If it is a secret: remove it' };
  const f = fakes();
  assert.deepEqual(await submit({ dir: plugin(), ...f, secrets: () => [warning], env: ENV }), { id: 'my_radio', version: '0.1.0' });
  assert.ok(f.warned.includes('  warning G2.secret.generic-api-key  index.js:2  generic-api-key (gitleaks): a string that looks like a secret, in the package\n        fix: If it is a secret: remove it\n'));
});

test('a warning that check and the secret scan both find is printed once', async () => {
  const dir = plugin();
  rmSync(join(dir, 'README.md'));
  const same = { rule: 'G1.file.readme', severity: 'warning', message: 'README is missing', fix: 'Add a README.md that says what the plugin does and how to set it up' };
  const f = fakes();
  await submit({ dir, ...f, secrets: () => [same], env: ENV });
  assert.equal(f.warned.join('').split(README_WARNING).length - 1, 1);
});

test('a package.json that check rewrote is said on stderr', async () => {
  const dir = plugin();
  const manifest = JSON.parse(readFileSync(join(dir, 'volumio-plugin.json'), 'utf8'));
  writeFileSync(join(dir, 'volumio-plugin.json'), JSON.stringify({ ...manifest, changelog: 'Second release' }));
  const f = fakes();
  await submit({ dir, ...f, env: ENV });
  assert.ok(f.warned.includes(`${join(dir, 'package.json')} updated from volumio-plugin.json\n`));
  assert.equal(f.calls.find(([s]) => s === 'post')[1].changelog, 'Second release');
});

test('the terminal prompt hides the password and echoes the email', async () => {
  const ask = async (hidden, typed) => {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    let written = '';
    const output = new PassThrough();
    output.on('data', (chunk) => { written += chunk; });
    const answer = terminalPrompt({ input, output })(hidden ? 'MyVolumio password: ' : 'MyVolumio email: ', { hidden });
    input.write(`${typed}\r`);
    return { answer: await answer, written };
  };
  const password = await ask(true, PASSWORD);
  assert.equal(password.answer, PASSWORD);
  assert.match(password.written, /MyVolumio password: /);
  assert.doesNotMatch(password.written, /s3cret/);
  const email = await ask(false, 'dev@example.com');
  assert.equal(email.answer, 'dev@example.com');
  assert.match(email.written, /dev@example\.com/);
});

test('the terminal prompt refuses an input that is not a terminal', async () => {
  const input = new PassThrough();
  await assert.rejects(terminalPrompt({ input, output: new PassThrough() })('MyVolumio email: '), { message: 'Set VOLUMIO_STORE_EMAIL and VOLUMIO_STORE_PASSWORD, or run in a terminal' });
});

const FAKE_FETCH = `
const replies = JSON.parse(process.env.FAKE_FETCH);
globalThis.fetch = async (url) => {
  const { status = 200, body = '' } = replies[new URL(url).pathname] ?? { status: 404 };
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
};
`;

const OK_REPLIES = {
  '/v1/accounts:signInWithPassword': { body: { idToken: 'ID' } },
  '/api/v1/getCustomToken': { body: 'TOKEN' },
  '/pluginsv2/plugin': { body: true },
  '/pluginsv2/plugin/upload/': { body: { pr: PR } },
};

const cli = (dir, replies, env = ENV) => {
  const stub = join(mkdtempSync(join(tmpdir(), 'submit-fetch-')), 'fetch.mjs');
  writeFileSync(stub, FAKE_FETCH);
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('VOLUMIO_STORE_')));
  const bin = mkdtempSync(join(tmpdir(), 'submit-bin-'));
  symlinkSync(ZIP, join(bin, 'zip'));
  return spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, CLI, 'submit', dir], {
    encoding: 'utf8',
    input: '',
    env: { ...base, PATH: `${bin}:${dirname(process.execPath)}`, ...env, FAKE_FETCH: JSON.stringify(replies) },
  });
};

test('the CLI prints the id, the version and the pull request, and on stderr only that gitleaks is missing', () => {
  const run = cli(plugin(), OK_REPLIES);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, `✔ my_radio 0.1.0 submitted\n  ${PR}\n`);
  assert.equal(run.stderr, GAP);
});

test('the CLI exits 1 with ✖ and the store message when the store refuses', () => {
  const run = cli(plugin(), { ...OK_REPLIES, '/pluginsv2/plugin': { status: 400, body: JSON.stringify('package.json has an email in "contributors"') } });
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.equal(run.stderr, `${GAP}✖ package.json has an email in "contributors"\n`);
});

test('the CLI never prints the password, even when the sign-in fails', () => {
  for (const replies of [OK_REPLIES, { ...OK_REPLIES, '/v1/accounts:signInWithPassword': { status: 400, body: { error: { message: PASSWORD } } } }]) {
    const run = cli(plugin(), replies);
    assert.doesNotMatch(run.stdout + run.stderr, /s3cret/);
  }
});

test('the CLI says a wrong password plainly', () => {
  const run = cli(plugin(), { ...OK_REPLIES, '/v1/accounts:signInWithPassword': { status: 400, body: { error: { code: 400, message: 'INVALID_LOGIN_CREDENTIALS' } } } });
  assert.equal(run.status, 1);
  assert.equal(run.stderr, `${GAP}✖ MyVolumio sign-in failed: check the email and password\n`);
});

test('the CLI without a terminal and without the env credentials says how to set them', () => {
  const run = cli(plugin(), OK_REPLIES, { VOLUMIO_STORE_API_KEY: 'K' });
  assert.equal(run.status, 1);
  assert.equal(run.stderr, `${GAP}✖ Set VOLUMIO_STORE_EMAIL and VOLUMIO_STORE_PASSWORD, or run in a terminal\n`);
});

test('the CLI usage lists submit', () => {
  assert.match(spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' }).stdout, /\n {2}volumio-plugin submit \[plugin-dir\]\n/);
});
