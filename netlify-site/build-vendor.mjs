import { cpSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const vendor = path.join(here, 'public', 'vendor');
mkdirSync(vendor, { recursive: true });
for (const [source, target] of [
  [path.join(here, 'node_modules', '@simplewebauthn', 'browser'), path.join(vendor, '@simplewebauthn', 'browser')],
  [path.join(here, 'node_modules', 'three'), path.join(vendor, 'three')],
]) {
  rmSync(target, { recursive: true, force: true });
  cpSync(source, target, { recursive: true });
}
console.log('INFOtype browser dependencies copied to public/vendor.');
