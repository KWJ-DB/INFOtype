// Copies the text-recognition files (Tesseract, Korean) into public/ocr so the site serves them itself.
// They are only downloaded when someone uses "사진으로 찾기" in 자료함.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'ocr');
mkdirSync(out, { recursive: true });
const nm = join(root, 'node_modules');
const files = [
  ['tesseract.js/dist/worker.min.js', 'worker.min.js'],
  ['tesseract.js-core/tesseract-core-lstm.wasm.js', 'tesseract-core-lstm.wasm.js'],
  ['tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js'],
  ['@tesseract.js-data/kor/4.0.0_best_int/kor.traineddata.gz', 'kor.traineddata.gz'],
  ['@tesseract.js-data/kor_vert/4.0.0_best_int/kor_vert.traineddata.gz', 'kor_vert.traineddata.gz'],
];
for (const [from, to] of files) copyFileSync(join(nm, from), join(out, to));
console.log(`ocr: copied ${files.length} files`);
