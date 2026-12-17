import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MARKER, commentBody, decide, isFromStore, oneFolder, pluginOf } from '../src/automerge.js';

const facts = (changes = {}) => ({
  prs: [{ number: 7, draft: false, user: { login: 'ann' } }],
  files: [{ filename: 'radio/index.js' }],
  changedFiles: 1,
  folderOnMaster: true,
  head: { id: 'radio', version: '1.1.0', arches: ['armhf', 'amd64'], missing: [] },
  master: { id: 'radio', version: '1.0.0', arches: ['armhf', 'amd64'], missing: [] },
  idTaken: false,
  artifacts: ['radio-armhf', 'radio-amd64', 'radio-armhf-build', 'radio-amd64-build'],
  author: 'ann',
  commitLogins: ['ann'],
  findings: ['G2.js.console-log'],
  permission: 'none',
  store: 'ok',
  storePlugin: { id: 'radio', versions: [{ version: '1.0.0' }] },
  ...changes,
});

const refused = (changes, reason) => assert.deepEqual(decide(facts(changes)), { merge: false, pr: 7, reason });

test('decide merges a plugin that passes every guard', () => {
  assert.deepEqual(decide(facts()), { merge: true, pr: 7, folder: 'radio', version: '1.1.0', method: 'squash' });
});

test('decide refuses when two pull requests have the head sha', () => {
  const prs = [{ number: 7, draft: false }, { number: 8, draft: false }];
  assert.deepEqual(decide(facts({ prs })), { merge: false, reason: 'No single open pull request for this commit.' });
});

test('decide refuses when no pull request has the head sha', () => {
  assert.deepEqual(decide(facts({ prs: [] })), { merge: false, reason: 'No single open pull request for this commit.' });
});

test('decide refuses a draft pull request and marks it a draft, which gets no comment', () => {
  const prs = [{ number: 7, draft: true, user: { login: 'ann' } }];
  assert.deepEqual(decide(facts({ prs })), { merge: false, pr: 7, reason: 'The pull request is a draft.', isDraft: true });
});

test('decide does not mark a refused pull request that is not a draft', () => {
  assert.equal(decide(facts({ commitLogins: [], permission: 'none' })).isDraft, undefined);
});

const TWO_FOLDERS = 'The pull request changes more than one plugin folder, or files outside a plugin folder.';

test('decide refuses files in two folders', () => {
  refused({ files: [{ filename: 'radio/a.js' }, { filename: 'other/b.js' }] }, TWO_FOLDERS);
});

test('decide refuses a file at the root', () => {
  refused({ files: [{ filename: 'README.md' }] }, TWO_FOLDERS);
});

test('decide refuses a change under .github', () => {
  refused({ files: [{ filename: '.github/workflows/plugins.yml' }] }, TWO_FOLDERS);
});

test('decide refuses a rename out of another folder', () => {
  refused({ files: [{ filename: 'radio/a.js', previous_filename: 'other/a.js' }] }, TWO_FOLDERS);
});

test('decide refuses a folder with no plugin at the head', () => {
  refused({ head: null }, TWO_FOLDERS);
});

test('decide refuses when the CI did not build an architecture', () => {
  refused({ artifacts: ['radio-armhf'] }, 'The CI did not build radio for amd64.');
});

test('decide does not count a -build or -sandbox artifact as built', () => {
  refused({ artifacts: ['radio-armhf-build', 'radio-amd64-sandbox'] }, 'The CI did not build radio for armhf, amd64.');
});

test('decide refuses a plugin that declares no architecture', () => {
  refused({ head: { id: 'radio', version: '1.1.0', arches: [], missing: [] } }, 'The CI did not build radio for (none).');
});

test('decide refuses an author with no commit in the folder and no write access', () => {
  refused({ commitLogins: ['bob'], permission: 'read' }, 'ann has no merged commit in radio and no write access.');
});

test('decide refuses permission none', () => {
  refused({ commitLogins: [], permission: 'none' }, 'ann has no merged commit in radio and no write access.');
});

test('decide merges an author with write access', () => {
  assert.equal(decide(facts({ commitLogins: [], permission: 'write' })).merge, true);
});

