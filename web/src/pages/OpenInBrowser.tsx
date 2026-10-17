import { inAppBrowser } from './Auth';

/** Only same-site paths may be opened from the link, so the page cannot be used to send people elsewhere. */
export const safePath = (raw: string | null) => (raw && /^\/(?!\/)[\w\-./?=&%]*$/.test(raw) ? raw : '/');

/**
 * Opened from the KakaoTalk message. Inside KakaoTalk's browser passkeys do not work, so this page
 * asks the phone to open the same address in Safari. Outside of it, it just goes to the page.
 */
export default function OpenInBrowser() {
  const target = safePath(new URLSearchParams(window.location.search).get('to'));
  const origin = window.location.origin;
  const safari = `x-safari-${origin}${target}`;
  const inApp = inAppBrowser();

  if (!inApp) {
    window.location.replace(target);
    return null;
  }
  return (
    <div className="auth-form" style={{ minHeight: '100dvh' }}>
      <div className="auth-form-inner stack">
        <h1>Safari에서 열어 주세요</h1>
        <p className="muted">카카오톡 안의 브라우저에서는 패스키 로그인을 할 수 없어요. 아래 버튼을 누르거나, 오른쪽 아래 ⋯ 메뉴에서 <b>다른 브라우저로 열기</b>를 눌러 주세요.</p>
        <a className="btn btn-primary" href={safari}>Safari에서 열기</a>
        <a className="btn btn-ghost" href={`${origin}${target}`} target="_blank" rel="noopener">그래도 안 열리면 새 창으로 열기</a>
      </div>
    </div>
  );
}
