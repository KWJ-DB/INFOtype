import { createRoot } from 'react-dom/client';
import { OmrSheet } from '../components/OmrSheet';

/** A book answer sheet laid out off screen, so a photo can be matched against where every bubble is printed. */
let holder: HTMLElement | null = null;
export async function sheetHolder(): Promise<HTMLElement | null> {
  if (holder?.isConnected) return holder;
  const box = document.createElement('div');
  box.setAttribute('aria-hidden', 'true');
  document.body.appendChild(box);
  createRoot(box).render(<OmrSheet measure book="" subject="국어" year={2026} month={0} grade={1} qr={{ url: 'x', code: 'x', title: '' }} />);
  const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
  let el: HTMLElement | null = null;
  // wait for the sheet, its QR picture and the fonts, so every bubble sits where the printed one does
  for (let i = 0; i < 120 && !(el && el.querySelector('.om-qr svg')); i++) { await frame(); el = box.querySelector<HTMLElement>('.omr-sheet.measure'); }
  await document.fonts?.ready;
  await frame(); await frame();
  holder = el;
  return holder;
}