test('decide merges an author with maintain or admin access', () => {
  assert.equal(decide(facts({ commitLogins: [], permission: 'maintain' })).merge, true);
  assert.equal(decide(facts({ commitLogins: [], permission: 'admin' })).merge, true);
});

test('decide merges a new folder from any author', () => {
  const merged = decide(facts({ master: null, folderOnMaster: false, commitLogins: [], permission: 'none', storePlugin: null }));
  assert.deepEqual(merged, { merge: true, pr: 7, folder: 'radio', version: '1.1.0', method: 'squash' });
});

test('decide refuses a new folder whose id another folder has', () => {
  refused({ master: null, folderOnMaster: false, idTaken: true, storePlugin: null }, 'The plugin id radio is already used.');
});

test('decide refuses a new folder whose id is in the store', () => {
  refused({ master: null, folderOnMaster: false }, 'The plugin id radio is already used.');
});

test('decide refuses an id that changed', () => {
  const head = { id: 'radio2', version: '1.1.0', arches: ['armhf', 'amd64'], missing: [] };
  refused({ head, artifacts: ['radio-armhf', 'radio-amd64'] }, 'The plugin id changed from radio to radio2.');
});

test('decide refuses a version equal to master', () => {
  const head = { id: 'radio', version: '1.0.0', arches: ['armhf', 'amd64'], missing: [] };
  refused({ head }, 'Version 1.0.0 is not greater than 1.0.0.');
});

test('decide refuses a version already in the store', () => {
  refused({ storePlugin: { versions: [{ version: '1.1.0' }] } }, 'Version 1.1.0 is already in the store.');
});

test('decide refuses a version lower than one in the store', () => {
  refused({ storePlugin: { versions: [{ version: '1.0.0' }, { version: '1.2.0' }] } }, 'Version 1.1.0 is not greater than 1.2.0 in the store.');
});

test('decide merges an existing folder the store does not know', () => {
  assert.equal(decide(facts({ storePlugin: null })).merge, true);
});

test('decide refuses a version that is not semver', () => {
  const head = { id: 'radio', version: 'latest', arches: ['armhf', 'amd64'], missing: [] };
  assert.equal(decide(facts({ head })).merge, false);
});

test('decide names the package.json fields that are missing', () => {
  const head = { id: 'radio', version: '1.1.0', arches: ['armhf', 'amd64'], missing: ['volumio_info.prettyName', 'description'] };
  refused({ head }, 'package.json lacks volumio_info.prettyName, description.');
});

test('decide does not merge when the store did not answer', () => {
  refused({ store: 'error', storePlugin: null }, 'The store did not answer; a maintainer can merge by hand.');
});

test('decide reports the first failing guard', () => {
  refused({ files: [{ filename: 'README.md' }], artifacts: [], store: 'error' }, TWO_FOLDERS);
});

test('commentBody starts with the marker and holds the reason', () => {
  const body = commentBody('why');
  assert.ok(body.startsWith(MARKER));
  assert.equal(body, `${MARKER}\nAutomatic merge skipped: why\nA maintainer will review this pull request.`);
});

test('oneFolder returns the single top-level folder', () => {
  assert.equal(oneFolder([{ filename: 'radio/a.js' }, { filename: 'radio/lib/b.js' }]), 'radio');
});

test('oneFolder counts the folder a rename left', () => {
  assert.equal(oneFolder([{ filename: 'radio/a.js', previous_filename: 'other/a.js' }]), null);
});

test('oneFolder refuses a root file, .github and no files', () => {
  assert.equal(oneFolder([{ filename: 'a.js' }]), null);
  assert.equal(oneFolder([{ filename: '.github/x.yml' }]), null);
  assert.equal(oneFolder([]), null);
});

test('pluginOf prefers the manifest over package.json', () => {
  const files = {
    'volumio-plugin.json': JSON.stringify({ id: 'radio', version: '2.0.0', arch: ['amd64'] }),
    'package.json': JSON.stringify({ name: 'old', version: '1.0.0' }),
  };
  assert.deepEqual(pluginOf(files), { id: 'radio', version: '2.0.0', arches: ['amd64'], missing: [] });
});

