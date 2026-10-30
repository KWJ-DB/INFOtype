import { useEffect, useRef, useState } from 'react';
import { startAuthentication } from '@simplewebauthn/browser';
import { post } from '../lib/api';

/**
 * This route is opened in ASWebAuthenticationSession, not in WKWebView.
 * The short-lived ticket identifies the app session without sharing cookies.
 */
export default function NativeStepUp() {
  const ticket = new URLSearchParams(window.location.search).get('ticket') ?? '';
  const started = useRef(false);
  const [message, setMessage] = useState('사이트에서 패스키 인증을 준비하고 있어요.');
  const [error, setError] = useState('');

  async function authenticate() {
    if (!ticket) {
      setError('앱 인증 연결이 만료되었어요. 앱으로 돌아가 다시 저장해 주세요.');
      return;
    }
    setError('');
    setMessage('Face ID 또는 Touch ID로 본인 확인을 해 주세요.');
    try {
      const options = await post<Parameters<typeof startAuthentication>[0]['optionsJSON']>('/api/auth/native-step-up/options', { ticket });
      const response = await startAuthentication({ optionsJSON: options });
      const result = await post<{ returnTicket: string }>('/api/auth/native-step-up/verify', { ticket, response });
      window.location.assign(`infotype://step-up?ticket=${encodeURIComponent(result.returnTicket)}`);
    } catch (cause) {
      setError((cause as Error)?.message || '사이트에서 패스키 인증을 완료하지 못했어요.');
      setMessage('앱으로 돌아가 다시 시도할 수 있어요.');
    }
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void authenticate();
  }, []);

  return (
    <main style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', padding: 24, background: 'linear-gradient(160deg, #f7f8ff 0%, #eef2ff 100%)', color: '#20243a' }}>
      <section style={{ width: '100%', maxWidth: 360, padding: '34px 26px 28px', borderRadius: 28, background: '#fff', boxShadow: '0 18px 55px rgba(43,54,100,.10)', textAlign: 'center', border: '1px solid rgba(130,145,190,.16)' }}>
        <img src="/favicon.svg?v=12" alt="INFOtype" width="58" height="58" style={{ display: 'block', margin: '0 auto 18px', borderRadius: 16 }} />
        <div style={{ fontSize: 22, fontWeight: 750, letterSpacing: '-.04em' }}>INFOtype</div>
        <h1 style={{ margin: '22px 0 8px', fontSize: 21, fontWeight: 720 }}>앱 저장 확인</h1>
        <p style={{ margin: 0, fontSize: 14, lineHeight: 1.65, color: '#737b91' }}>{message}</p>
        {error && <p role="alert" style={{ margin: '15px 0 0', padding: 12, borderRadius: 12, background: '#fff1f1', color: '#b42318', fontSize: 13, lineHeight: 1.5 }}>{error}</p>}
        {error && <button type="button" onClick={() => void authenticate()} style={{ marginTop: 18, minHeight: 46, width: '100%', border: 0, borderRadius: 14, background: '#2f6feb', color: '#fff', fontWeight: 700 }}>다시 인증</button>}
        <p style={{ margin: '22px 0 0', color: '#9aa1b2', fontSize: 11 }}>인증이 끝나면 INFOtype 앱으로 자동으로 돌아가요.</p>
      </section>
    </main>
  );
}
