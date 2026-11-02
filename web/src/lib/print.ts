import { isNativeApp } from './native';

/** Opened from the Home Screen (iOS standalone) or the app: window.print() does nothing there. */
export function isStandalone() {
  return isNativeApp || window.matchMedia('(display-mode: standalone)').matches || Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
}

/** Open a page of this site in Safari itself (iOS), where printing works. */
export function openInSafari(path: string) {
  const abs = new URL(path, window.location.origin).href;
  if (/iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document) window.location.href = abs.replace(/^https:/, 'x-safari-https:');
  else window.open(abs, '_blank', 'noopener');
}

/**
 * Print this screen. From the Home Screen the same page opens in Safari with ?print=1 and prints there
 * (main.tsx starts the print once the page has loaded).
 */
export function printScreen(path?: string) {
  if (!isStandalone()) { window.print(); return; }
  const url = new URL(path ?? window.location.pathname + window.location.search, window.location.origin);
  url.searchParams.set('print', '1');
  openInSafari(url.pathname + url.search);
}