test('pluginOf reads a v1 package.json and lists the missing fields', () => {
  const files = { 'package.json': JSON.stringify({ name: 'radio', version: '1.0.0', volumio_info: { architectures: ['armhf'], plugin_type: 'music_service' } }) };
  assert.deepEqual(pluginOf(files), { id: 'radio', version: '1.0.0', arches: ['armhf'], missing: ['description', 'volumio_info.prettyName'] });
});

test('pluginOf returns null for unparsable JSON or no file', () => {
  assert.equal(pluginOf({ 'package.json': '{' }), null);
  assert.equal(pluginOf({ 'volumio-plugin.json': '{' }), null);
  assert.equal(pluginOf({}), null);
});

test('pluginOf returns null for a manifest without a string id or version', () => {
  assert.equal(pluginOf({ 'volumio-plugin.json': JSON.stringify({ version: '1.0.0' }) }), null);
  assert.equal(pluginOf({ 'volumio-plugin.json': JSON.stringify({ id: 'radio', version: 2 }) }), null);
});

test('decide refuses when the file list is shorter than the changed files', () => {
  refused({ changedFiles: 2 }, TWO_FOLDERS);
});

test('decide refuses a file list that reached the 3000 file limit', () => {
  const files = Array.from({ length: 3000 }, (_, i) => ({ filename: `radio/f${i}.js` }));
  refused({ files, changedFiles: 3000 }, TWO_FOLDERS);
});

test('decide refuses an existing folder whose plugin on master cannot be read', () => {
  refused({ master: null, folderOnMaster: true }, 'The plugin in radio on master cannot be read; a maintainer must merge.');
});

test('decide refuses a folder name with unsafe characters', () => {
  refused({ files: [{ filename: 'a;b/x.js' }] }, TWO_FOLDERS);
  refused({ files: [{ filename: '-f/x.js' }] }, TWO_FOLDERS);
});

test('decide refuses an architecture with unsafe characters', () => {
  const head = { id: 'radio', version: '1.1.0', arches: ['arm hf'], missing: [] };
  refused({ head, artifacts: ['radio-arm hf'] }, 'The CI did not build radio for arm hf.');
});

test('decide treats a folder as new only when folderOnMaster is false', () => {
  refused({ folderOnMaster: undefined, master: null, storePlugin: null }, 'The plugin in radio on master cannot be read; a maintainer must merge.');
  refused({ folderOnMaster: undefined, commitLogins: [], permission: 'none' }, 'ann has no merged commit in radio and no write access.');
});

test('decide refuses an architecture that is not a string', () => {
  refused({ head: { id: 'radio', version: '1.1.0', arches: [['amd64']], missing: [] }, artifacts: ['radio-amd64'] }, 'The CI did not build radio for amd64.');
  refused({ head: { id: 'radio', version: '1.1.0', arches: [64], missing: [] }, artifacts: ['radio-64'] }, 'The CI did not build radio for 64.');
});

test('decide refuses a version that is valid only once semver cleans it', () => {
  for (const version of ['v1.1.0', ' 1.1.0', '1.1.0\n']) {
    const head = { id: 'radio', version, arches: ['armhf', 'amd64'], missing: [] };
    refused({ head }, `Version ${version} is not a valid version.`);
  }
});

test('decide refuses a build with findings on what runs as root, each named once', () => {
  refused({ findings: ['G2.shell.sudoers', 'G2.js.console-log', 'G2.binary.sha256', 'G2.shell.sudoers'] }, 'The build has findings on what runs as root: G2.shell.sudoers, G2.binary.sha256.');
});

test('decide refuses a build whose findings cannot be read', () => {
  refused({ findings: null }, 'The findings of the build cannot be read.');
});

test('decide refuses root findings in a new folder too', () => {
  const facts_ = { master: null, folderOnMaster: false, commitLogins: [], storePlugin: null, findings: ['G2.shell.download'] };
  refused(facts_, 'The build has findings on what runs as root: G2.shell.download.');
});

