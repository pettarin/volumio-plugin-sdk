import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { check, findingLines, load } from './check.js';
import { secretFindings } from './g2/secrets.js';
import { MYVOLUMIO_WEB_API_KEY, STORE_URL, storeClient, storeLogin } from './store.js';
import { notRunHere, toolGaps } from './tools.js';

const SKIPPED = new Set(['node_modules', '.git', 'dist-plugin', '.github', '.npmrc', '.DS_Store', '.vscode', '.idea', '.claude']);
const skipped = (name) => SKIPPED.has(name) || name.startsWith('.env') || name.endsWith('.zip');

const walkedFiles = (root, rel = '') =>
  readdirSync(join(root, rel), { withFileTypes: true }).flatMap((e) => {
    if (skipped(e.name)) return [];
    const path = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) return walkedFiles(root, path);
    return e.isFile() ? [path] : [];
  });

const gitFiles = (root) => {
  const git = spawnSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'], { encoding: 'utf8' });
  if (git.error || git.status !== 0) return undefined;
  return [...new Set(git.stdout.split('\0'))].filter((path) => path && !path.split('/').some(skipped) && lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile());
};

const sourceFiles = (root) => gitFiles(root) ?? walkedFiles(root);

export const zipSource = (dir, target, files = sourceFiles(dir).sort()) => {
  const result = spawnSync('zip', ['-X', '-q', target, '-@'], { cwd: dir, input: files.join('\n') });
  if (result.error || result.status !== 0) throw new Error(`zip failed: ${result.error?.message ?? result.stderr}`);
};

const authorName = (author) =>
  String((typeof author === 'string' ? author : author?.name) ?? '').split(/[<(]/)[0].split(/\s+/).filter((word) => word && !word.includes('@')).join(' ');

export function submitRecord(pkg, manifest, { fileName, today }) {
  const info = pkg.volumio_info ?? {};
  return {
    category: info.plugin_type,
    name: pkg.name,
    prettyName: info.prettyName,
    icon: info.icon,
    description: pkg.description,
    license: pkg.license,
    author: authorName(pkg.author),
    repository: pkg.repository,
    volumioVersion: pkg.engines?.volumio,
    updated: `${today.getDate()}-${today.getMonth() + 1}-${today.getFullYear()}`,
    details: info.details,
    changelog: info.changelog,
    screenshots: [{ image: '', thumb: '' }],
    os: info.os,
    variants: ['volumio'],
    architectures: manifest.arch,
    version: pkg.version,
    fileName,
    channel: 'beta',
  };
}

export const terminalPrompt = ({ input = process.stdin, output = process.stderr } = {}) => async (question, { hidden = false } = {}) => {
  if (!input.isTTY) throw new Error('Set VOLUMIO_STORE_EMAIL and VOLUMIO_STORE_PASSWORD, or run in a terminal');
  output.write(question);
  const echo = new Writable({
    write(chunk, encoding, done) {
      if (!hidden) output.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input, output: echo, terminal: true });
  try {
    return await new Promise((resolve, reject) => {
      rl.once('line', resolve);
      rl.once('SIGINT', () => rl.close());
      rl.once('close', () => reject(new Error('Cancelled')));
    });
  } finally {
    rl.close();
    if (hidden) output.write('\n');
  }
};

const withStoreMessage = (error) => {
  throw error?.detail ? new Error(error.detail) : error;
};

const SIGN_IN_FAILED = 'MyVolumio sign-in failed: check the email and password';
const API_KEY_NOT_VALID = 'VOLUMIO_STORE_API_KEY is not valid';
const SDK_KEY_REFUSED = "The MyVolumio sign-in refused the SDK's key; update @volumio/plugin-sdk";
const SIGN_IN_MESSAGES = new Map([
  ['INVALID_LOGIN_CREDENTIALS', SIGN_IN_FAILED],
  ['INVALID_PASSWORD', SIGN_IN_FAILED],
  ['EMAIL_NOT_FOUND', SIGN_IN_FAILED],
  ['USER_DISABLED', 'This MyVolumio account is disabled'],
  ['TOO_MANY_ATTEMPTS_TRY_LATER', 'Too many sign-in attempts; try again later'],
]);

const withSignInMessage = (keyMessage) => (error) => {
  const message = SIGN_IN_MESSAGES.get(error?.code) ?? (error?.code === 'API_KEY_INVALID' || error?.status === 403 ? keyMessage : undefined);
  throw message ? new Error(message) : error;
};

const isError = (f) => f.severity === 'error';
const findingsError = (findings) => new Error(`Fix the findings first:\n${findingLines(findings).join('\n')}`);

export async function submit({ dir, store = storeClient, login = storeLogin, prompt = terminalPrompt(), uuid = randomUUID, today = new Date(), zip = zipSource, secrets = secretFindings, warn = (text) => process.stderr.write(text), env = process.env, sdkKey = MYVOLUMIO_WEB_API_KEY }) {
  const checked = check(dir);
  if (checked.source === 'package.json') throw new Error('volumio-plugin submit needs a volumio-plugin.json');
  if (checked.packageJsonWritten) warn(`${join(dir, 'package.json')} updated from volumio-plugin.json\n`);
  if (checked.findings.some(isError)) throw findingsError(checked.findings.filter(isError));
  const files = sourceFiles(dir).sort();
  const found = secrets(dir, files);
  const warnings = [...new Set([...checked.findings, ...found].filter((f) => !isError(f)).map((f) => findingLines([f]).join('\n')))];
  if (warnings.length) warn(`${warnings.join('\n')}\n`);
  warn(notRunHere(toolGaps().filter((gap) => gap.startsWith('gitleaks '))));
  if (found.some(isError)) throw findingsError(found.filter(isError));
  const { pkg, manifest } = load(dir);
  const fileName = `${uuid()}.zip`;
  const out = mkdtempSync(join(tmpdir(), 'volumio-submit-'));
  try {
    const zipPath = join(out, fileName);
    zip(dir, zipPath, files);
    const apiKey = env.VOLUMIO_STORE_API_KEY || sdkKey;
    if (!apiKey) throw new Error('Set VOLUMIO_STORE_API_KEY');
    const email = env.VOLUMIO_STORE_EMAIL || (await prompt('MyVolumio email: '));
    const password = env.VOLUMIO_STORE_PASSWORD || (await prompt('MyVolumio password: ', { hidden: true }));
    const token = await login({ apiKey, email, password }).catch(withSignInMessage(env.VOLUMIO_STORE_API_KEY ? API_KEY_NOT_VALID : SDK_KEY_REFUSED));
    const client = store({ token, url: env.VOLUMIO_STORE_URL || STORE_URL });
    await client.post(submitRecord(pkg, manifest, { fileName, today })).catch(withStoreMessage);
    const answer = await client.upload(zipPath, fileName).catch(withStoreMessage);
    return { id: pkg.name, version: pkg.version, ...(answer?.pr && { pr: answer.pr }) };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
