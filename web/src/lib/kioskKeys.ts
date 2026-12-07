/**
 * 리모컨으로 누르기 (kiosk): a Bluetooth clicker or keyboard paired to the iPad answers the popup. Presenter clickers
 * send PageUp/PageDown (or the arrows) and Enter/B/period; any of those works:
 *   ← ↑ PageUp: the choice moves back · → ↓ PageDown Tab: moves on · Enter, Space, B, period: presses it.
 * The choice shows as a green ring; nothing happens while typing in a box (Enter then sends the box as usual).
 */
export function startKioskKeys() {
  let focus = -1, popEl: Element | null = null;
  const buttons = (pop: Element) => [...pop.querySelectorAll<HTMLElement>('button:not([disabled])')]
    .filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
    .sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return Math.abs(ra.top - rb.top) > 24 ? ra.top - rb.top : ra.left - rb.left; });
  const mark = (list: HTMLElement[]) => { document.querySelectorAll('.is-key').forEach((b) => b.classList.remove('is-key')); list[focus]?.classList.add('is-key'); };
  const onKey = (e: KeyboardEvent) => {
    const pop = document.querySelector('.kio-pop');
    const typing = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement;
    if (!pop || typing) return;
    const list = buttons(pop);
    if (!list.length) return;
    if (pop !== popEl) { popEl = pop; const main = list.findIndex((b) => b.classList.contains('kio-pop__btn') || b.classList.contains('round-send')); focus = main >= 0 ? main : 0; }
    const back = ['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key);
    const next = ['ArrowRight', 'ArrowDown', 'PageDown', 'Tab'].includes(e.key);
    const press = ['Enter', ' ', 'b', 'B', '.'].includes(e.key);
    if (!back && !next && !press) return;
    e.preventDefault();
    // the first key only shows where the choice is (a press too: never a press unseen, e.g. a scanner's Enter)
    if (!document.querySelector('.is-key')) { mark(list); return; }
    if (back) focus = (focus - 1 + list.length) % list.length;
    if (next) focus = (focus + 1) % list.length;
    mark(list);
    if (press) { const b = list[focus]; b?.classList.remove('is-key'); b?.click(); popEl = null; }
  };
  document.addEventListener('keydown', onKey, true);
  return () => { document.removeEventListener('keydown', onKey, true); document.querySelectorAll('.is-key').forEach((b) => b.classList.remove('is-key')); };
}
