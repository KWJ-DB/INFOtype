import { useEffect, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import { post } from '../lib/api';
import { Dialog } from './ui';

type Wait = { resolve: () => void; reject: (e: Error) => void };
type Started = { code: string; pollToken: string; expiresIn: number };

/** On a computer signed in by QR: shows a QR that the phone scans to confirm the save (the passkey check). */
export function QrStepUpHost() {
  const [wait, setWait] = useState<Wait | null>(null);
  const [req, setReq] = useState<Started | null>(null);
  const [left, setLeft] = useState(0);
  const waitRef = useRef<Wait | null>(null);
  waitRef.current = wait;

  useEffect(() => {
    const on = (e: Event) => setWait((e as CustomEvent<Wait>).detail);
    window.addEventListener('infotype:qr-stepup', on);
    return () => window.removeEventListener('infotype:qr-stepup', on);
  }, []);

  function finish(error?: Error) {
    const w = waitRef.current;
    setWait(null);
    setReq(null);
    if (w) error ? w.reject(error) : w.resolve();
  }

  useEffect(() => {
    if (!wait) return;
    let stop = false;
    let poll: ReturnType<typeof setInterval> | undefined;
    let tick: ReturnType<typeof setInterval> | undefined;
    post<Started>('/api/auth/qr/start', { purpose: 'stepup' })
      .then((r) => {
        if (stop) return;
        setReq(r);
        setLeft(r.expiresIn);
        tick = setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000);
        poll = setInterval(async () => {
          try {
            const s = await post<{ status: string }>('/api/auth/qr/poll', { pollToken: r.pollToken });
            if (stop) return;
            if (s.status === 'approved') { stop = true; finish(); }
            else if (s.status === 'expired') { stop = true; finish(new Error('시간이 지났어요. 다시 저장해 주세요.')); }
          } catch (e) {
            if (!stop) { stop = true; finish(e as Error); }
          }
        }, 2000);
      })
      .catch((e) => { stop = true; finish(e as Error); });
    return () => {
      stop = true;
      clearInterval(poll);
      clearInterval(tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wait]);

  if (!wait) return null;
  let svg = '';
  if (req) {
    const qr = qrcode(0, 'M');
    qr.addData(`${window.location.origin}/qr?c=${req.code}`);
    qr.make();
    svg = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  }
  return (
    <Dialog title="폰에서 저장 확인" onClose={() => finish(new Error('저장을 취소했어요.'))}>
      <div className="stack-sm" style={{ alignItems: 'center', textAlign: 'center' }}>
        {svg ? <div style={{ background: '#fff', padding: 12, borderRadius: 12, width: 220 }} dangerouslySetInnerHTML={{ __html: svg }} /> : <p className="muted">QR을 만드는 중…</p>}
        <p className="tiny muted">로그인된 휴대폰 카메라로 QR을 찍고 허용하면 저장돼요. ({left}초)</p>
      </div>
    </Dialog>
  );
}
