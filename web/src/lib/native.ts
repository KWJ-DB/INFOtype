/**
 * Inside the INFOtype iPhone app (WKWebView): marked in the user agent and the first address it opens,
 * and remembered in the app's own storage so a page the system reloads later still counts.
 */
export const isNativeApp = (() => {
  const marked = new URLSearchParams(window.location.search).get('native') === '1' || /INFOtypeApp/.test(navigator.userAgent);
  try {
    if (marked) localStorage.setItem('infotype.native', '1');
    return marked || (localStorage.getItem('infotype.native') === '1' && /AppleWebKit/.test(navigator.userAgent) && !/Safari\//.test(navigator.userAgent));
  } catch {
    return marked;
  }
})();
