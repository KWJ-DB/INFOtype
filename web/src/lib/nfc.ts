/**
 * NFC stickers for 자료함 (NTAG213 and alike).
 * - iPhone (XS and newer): no app needed. A sticker holding the item's web address is read by the phone itself:
 *   hold the top of the phone to the sticker, tap the banner, and the quick-scan page opens on that item.
 *   Writing a sticker needs an NFC app (e.g. "NFC Tools": 쓰기 → 레코드 추가 → URL).
 * - Android Chrome: this site can write and read stickers itself (Web NFC).
 */
type NdefRecord = { recordType: string; data?: DataView; encoding?: string };
type NdefReaderLike = {
  scan: (o?: { signal?: AbortSignal }) => Promise<void>;
  write: (m: { records: { recordType: string; data: string }[] }) => Promise<void>;
  addEventListener: (t: 'reading', cb: (e: { message: { records: NdefRecord[] } }) => void) => void;
};

export const webNfc = typeof window !== 'undefined' && 'NDEFReader' in window;
const reader = () => new (window as unknown as { NDEFReader: new () => NdefReaderLike }).NDEFReader();

/** The address a sticker holds: the quick-scan page (no sign-in, the secret link is the key) opened on this code. */
export function tagUrl(token: string, code: string) {
  return `${window.location.origin}/s/${token}?c=${encodeURIComponent(code)}`;
}

/** Android Chrome: write the address onto a sticker held to the phone. */
export async function writeTag(url: string) {
  await reader().write({ records: [{ recordType: 'url', data: url }] });
}

/** Android Chrome: listen for stickers while the scan page is open; calls back with the item code. */
export function listenTags(onCode: (code: string) => void): () => void {
  if (!webNfc) return () => {};
  const ctrl = new AbortController();
  const r = reader();
  r.addEventListener('reading', ({ message }) => {
    for (const rec of message.records) {
      if (!rec.data) continue;
      const text = new TextDecoder(rec.encoding || 'utf-8').decode(rec.data);
      const code = (() => { try { return new URL(text).searchParams.get('c'); } catch { return text.trim(); } })();
      if (code) { onCode(code); return; }
    }
  });
  r.scan({ signal: ctrl.signal }).catch(() => undefined);
  return () => ctrl.abort();
}
