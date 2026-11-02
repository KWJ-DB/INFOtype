// After the build: list the files the scan screen (/s/<link>) needs, so the quick timetable page
// can download them in the background and the scan opens at once when tapped.
import fs from 'node:fs';
import path from 'node:path';

const dist = path.resolve(import.meta.dirname, '../dist');
const manifest = JSON.parse(fs.readFileSync(path.join(dist, '.vite/manifest.json'), 'utf8'));
const files = new Set();
const walk = (key) => {
  const e = manifest[key];
  if (!e || files.has(e.file)) return;
  files.add(e.file);
  for (const c of e.css ?? []) files.add(c);
  for (const i of e.imports ?? []) walk(i);
};
walk('index.html');
walk('src/pages/ScanStudy.tsx');
const scanLib = Object.keys(manifest).find((k) => k.endsWith('src/lib/scan.ts'));
if (scanLib) walk(scanLib);
for (const f of fs.readdirSync(path.join(dist, 'assets'))) if (/^scan\.worker-.*\.js$/.test(f)) files.add(`assets/${f}`);
fs.writeFileSync(path.join(dist, 'scan-prefetch.json'), JSON.stringify([...files].map((f) => '/' + f)));
console.log(`scan-prefetch.json: ${files.size} files`);
