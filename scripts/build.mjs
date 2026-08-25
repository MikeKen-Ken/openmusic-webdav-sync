import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const header = readFileSync(join(root, 'src/metadata.js'), 'utf8').trim();
const engine = readFileSync(join(root, 'lib/sync-engine.mjs'), 'utf8')
  .replace(/^\/\*\*[\s\S]*?\*\/\s*/m, '')
  .replace(/^export /gm, '');
const body = readFileSync(join(root, 'src/userscript-body.js'), 'utf8').trim();

const output = `${header}

/*
 * Security model
 * - Prefer an app-specific WebDAV password, not your main cloud password.
 * - The server stores the JSON favourite list. Do not put secrets in it.
 * - After configuration, replace "@connect *" above with your WebDAV hostname,
 *   for example: "@connect cloud.example.com", then save the script again.
 */

(async () => {
  'use strict';

${engine.trim()}

${body}
})();
`;

writeFileSync(join(root, 'openmusic-webdav-sync.user.js'), output);
console.log('Wrote openmusic-webdav-sync.user.js');
