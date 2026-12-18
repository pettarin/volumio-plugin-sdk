import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { check, load } from './check.js';
import { MYVOLUMIO_WEB_API_KEY, STORE_URL, storeClient, storeLogin } from './store.js';

const SKIPPED_DIRS = new Set(['node_modules', '.git', 'dist-plugin']);
const skipped = (name) => SKIPPED_DIRS.has(name) || name.startsWith('.env') || name.endsWith('.zip');

const sourceFiles = (root, rel = '') =>
  readdirSync(join(root, rel), { withFileTypes: true }).flatMap((e) => {
    if (skipped(e.name)) return [];
    const path = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) return sourceFiles(root, path);
    return e.isFile() ? [path] : [];
  });

export const zipSource = (dir, target) => {
  const result = spawnSync('zip', ['-X', '-q', target, '-@'], { cwd: dir, input: sourceFiles(dir).sort().join('\n') });
  if (result.error || result.status !== 0) throw new Error(`zip failed: ${result.error?.message ?? result.stderr}`);
};

const authorName = (author) => String((typeof author === 'string' ? author : author?.name) ?? '').split(/[<(]/)[0].trim();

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

const findingLine = (f) => `  ${f.rule}  ${f.file ? `${f.file}${f.line ? `:${f.line}` : ''}  ` : ''}${f.message}`;

export async function submit({ dir, store = storeClient, login = storeLogin, prompt = terminalPrompt(), uuid = randomUUID, today = new Date(), zip = zipSource, env = process.env }) {
  const errors = check(dir).findings.filter((f) => f.severity === 'error');
  if (errors.length) throw new Error(`Fix the findings first:\n${errors.map(findingLine).join('\n')}`);
  const { pkg, manifest } = load(dir);
  const fileName = `${uuid()}.zip`;
  const out = mkdtempSync(join(tmpdir(), 'volumio-submit-'));
  try {
    const zipPath = join(out, fileName);
    zip(dir, zipPath);
    const apiKey = env.VOLUMIO_STORE_API_KEY || MYVOLUMIO_WEB_API_KEY;
    if (!apiKey) throw new Error('Set VOLUMIO_STORE_API_KEY');
    const email = env.VOLUMIO_STORE_EMAIL || (await prompt('MyVolumio email: '));
    const password = env.VOLUMIO_STORE_PASSWORD || (await prompt('MyVolumio password: ', { hidden: true }));
    const client = store({ token: await login({ apiKey, email, password }), url: env.VOLUMIO_STORE_URL || STORE_URL });
    await client.post(submitRecord(pkg, manifest, { fileName, today })).catch(withStoreMessage);
    const answer = await client.upload(zipPath, fileName).catch(withStoreMessage);
    return { id: pkg.name, version: pkg.version, ...(answer?.pr && { pr: answer.pr }) };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