const APP = 'store-app[bot]';
const submission = (changes = {}) => ({ version: '1.1.0', pr: 7, createdPlugin: false, needsMaintainer: false, ...changes });
const submitted = (changes = {}, versions = [{ version: '1.0.0', channel: 'beta' }, { version: '1.1.0', channel: 'pending' }]) => ({
  id: 'radio',
  versions,
  submission: submission(changes),
});
const storeFacts = (changes = {}) => ({
  prs: [{ number: 7, draft: false, user: { login: APP } }],
  author: APP,
  commitLogins: ['ann'],
  permission: 'none',
  fromStore: true,
  storePlugin: submitted(),
  ...changes,
});
const NO_SUBMISSION = 'The store holds no submission of radio 1.1.0; a maintainer must merge.';
const NEEDS_MAINTAINER = 'The first submission of a plugin already in the repository waits for a maintainer.';

test('decide merges a store submission with a pending version by rebase, without the authorship rule', () => {
  assert.deepEqual(decide(facts(storeFacts())), { merge: true, pr: 7, folder: 'radio', version: '1.1.0', method: 'rebase' });
});

test('decide applies the authorship rule to the same pull request when it is not from the store', () => {
  refused(storeFacts({ fromStore: false }), `${APP} has no merged commit in radio and no write access.`);
});

test('decide treats only fromStore true as a store submission', () => {
  refused(storeFacts({ fromStore: 'true' }), `${APP} has no merged commit in radio and no write access.`);
});

test('decide refuses a store submission that waits for a maintainer', () => {
  refused(storeFacts({ storePlugin: submitted({ needsMaintainer: true }) }), NEEDS_MAINTAINER);
});

test('decide refuses a store submission when the store holds no submission of that version', () => {
  refused(storeFacts({ storePlugin: null }), NO_SUBMISSION);
  refused(storeFacts({ storePlugin: { id: 'radio', versions: [{ version: '1.1.0', channel: 'pending' }] } }), NO_SUBMISSION);
  refused(storeFacts({ storePlugin: { ...submitted(), submission: null } }), NO_SUBMISSION);
  refused(storeFacts({ storePlugin: submitted({ version: '1.2.0' }) }), NO_SUBMISSION);
  refused(storeFacts({ storePlugin: submitted({ needsMaintainer: 'false' }) }), NO_SUBMISSION);
  refused(storeFacts({ storePlugin: submitted({ needsMaintainer: undefined }) }), NO_SUBMISSION);
});

test('decide refuses a store submission without a pending version equal to the head', () => {
  refused(storeFacts({ storePlugin: submitted({}, [{ version: '1.0.0', channel: 'beta' }, { version: '1.2.0', channel: 'pending' }]) }), NO_SUBMISSION);
  refused(storeFacts({ storePlugin: submitted({}, [{ version: '1.0.0', channel: 'beta' }, { version: '1.1.0', channel: 'beta' }]) }), NO_SUBMISSION);
  refused(storeFacts({ storePlugin: submitted({}, []) }), NO_SUBMISSION);
});

test('decide refuses a store submission when the store did not answer, before reading the submission', () => {
  refused(storeFacts({ store: 'error', storePlugin: null }), 'The store did not answer; a maintainer can merge by hand.');
});

test('decide merges a new folder whose plugin the store submission created', () => {
  const merged = decide(facts(storeFacts({ master: null, folderOnMaster: false, storePlugin: submitted({ createdPlugin: true }, [{ version: '1.1.0', channel: 'pending' }]) })));
  assert.deepEqual(merged, { merge: true, pr: 7, folder: 'radio', version: '1.1.0', method: 'rebase' });
});

test('decide refuses a new folder from the store whose plugin the submission did not create', () => {
  refused(storeFacts({ master: null, folderOnMaster: false }), 'The plugin id radio is already used.');
});

test('decide refuses a new folder from the store whose id another folder has', () => {
  const storePlugin = submitted({ createdPlugin: true }, [{ version: '1.1.0', channel: 'pending' }]);
  refused(storeFacts({ master: null, folderOnMaster: false, idTaken: true, storePlugin }), 'The plugin id radio is already used.');
});

test('decide refuses a new folder not from the store even when a submission created the plugin', () => {
  const storePlugin = submitted({ createdPlugin: true }, [{ version: '1.1.0', channel: 'pending' }]);
  refused({ master: null, folderOnMaster: false, storePlugin }, 'The plugin id radio is already used.');
});

