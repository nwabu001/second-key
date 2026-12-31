import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStatic } from '@hono/node-server/serve-static';

const read = (file: string) => readFileSync(new URL(`../views/${file}`, import.meta.url), 'utf8');

/** The pages and files, read from disk. On Cloudflare they're bundled and served by Pages instead. */
export const views = () => ({ home: read('home.html'), group: read('group.html'), practice: read('try.html'), lost: read('lost.html') });
export const publicFiles = () => serveStatic({ root: relative(process.cwd(), fileURLToPath(new URL('../public', import.meta.url))) || '.' });
