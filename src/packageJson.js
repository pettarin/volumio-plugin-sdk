import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// volumio_info field -> manifest field. Every other volumio_info field is reported as dropped.
const RENAMED = { prettyName: 'title', details: 'description', icon: 'icon', changelog: 'changelog', boot_priority: 'bootPriority' };
const MAPPED = new Set(['plugin_type', 'architectures', 'has_alsa_contribution', ...Object.keys(RENAMED)]);

// Fields package.json cannot provide: the author adds them in volumio-plugin.json.
const MANIFEST_ONLY = ['function', 'permissions'];

const defined = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

/**
 * Reads a package.json as a manifest, without inventing missing values.
 * @param {{ name?: string, version?: string, license?: string, engines?: { volumio?: string }, volumio_info?: Record<string, unknown> }} pkg
 * @returns {{ manifest: Record<string, unknown>, todo: string[], dropped: string[] }}
 */
export function fromPackageJson(pkg) {
  const info = pkg.volumio_info ?? {};
  const manifest = defined({
    id: pkg.name,
    version: pkg.version,
    type: info.plugin_type,
    ...Object.fromEntries(Object.entries(RENAMED).map(([from, to]) => [to, info[from]])),
    engines: defined({ volumio: pkg.engines?.volumio, api: '1' }),
    arch: Array.isArray(info.architectures) ? [...info.architectures] : info.architectures,
    license: pkg.license,
    // Volumio puts a plugin's ALSA snippet in the chain only where this flag is set.
    permissions: info.has_alsa_contribution === true ? ['aampp'] : undefined,
  });
  return {
    manifest,
    todo: [...MANIFEST_ONLY],
    dropped: Object.keys(info).filter((k) => !MAPPED.has(k)),
  };
}

/**
 * The package.json Volumio reads today, from a manifest: the manifest is the single source,
 * so name, version, description, licence, engines.volumio and volumio_info are overwritten.
 * @param {Record<string, any>} manifest
 * @param {Record<string, any>} pkg the plugin's own package.json (main, dependencies, engines.node)
 */
export function toPackageJson(manifest, pkg = {}) {
  return {
    ...pkg,
    name: manifest.id,
    version: manifest.version,
    description: manifest.description,
    license: manifest.license,
    engines: { ...pkg.engines, volumio: manifest.engines?.volumio },
    volumio_info: defined({
      plugin_type: manifest.type,
      ...Object.fromEntries(Object.entries(RENAMED).map(([from, to]) => [from, manifest[to]])),
      architectures: manifest.arch,
      os: ['bookworm'],
      has_alsa_contribution: manifest.permissions?.includes('aampp') || undefined,
      function: manifest.function,
    }),
  };
}

const parsedOrNull = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

export function writeSourcePackageJson(dir, manifest, pkg) {
  const { name, version, ...rest } = toPackageJson(manifest, pkg);
  const file = join(dir, 'package.json');
  const next = { name, version, ...rest };
  const exists = existsSync(file);
  if (exists && lstatSync(file).isSymbolicLink()) return false;
  if (exists && JSON.stringify(parsedOrNull(file)) === JSON.stringify(next)) return false;
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  return true;
}
