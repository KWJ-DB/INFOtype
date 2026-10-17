// Copy the built web app into ./public, the Cloudflare Pages output directory.
import { cpSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = fileURLToPath(new URL('../web/dist', import.meta.url));
const out = fileURLToPath(new URL('./public', import.meta.url));
rmSync(out, { recursive: true, force: true });
cpSync(src, out, { recursive: true });
console.log('INFOtype web copied to netlify-site/public');
