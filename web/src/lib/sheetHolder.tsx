import { createRoot } from 'react-dom/client';
import { OmrSheet } from '../components/OmrSheet';

/**
 * A book answer sheet laid out off screen, so a photo can be matched against where every bubble is printed.
 * It carries the same book title as the printed one: a long title takes two lines and moves everything under it.
 */
const holders = new Map<string, Promise<HTMLElement | null>>();
export function sheetHolder(title = '', code = 'XXXX-XXXX-XXXX'): Promise<HTMLElement | null> {
  const key = `${title}\n${code}`;
  let p = holders.get(key);
  if (!p) {
    p = make(title, code).then((el) => { if (!el) holders.delete(key); return el; });
    holders.set(key, p);
  }
  return p;
}

async function make(title: string, code: string) {
  const box = document.createElement('div');
  box.setAttribute('aria-hidden', 'true');
  document.body.appendChild(box);
  createRoot(box).render(<OmrSheet measure book={title} subject="국어" year={2026} month={0} grade={1} qr={{ url: `${window.location.origin}/materials?omr=${encodeURIComponent(code)}`, code, title: '' }} />);
  const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
  let el: HTMLElement | null = null;
  // wait for the sheet, its QR picture and the fonts, so every bubble sits where the printed one does
  for (let i = 0; i < 120 && !(el && el.querySelector('.om-qr svg')); i++) { await frame(); el = box.querySelector<HTMLElement>('.omr-sheet.measure'); }
  await document.fonts?.ready;
  await frame(); await frame();
  return el;
}
