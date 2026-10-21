import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Fingerprint } from 'lucide-react';
import { get, post } from '../lib/api';
import { useToast } from '../components/ui';

type Info = { pin: string; device: string; expiresIn: number };

/** The signed-in phone approves a computer that showed a QR code. */
export default function QrApprove() {
  const [params] = useSearchParams();
  const code = params.get('c') || '';
  const toast = useToast();
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const { data, error } = useQuery({
    queryKey: ['qr-info', code],
    queryFn: () => get<Info>(`/api/auth/qr/info?c=${encodeURIComponent(code)}`),
    enabled: Boolean(code),
    retry: false,
  });

  async function approve() {
    setBusy(true);
    try {
      await post('/api/auth/qr/approve', { code });
      setDone(true);
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ maxWidth: 420, margin: '0 auto', padding: 24, textAlign: 'center' }}>
      <h1>컴퓨터 로그인</h1>
      {done ? (
        <p>허용했어요. 컴퓨터 화면이 곧 열려요. 이 창은 닫아도 돼요.</p>
      ) : !code || error ? (
        <p className="muted">{error ? (error as Error).message : 'QR 코드가 올바르지 않아요.'}</p>
      ) : data ? (
        <>
          <p className="muted">{data.device}에서 로그인하려고 해요.</p>
          <p>컴퓨터 화면의 숫자와 같은지 확인하세요.</p>
          <p><strong style={{ fontSize: 40, letterSpacing: 6 }}>{data.pin}</strong></p>
          <button className="btn btn-primary btn-lg btn-block" onClick={approve} disabled={busy}>
            <Fingerprint /> {busy ? '확인하는 중…' : '허용하고 패스키 확인'}
          </button>
          <p className="tiny faint">내가 연 QR이 아니라면 허용하지 마세요.</p>
        </>
      ) : (
        <p className="muted">확인하는 중…</p>
      )}
    </div>
  );
}
