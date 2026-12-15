import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Top-level entries that never ship: the device installs what is left. G2 reads what ships.
export const NOT_SHIPPED = new Set([
  '.git', '.github', '.gitignore', 'node_modules', 'test', 'tests', '__tests__',
  // What init writes for the developer and their coding agent.
  'AGENTS.md', 'CLAUDE.md', 'VOLUMIO_API.md',
]);

// Folders G2 does not read at any depth: the dependencies (G2.audit and G2.licence read those) and git data.
const UNREAD = new Set(['node_modules', '.git']);

export const excludedOf = (root) => {
  const file = join(root, 'volumio-plugin.json');
  const { exclude } = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  return Array.isArray(exclude) ? exclude.filter((e) => typeof e === 'string' && e).map((e) => e.replace(/\/+$/, '')) : [];
};

export const excluded = (rel, exclude) => exclude.some((e) => rel === e || rel.startsWith(`${e}/`));

/** Whether G2 reads a path of the plugin, relative to its root. */
export const scanned = (rel, exclude = []) =>
  !NOT_SHIPPED.has(rel.split('/')[0]) && !rel.split('/').some((part) => UNREAD.has(part)) && !excluded(rel, exclude);

/**
 * Every regular file G2 reads, sorted: the one list the JavaScript, shell and secret checks share,
 * so check and package see the same files.
 * @returns {string[]} paths relative to root
 */
export const scannedFiles = (root, rel = '', exclude = excludedOf(root)) =>
  readdirSync(join(root, rel), { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => {
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (!scanned(path, exclude)) return [];
      if (e.isDirectory()) return scannedFiles(root, path, exclude);
      return e.isFile() ? [path] : [];
    });
