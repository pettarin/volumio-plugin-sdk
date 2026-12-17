import semver from 'semver';
import { REQUIRED } from './publish.js';

export const MARKER = '<!-- volumio-automerge -->';

const WRITE_ACCESS = ['admin', 'maintain', 'write'];
const MAX_LISTED_FILES = 3000;
const SAFE_FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SAFE_ARCH = /^[a-z0-9]+$/;
const BUILD_SUFFIXES = ['-build', '-sandbox'];
const ROOT_RULES = ['G2.shell.download', 'G2.shell.sudoers', 'G2.shell.sudo-stdin', 'G2.shell.package-manager', 'G2.binary.undeclared', 'G2.binary.sha256'];

const field = (object, path) => path.split('.').reduce((value, key) => value?.[key], object);

const arrayOf = (value) => (Array.isArray(value) ? value : []);

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export const commentBody = (reason) => `${MARKER}\nAutomatic merge skipped: ${reason}\nA maintainer will review this pull request.`;

export function oneFolder(files) {
  const folders = new Set();
  for (const { filename, previous_filename: previous } of files) {
    for (const path of [filename, previous]) {
      if (path === undefined) continue;
      const slash = path.indexOf('/');
      folders.add(slash > 0 ? path.slice(0, slash) : null);
    }
  }
  const [folder] = folders;
  return folders.size === 1 && folder && folder !== '.github' ? folder : null;
}

export function pluginOf(files) {
  const manifest = files['volumio-plugin.json'] === undefined ? null : parse(files['volumio-plugin.json']);
  if (manifest) {
    if (typeof manifest.id !== 'string' || typeof manifest.version !== 'string') return null;
    return { id: manifest.id, version: manifest.version, arches: arrayOf(manifest.arch), missing: [] };
  }
  const pkg = files['package.json'] === undefined ? null : parse(files['package.json']);
  if (!pkg) return null;
  return {
    id: pkg.name,
    version: pkg.version,
    arches: arrayOf(pkg.volumio_info?.architectures),
    missing: REQUIRED.filter((path) => !field(pkg, path)),
  };
}

const refuse = (pr, reason) => ({ merge: false, pr, reason });

const notBuilt = (folder, head, artifacts) => {
  const built = (arch) => {
    const name = `${folder}-${arch}`;
    return typeof arch === 'string' && SAFE_ARCH.test(arch) && artifacts.includes(name) && !BUILD_SUFFIXES.some((suffix) => name.endsWith(suffix));
  };
  return head.arches.length === 0 || !head.arches.every(built)
    ? `The CI did not build ${folder} for ${head.arches.filter((arch) => !built(arch)).join(', ') || '(none)'}.`
    : null;
};

export const isFromStore = ({ pr, folder, storeAppLogin, repository }) => Boolean(storeAppLogin) && Boolean(repository)
  && pr?.user?.login === storeAppLogin && pr?.head?.ref === `submit/${folder}` && pr?.head?.repo?.full_name === repository;

const submissionReason = (folder, { head, storePlugin }) => {
  const submission = storePlugin?.submission;
  const isPending = arrayOf(storePlugin?.versions).some((v) => v?.version === head.version && v.channel === 'pending');
  if (!submission || submission.version !== head.version || typeof submission.needsMaintainer !== 'boolean' || !isPending) {
    return `The store holds no submission of ${folder} ${head.version}; a maintainer must merge.`;
  }
  return submission.needsMaintainer ? 'The first submission of a plugin already in the repository waits for a maintainer.' : null;
};

const idReason = ({ head, master, folderOnMaster, idTaken, storePlugin, fromStore }) => {
  if (folderOnMaster === false) {
    const isCreatedBySubmission = fromStore === true && storePlugin?.submission?.createdPlugin === true && storePlugin.submission.version === head.version;
    return idTaken || (storePlugin !== null && !isCreatedBySubmission) ? `The plugin id ${head.id} is already used.` : null;
  }
  return head.id === master.id ? null : `The plugin id changed from ${master.id} to ${head.id}.`;
};

const versionReason = ({ head, master, storePlugin }) => {
  const version = head.version;
  if (semver.valid(version) !== version) return `Version ${version} is not a valid version.`;
  if (master !== null && !(semver.valid(master.version) && semver.gt(version, master.version))) {
    return `Version ${version} is not greater than ${master.version}.`;
  }
  const stored = (storePlugin?.versions ?? []).filter((v) => v.channel !== 'pending').map((v) => v.version).filter((v) => semver.valid(v));
  if (stored.some((v) => semver.eq(v, version))) return `Version ${version} is already in the store.`;
  const [newest] = semver.rsort([...stored]);
  return newest !== undefined && !semver.gt(version, newest) ? `Version ${version} is not greater than ${newest} in the store.` : null;
};

export function decide(facts) {
  const { prs, files, changedFiles, head, master, folderOnMaster, artifacts, author, commitLogins, findings, permission, store } = facts;
  const fromStore = facts.fromStore === true;
  if (prs.length === 1 && prs[0].draft) return { merge: false, pr: prs[0].number, reason: 'The pull request is a draft.', isDraft: true };
  if (prs.length !== 1) return { merge: false, reason: 'No single open pull request for this commit.' };
  const pr = prs[0].number;
  const folder = oneFolder(files);
  const isListComplete = changedFiles === files.length && files.length < MAX_LISTED_FILES;
  if (!isListComplete || folder === null || !SAFE_FOLDER.test(folder) || !head) return refuse(pr, 'The pull request changes more than one plugin folder, or files outside a plugin folder.');
  if (folderOnMaster !== false && master === null) return refuse(pr, `The plugin in ${folder} on master cannot be read; a maintainer must merge.`);
  const unbuilt = notBuilt(folder, head, artifacts);
  if (unbuilt) return refuse(pr, unbuilt);
  if (head.missing.length > 0) return refuse(pr, `package.json lacks ${head.missing.join(', ')}.`);
  if (!Array.isArray(findings)) return refuse(pr, 'The findings of the build cannot be read.');
  const root = [...new Set(findings.filter((rule) => ROOT_RULES.includes(rule)))];
  if (root.length > 0) return refuse(pr, `The build has findings on what runs as root: ${root.join(', ')}.`);
  if (!fromStore && folderOnMaster !== false && !commitLogins.includes(author) && !WRITE_ACCESS.includes(permission)) {
    return refuse(pr, `${author} has no merged commit in ${folder} and no write access.`);
  }
  if (store === 'error') return refuse(pr, 'The store did not answer; a maintainer can merge by hand.');
  const reason = (fromStore ? submissionReason(folder, facts) : null) ?? idReason(facts) ?? versionReason(facts);
  return reason ? refuse(pr, reason) : { merge: true, pr, folder, version: head.version, method: fromStore ? 'rebase' : 'squash' };
}