test('decide keeps the other rules for a store submission', () => {
  refused(storeFacts({ artifacts: ['radio-armhf'] }), 'The CI did not build radio for amd64.');
  refused(storeFacts({ findings: ['G2.shell.sudoers'] }), 'The build has findings on what runs as root: G2.shell.sudoers.');
  refused(storeFacts({ files: [{ filename: 'radio/a.js' }, { filename: 'other/b.js' }] }), TWO_FOLDERS);
  const head = { id: 'radio2', version: '1.1.0', arches: ['armhf', 'amd64'], missing: [] };
  refused(storeFacts({ head }), 'The plugin id changed from radio to radio2.');
  const older = { id: 'radio', version: '1.0.0', arches: ['armhf', 'amd64'], missing: [] };
  const storePlugin = { id: 'radio', versions: [{ version: '1.0.0', channel: 'pending' }], submission: submission({ version: '1.0.0' }) };
  refused(storeFacts({ head: older, storePlugin }), 'Version 1.0.0 is not greater than 1.0.0.');
});

test('decide refuses a store submission whose version is not above a beta one in the store', () => {
  const versions = [{ version: '1.2.0', channel: 'beta' }, { version: '1.1.0', channel: 'pending' }];
  refused(storeFacts({ storePlugin: submitted({}, versions) }), 'Version 1.1.0 is not greater than 1.2.0 in the store.');
});

test('decide does not count a pending store version as already in the store, for any pull request', () => {
  const storePlugin = { id: 'radio', versions: [{ version: '1.0.0', channel: 'beta' }, { version: '1.1.0', channel: 'pending' }] };
  assert.deepEqual(decide(facts({ storePlugin })), { merge: true, pr: 7, folder: 'radio', version: '1.1.0', method: 'squash' });
});

test('decide does not count a pending store version as the newest', () => {
  const storePlugin = { id: 'radio', versions: [{ version: '1.0.0', channel: 'beta' }, { version: '1.2.0', channel: 'pending' }] };
  assert.equal(decide(facts({ storePlugin })).merge, true);
});

test('decide still refuses a version the store holds as beta or stable', () => {
  for (const channel of ['beta', 'stable']) {
    refused({ storePlugin: { versions: [{ version: '1.1.0', channel }] } }, 'Version 1.1.0 is already in the store.');
  }
});

const storePr = (changes = {}) => ({ user: { login: APP }, head: { ref: 'submit/radio', repo: { full_name: 'volumio/sources' } }, ...changes });
const STORE_ENV = { folder: 'radio', storeAppLogin: APP, repository: 'volumio/sources' };

test('isFromStore is true for the store app, from submit/<folder>, in the same repository', () => {
  assert.equal(isFromStore({ pr: storePr(), ...STORE_ENV }), true);
});

test('isFromStore is false for another login', () => {
  assert.equal(isFromStore({ pr: storePr({ user: { login: 'ann' } }), ...STORE_ENV }), false);
});

test('isFromStore is false for a branch not named submit/<folder>', () => {
  for (const ref of ['submit/other', 'radio', 'submit/radio/x', 'feature/submit/radio']) {
    assert.equal(isFromStore({ pr: storePr({ head: { ref, repo: { full_name: 'volumio/sources' } } }), ...STORE_ENV }), false);
  }
});

test('isFromStore is false for a branch in a fork', () => {
  assert.equal(isFromStore({ pr: storePr({ head: { ref: 'submit/radio', repo: { full_name: 'ann/sources' } } }), ...STORE_ENV }), false);
  assert.equal(isFromStore({ pr: storePr({ head: { ref: 'submit/radio', repo: null } }), ...STORE_ENV }), false);
});

test('isFromStore is false when the store app login is not set', () => {
  assert.equal(isFromStore({ pr: storePr(), ...STORE_ENV, storeAppLogin: undefined }), false);
  assert.equal(isFromStore({ pr: storePr(), ...STORE_ENV, storeAppLogin: '' }), false);
  assert.equal(isFromStore({ pr: storePr({ user: { login: '' } }), ...STORE_ENV, storeAppLogin: '' }), false);
});

test('isFromStore is false when the repository is not known', () => {
  assert.equal(isFromStore({ pr: storePr({ head: { ref: 'submit/radio', repo: {} } }), ...STORE_ENV, repository: undefined }), false);
});
