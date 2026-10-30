import { useEffect, useState } from 'react';
import { startAuthentication } from '@simplewebauthn/browser';
import { get, post } from '../lib/api';

/** The native app opens this website page in Apple's system authentication browser. */
export default function AppStepUp() {
  const [message, setMessage] = useState('웹사이트에서 패스키 인증을 준비하고 있어요.');
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    const ticket = new URLSearchParams(window.location.search).get('ticket') || '';
    if (!ticket) {
      setError('인증 주소가 올바르지 않아요. 앱에서 다시 시도해 주세요.');
      return () => { alive = false; };
    }
    void (async () => {
      try {
        const options = await get<Parameters<typeof startAuthentication>[0]['optionsJSON']>(
          `/api/auth/app-step-up/options?ticket=${encodeURIComponent(ticket)}`,
        );
        if (!alive) return;
        setMessage('Face ID 또는 기기의 잠금 방식으로 확인해 주세요.');
        const response = await startAuthentication({ optionsJSON: options });
        if (!alive) return;
        setMessage('인증 결과를 앱으로 안전하게 전달하고 있어요.');
        const result = await post<{ callbackUrl: string }>('/api/auth/app-step-up/verify', { ticket, response });
        if (!alive) return;
        window.location.replace(result.callbackUrl);
      } catch (reason) {
        if (!alive) return;
        const name = (reason as { name?: string })?.name;
        setError(name === 'NotAllowedError'
          ? '패스키 인증이 취소되었거나 시간이 초과되었어요. 앱으로 돌아가 다시 시도해 주세요.'
          : (reason as Error)?.message || '웹사이트에서 패스키를 확인하지 못했어요.');
      }
    })();
    return () => { alive = false; };
  }, []);

  return (
    <main className="app-step-up-page">
      <section className="app-step-up-card">
        <img src="/favicon.svg?v=12" width="52" height="52" alt="INFOtype" />
        <h1>INFOtype 본인 확인</h1>
        <p>{error || message}</p>
        {error ? <button className="btn btn-primary" onClick={() => window.location.reload()}>다시 시도</button> : <span className="app-step-up-pulse" aria-hidden />}
        <small>인증이 끝나면 자동으로 INFOtype 앱으로 돌아갑니다.</small>
      </section>
    </main>
  );
}
