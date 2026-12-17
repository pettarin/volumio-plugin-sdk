#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { commentBody, decide, isFromStore, oneFolder, pluginOf } from '../src/automerge.js';
import { storeClient, storeLogin } from '../src/store.js';

const API = 'https://api.github.com';
const PER_PAGE = 100;
const MANIFESTS = ['volumio-plugin.json', 'package.json'];
const SAFE_ARCH = /^[a-z0-9]+$/;
const REQUIRED_ENV = ['GITHUB_TOKEN', 'GITHUB_REPOSITORY', 'RUN_ID', 'HEAD_SHA', 'MASTER_DIR', 'GATED_DIR', 'GITHUB_OUTPUT', 'VOLUMIO_STORE_API_KEY', 'VOLUMIO_STORE_EMAIL', 'VOLUMIO_STORE_PASSWORD'];

const missing = REQUIRED_ENV.filter((name) => !process.env[name]);
if (missing.length > 0) {
  process.stderr.write(`Usage: automerge.js, with the environment variables ${REQUIRED_ENV.join(' ')} set (missing: ${missing.join(' ')})\n`);
  process.exit(2);
}

const env = process.env;
const repo = `${API}/repos/${env.GITHUB_REPOSITORY}`;
const headers = (accept) => ({ Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' });

const get = async (url, accept = 'application/vnd.github+json') => {
  const response = await fetch(url, { headers: headers(accept) });
  if (!response.ok && response.status !== 404) throw new Error(`GET ${url.replace(API, '')}: HTTP ${response.status}`);
  return response;
};

const getJson = async (url) => {
  const response = await get(url);
  if (!response.ok) throw new Error(`GET ${url.replace(API, '')}: HTTP ${response.status}`);
  return response.json();
};

const pages = async (url, pick = (body) => body) => {
  const all = [];
  for (let page = 1; ; page += 1) {
    const items = pick(await getJson(`${url}${url.includes('?') ? '&' : '?'}per_page=${PER_PAGE}&page=${page}`));
    all.push(...items);
    if (items.length < PER_PAGE) return all;
  }
};

const encode = (path) => path.split('/').map(encodeURIComponent).join('/');

const headFiles = async (folder) => {
  const entries = await Promise.all(MANIFESTS.map(async (file) => {
    const response = await get(`${repo}/contents/${encode(`${folder}/${file}`)}?ref=${env.HEAD_SHA}`, 'application/vnd.github.raw');
    return [file, response.ok ? await response.text() : undefined];
  }));
  return Object.fromEntries(entries.filter(([, text]) => text !== undefined));
};

const masterFiles = (folder) => Object.fromEntries(
  MANIFESTS.map((file) => join(env.MASTER_DIR, folder, file)).filter(existsSync).map((path) => [path.split('/').pop(), readFileSync(path, 'utf8')]),
);

const masterIds = () => readdirSync(env.MASTER_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
  .map((entry) => ({ folder: entry.name, plugin: pluginOf(masterFiles(entry.name)) }));

const findingsOf = (folder, arches) => {
  try {
    return arches.filter((arch) => typeof arch === 'string' && SAFE_ARCH.test(arch)).flatMap((arch) => {
      const dir = join(env.GATED_DIR, `${folder}-${arch}`);
      const files = readdirSync(dir).filter((name) => name.endsWith('.provenance.json'));
      if (files.length === 0) throw new Error(`no provenance in ${folder}-${arch}`);
      return files.flatMap((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')).gates.findings.map((finding) => finding.rule));
    });
  } catch (e) {
    process.stderr.write(`findings: ${e instanceof Error ? e.message : String(e)}\n`);
    return null;
  }
};

const permissionOf = async (login) => {
  try {
    return (await getJson(`${repo}/collaborators/${encodeURIComponent(login)}/permission`)).permission ?? 'none';
  } catch {
    return 'none';
  }
};

const storeOf = async (id) => {
  try {
    const token = await storeLogin({ apiKey: env.VOLUMIO_STORE_API_KEY, email: env.VOLUMIO_STORE_EMAIL, password: env.VOLUMIO_STORE_PASSWORD });
    return { store: 'ok', storePlugin: await storeClient({ token, url: env.VOLUMIO_STORE_URL || undefined }).getPlugin(id) };
  } catch (e) {
    process.stderr.write(`store: ${e instanceof Error ? e.message : String(e)}\n`);
    return { store: 'error', storePlugin: null };
  }
};

const gather = async () => {
  const open = await pages(`${repo}/pulls?state=open&base=master`);
  const prs = open.filter((pr) => pr.head.sha === env.HEAD_SHA).map(({ number, draft, user, head }) => ({ number, draft, user, head }));
  if (prs.length !== 1) return { prs, files: [] };
  const [{ number, user }] = prs;
  const { changed_files: changedFiles } = await getJson(`${repo}/pulls/${number}`);
  const files = await pages(`${repo}/pulls/${number}/files`);
  const folder = oneFolder(files);
  if (folder === null) return { prs, files, changedFiles };
  const head = pluginOf(await headFiles(folder));
  if (head === null) return { prs, files, changedFiles, head };
  const folders = masterIds();
  const isOnMaster = folders.some((entry) => entry.folder === folder);
  const master = isOnMaster ? pluginOf(masterFiles(folder)) : null;
  const commitLogins = master === null ? [] : [...new Set((await pages(`${repo}/commits?sha=master&path=${encodeURIComponent(folder)}`)).map((c) => c.author?.login).filter(Boolean))];
  const artifacts = (await pages(`${repo}/actions/runs/${env.RUN_ID}/artifacts`, (body) => body.artifacts)).filter((a) => !a.expired).map((a) => a.name);
  return {
    prs,
    files,
    changedFiles,
    head,
    master,
    folderOnMaster: isOnMaster,
    idTaken: folders.some((entry) => entry.folder !== folder && entry.plugin?.id === head.id),
    artifacts,
    author: user.login,
    commitLogins,
    findings: findingsOf(folder, head.arches),
    permission: master === null ? 'none' : await permissionOf(user.login),
    fromStore: isFromStore({ pr: prs[0], folder, storeAppLogin: env.STORE_APP_LOGIN, repository: env.GITHUB_REPOSITORY }),
    ...(typeof head.id === 'string' ? await storeOf(head.id) : { store: 'error', storePlugin: null }),
  };
};

const alreadyCommented = async (pr, body) => (await pages(`${repo}/issues/${pr}/comments`)).some((comment) => comment.body === body);

const output = (values) => {
  const lines = Object.entries(values).map(([key, value]) => {
    const text = String(value ?? '');
    const delimiter = `EOF_${randomBytes(8).toString('hex')}`;
    return `${key}<<${delimiter}\n${text}\n${delimiter}\n`;
  });
  appendFileSync(env.GITHUB_OUTPUT, lines.join(''));
};

const main = async () => {
  const result = decide(await gather());
  if (result.merge) {
    output({ merge: 'true', pr: result.pr, folder: result.folder, version: result.version, method: result.method, comment: '' });
    return;
  }
  const body = commentBody(result.reason);
  const comment = result.pr !== undefined && !result.isDraft && !(await alreadyCommented(result.pr, body)) ? body : '';
  output({ merge: 'false', pr: result.pr, folder: '', version: '', method: 'squash', comment });
};

main().catch((e) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
