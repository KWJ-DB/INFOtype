/**
 * 폰으로 누르기 (kiosk side): the popup up on the screen is told to the server (title, buttons, whether it has a text
 * box), and an answer from the student's phone is pressed here: that button clicked, or the text put in the box and
 * sent. Looked at twice a second; nothing is sent while nothing changes.
 */
import { get, post } from './api';

const textOf = (b: HTMLElement) => (b.textContent || '').trim() || b.getAttribute('aria-label') || '';

export function startKioskRemote() {
  let stop = false, sentId: string | null | undefined, lastSent = 0;
  const read = () => {
    const pop = document.querySelector<HTMLElement>('.kio-pop');
    if (!pop) return null;
    const buttons = [...pop.querySelectorAll<HTMLElement>('button:not([disabled])')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    const title = (pop.querySelector('h2')?.textContent || pop.getAttribute('aria-label') || '').trim();
    const labels = buttons.map(textOf);
    const input = pop.querySelector<HTMLInputElement | HTMLTextAreaElement>('input:not([type=hidden]), textarea');
    return { pop, buttons, input, id: `${title}|${labels.join('|')}|${input ? 'i' : ''}`, title, labels };
  };
  const loop = async () => {
    if (stop) return;
    const p = read();
    const id = p?.id ?? null;
    if (id !== sentId || (id && Date.now() - lastSent > 60_000)) {
      sentId = id; lastSent = Date.now();
      await post('/api/kiosk/popup', p ? { id: p.id, title: p.title, buttons: p.labels, input: Boolean(p.input) } : { id: null }).catch(() => undefined);
    }
    if (p) {
      const r = await get<{ answer: { index: number | null; text: string | null } | null }>(`/api/kiosk/popup/answer?id=${encodeURIComponent(p.id)}`).catch(() => null);
      const a = r?.answer;
      if (a) {
        const now = read();
        if (now && now.id === p.id) {
          if (a.text != null && now.input) {
            // set the box's value the way React notices, then send its form
            const proto = now.input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(now.input, a.text);
            now.input.dispatchEvent(new Event('input', { bubbles: true }));
            window.setTimeout(() => { const f = now.input?.closest('form'); if (f) f.requestSubmit(); }, 120);
          } else if (a.index != null) now.buttons[a.index]?.click();
        }
      }
    }
    window.setTimeout(() => void loop(), p ? 600 : 1000);
  };
  void loop();
  return () => { stop = true; void post('/api/kiosk/popup', { id: null }).catch(() => undefined); };
}
