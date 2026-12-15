import { lintDir } from './js.js';
import { shellDir } from './shell.js';
import { secretFindings } from './secrets.js';

/**
 * Gate G2: every finding at the severity its rule has.
 * @param {string} dir
 * @param {{ apt?: string[], main?: string, debs?: string[], hosts?: string[] }} plugin  apt: the packages in system.apt; main: package.json main;
 *   debs: the .deb files in system.binaries; hosts: the hosts registry/dynamic-binaries.json lets it download from unchecked
 */
export const g2 = (dir, { apt, main, debs, hosts }) => [...lintDir(dir, main), ...shellDir(dir, apt, { debs, hosts }), ...secretFindings(dir)];
