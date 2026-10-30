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


type NativeBridgeWindow = Window & {
  webkit?: { messageHandlers?: { infotypeAppAuth?: { postMessage: (message: unknown) => void } } };
};

/** Open the same-site passkey screen in ASWebAuthenticationSession and await its one-use return ticket. */
export function nativeStepUp(ticket: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const bridge = (window as NativeBridgeWindow).webkit?.messageHandlers?.infotypeAppAuth;
    if (!bridge) {
      reject(new Error('앱 인증 연결을 찾지 못했어요. 앱을 다시 열어 주세요.'));
      return;
    }
    let settled = false;
    let timer: number | undefined;
    const cleanup = () => {
      window.removeEventListener('infotype:app-step-up-return', onReturn as EventListener);
      window.removeEventListener('infotype:app-step-up-error', onError as EventListener);
      if (timer !== undefined) window.clearTimeout(timer);
    };
    const finish = (fn: (value: any) => void, value: any) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    const onReturn = (event: Event) => {
      const value = (event as CustomEvent<{ ticket?: string }>).detail?.ticket;
      if (!value) return finish(reject, new Error('사이트 인증 결과를 받지 못했어요.'));
      finish(resolve, value);
    };
    const onError = (event: Event) => {
      const message = (event as CustomEvent<{ message?: string }>).detail?.message;
      finish(reject, new Error(message || '사이트 패스키 인증이 취소되었어요.'));
    };
    timer = window.setTimeout(() => finish(reject, new Error('인증 시간이 초과되었어요. 다시 저장해 주세요.')), 130_000);
    window.addEventListener('infotype:app-step-up-return', onReturn as EventListener);
    window.addEventListener('infotype:app-step-up-error', onError as EventListener);
    try {
      bridge.postMessage({ action: 'stepUp', ticket });
    } catch (error) {
      finish(reject, error instanceof Error ? error : new Error('시스템 인증 창을 열지 못했어요.'));
    }
  });
}
