import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import qrcode from 'qrcode-generator';
import { Fingerprint, Info, KeyRound, ScanFace } from 'lucide-react';
import { get, markQrSession, post, readKioskToken, setCsrf } from '../lib/api';
import { Field, useToast } from '../components/ui';
import { DateInput } from '../components/DateTimeInput';

type Status = { registrationOpen: boolean; firstRegistration?: boolean; setupSecretConfigured: boolean; rpId: string; secureOrigin: boolean; csrfToken: string };
type Origin = { x: number; y: number };

/** KakaoTalk, Instagram, Facebook and LINE open links in their own browser, which cannot use passkeys. */
export const inAppBrowser = () => typeof navigator !== 'undefined' && /KAKAOTALK|FBAN|FBAV|Instagram|Line\//i.test(navigator.userAgent);

type NativeAuthWindow = Window & { webkit?: { messageHandlers?: { infotypeAppAuth?: { postMessage: (message: unknown) => void } } } };
const hasNativeAuthBridge = () => Boolean((window as NativeAuthWindow).webkit?.messageHandlers?.infotypeAppAuth);
const beginNativeAppAuth = () => (window as NativeAuthWindow).webkit?.messageHandlers?.infotypeAppAuth?.postMessage({ action: 'start' });

export function passkeyError(error: unknown) {
  const e = error as { name?: string; message?: string };
  if (e?.name === 'NotAllowedError' && inAppBrowser()) return '카카오톡 안의 브라우저에서는 패스키를 쓸 수 없어요. 오른쪽 아래 ⋯ 메뉴에서 "다른 브라우저로 열기"(Safari)를 눌러 주세요.';
  if (e?.name === 'NotAllowedError') return '패스키 확인이 취소되었거나 시간이 지났어요.';
  if (e?.name === 'InvalidStateError') return '이 기기에는 이미 패스키가 등록되어 있어요.';
  if (e?.name === 'SecurityError') return '이 주소에서는 패스키를 쓸 수 없어요. HTTPS 주소와 서버의 RP_ID 설정을 확인해 주세요.';
  return e?.message || '패스키를 처리하지 못했어요.';
}

export async function createPasskey(name?: string, replace = false) {
  const options = await post<Parameters<typeof startRegistration>[0]['optionsJSON']>('/api/auth/passkey/register/options', { replace });
  const response = await startRegistration({ optionsJSON: options });
  return post('/api/auth/passkey/register/verify', { response, name });
}

function originOf(el: HTMLElement | null): Origin {
  const r = el?.getBoundingClientRect();
  return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: innerWidth / 2, y: innerHeight / 2 };
}

const BELL = [
  { t: '08:40', label: '1교시 수학', color: '#12a37a' },
  { t: '09:40', label: '2교시 영어', color: '#d9465f' },
  { t: '10:40', label: '3교시 과학', color: '#e0912b' },
  { t: '12:30', label: '빈 시간 · 영단어 30분', color: '' },
  { t: '22:00', label: '수학 쎈 p.120–128', color: '#2f6feb' },
];

export function AuthPage({ needsPasskey, onSignedIn }: { needsPasskey: boolean; onSignedIn: (o: Origin, name?: string, avatar?: string | null) => Promise<void> }) {
  const toast = useToast();
  const { data: status } = useQuery({ queryKey: ['auth-status'], queryFn: () => get<Status>('/api/auth/status') });
  const [mode, setMode] = useState<'login' | 'register'>(() => window.location.pathname === '/register' ? 'register' : 'login');
  const [busy, setBusy] = useState(false);
  const [nativeError, setNativeError] = useState('');
  const nativeHandoff = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('native') === '1';
  const loginBtn = useRef<HTMLButtonElement>(null);
  const autoLoginStarted = useRef(false);
  const supported = typeof window !== 'undefined' && browserSupportsWebAuthn();

  useEffect(() => {
    if (status) setCsrf(status.csrfToken);
  }, [status]);

  useEffect(() => {
    const syncModeFromPath = () => setMode(window.location.pathname === '/register' ? 'register' : 'login');
    window.addEventListener('popstate', syncModeFromPath);
    return () => window.removeEventListener('popstate', syncModeFromPath);
  }, []);

  function goToLogin() {
    window.history.replaceState({}, '', '/');
    setMode('login');
  }





  // The native app opens a fresh, private system browser session with ?native=1.
  // Start WebAuthn as soon as that page is ready, so the passkey sheet appears
  // immediately instead of asking the user to tap the login button a second time.
  useEffect(() => {
    if (!nativeHandoff || hasNativeAuthBridge() || !status || autoLoginStarted.current) return;
    autoLoginStarted.current = true;
    void login();
  }, [status, nativeHandoff]);

  // Opening the site asks for the passkey right away. Browsers that only allow it after a tap
  // turn the attempt down quietly, and the button is there as before.
  useEffect(() => {
    if (nativeHandoff || hasNativeAuthBridge() || !status || mode !== 'login' || needsPasskey || !supported || autoLoginStarted.current) return;
    // a device that signs in by face (the kiosk iPad) is never asked for the passkey by itself
    if (readKioskToken() || (() => { try { return localStorage.getItem('infotype.face-session') === '1'; } catch { return false; } })()) return;
    autoLoginStarted.current = true;
    void login(true);
  }, [status, nativeHandoff, mode, needsPasskey, supported]);

  async function login(auto = false) {
    setBusy(true);
    try {
      const options = await post<Parameters<typeof startAuthentication>[0]['optionsJSON']>('/api/auth/passkey/options');
      const response = await startAuthentication({ optionsJSON: options });
      const result = await post<{ csrfToken?: string; name?: string; avatar?: string | null } | null>('/api/auth/passkey/verify', { response });

      // Some proxy/session combinations can deliver the successful verification response
      // before the refreshed session cookie is visible to the page. Recover the CSRF token
      // from the same-origin session endpoint instead of abandoning a valid passkey sign-in.
      let csrfToken = result && typeof result.csrfToken === 'string' ? result.csrfToken : '';
      if (!csrfToken) {
        const refreshed = await get<{ csrfToken?: string } | null>('/api/auth/csrf');
        csrfToken = refreshed && typeof refreshed.csrfToken === 'string' ? refreshed.csrfToken : '';
      }
      if (!csrfToken) {
        throw new Error('패스키 인증은 끝났지만 로그인 세션 확인이 지연되고 있어요. 페이지를 새로고침한 뒤 다시 시도해 주세요.');
      }
      setCsrf(csrfToken);
      try { localStorage.removeItem('infotype.face-session'); } catch { /* storage off */ }
      if (nativeHandoff) {
        // Server-side 302 lets ASWebAuthenticationSession intercept the registered app scheme.
        window.location.assign('/api/auth/app-ticket-redirect');
        return;
      }
      await onSignedIn(originOf(loginBtn.current), result?.name, result?.avatar);
    } catch (error) {
      const message = passkeyError(error);
      if (nativeHandoff) setNativeError(message);
      else if (!auto) toast(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  if (nativeHandoff) {
    return (
      <main style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', padding: 24, background: 'linear-gradient(160deg, #f7f8ff 0%, #eef2ff 100%)', color: '#20243a', fontFamily: 'inherit' }}>
        <section style={{ width: '100%', maxWidth: 360, padding: '34px 26px 28px', borderRadius: 28, background: '#fff', boxShadow: '0 18px 55px rgba(43, 54, 100, .10)', textAlign: 'center', border: '1px solid rgba(130, 145, 190, .16)' }}>
          <img src="/favicon.svg?v=19" alt="CheckIn" width="58" height="58" style={{ display: 'block', margin: '0 auto 18px', borderRadius: 16 }} />
          <div style={{ fontSize: 22, fontWeight: 750, letterSpacing: '-.04em' }}>CheckIn</div>
          <h1 style={{ margin: '22px 0 8px', fontSize: 21, fontWeight: 720, letterSpacing: '-.035em' }}>패스키로 안전하게 로그인</h1>
          <p style={{ margin: 0, fontSize: 14, lineHeight: 1.65, color: '#737b91' }}>Face ID 또는 기기의 잠금 방식으로 본인 확인을 진행해요.</p>
          <button type="button" onClick={() => { setNativeError(''); void login(); }} disabled={busy || !supported} style={{ marginTop: 24, width: '100%', minHeight: 50, border: 0, borderRadius: 15, background: '#2f6feb', color: '#fff', fontSize: 15, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 9, opacity: busy ? .7 : 1 }}>
            {busy ? <span className="key-pulse" /> : <Fingerprint size={19} />}
            {busy ? '기기에서 확인하는 중…' : '패스키 다시 시도'}
          </button>
          {nativeError && <p role="alert" style={{ margin: '15px 0 0', padding: 12, borderRadius: 12, background: '#fff1f1', color: '#b42318', fontSize: 13, lineHeight: 1.5 }}>{nativeError}</p>}
          {!supported && <p style={{ margin: '14px 0 0', color: '#b42318', fontSize: 13 }}>이 기기에서 패스키를 사용할 수 없어요.</p>}
          <p style={{ margin: '22px 0 0', color: '#9aa1b2', fontSize: 11 }}>인증이 완료되면 CheckIn 앱으로 자동으로 돌아가요.</p>
        </section>
      </main>
    );
  }

  return (
    <div className="auth">
      <section className="auth-art" aria-hidden="true">
        <div>
          <div className="brand" style={{ padding: 0, color: 'inherit' }}>
            <img className="brand-mark" src="/favicon.svg?v=19" alt="" />
            CheckIn
          </div>
        </div>
        <div>
          <h1>종이 울리기 전에, 오늘이 정리돼요.</h1>
        </div>
        <div className="bell">
          {BELL.map((b) => (
            <div className="bell-row" key={b.t}>
              <span>{b.t}</span>
              <span className="bell-bar" style={b.color ? { background: b.color, color: '#fff' } : undefined}>{b.label}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="auth-form">
        <div className="auth-form-inner">
          {needsPasskey ? (
            <PasskeySetup onDone={(o) => onSignedIn(o)} />
          ) : mode === 'login' ? (
            <>
              <div className="stack-sm">
                <h1>다시 오셨네요</h1>
                <p className="muted">이 기기의 Face ID, 지문 또는 화면 잠금으로 로그인해요.</p>
              </div>
              {!supported && (
                <div className="notice notice-warn">
                  <Info />
                  <span>이 브라우저는 패스키를 지원하지 않아요. Safari, Chrome, Edge 최신 버전에서 열어 주세요.</span>
                </div>
              )}
              <button ref={loginBtn} className="btn btn-primary btn-lg btn-block passkey-btn" onClick={hasNativeAuthBridge() ? beginNativeAppAuth : () => void login()} disabled={busy || (!hasNativeAuthBridge() && !supported)}>
                {busy && <span className="key-pulse" />}
                <Fingerprint /> {busy ? '기기에서 확인하는 중…' : hasNativeAuthBridge() ? '앱에서 패스키로 로그인' : '패스키로 로그인'}
              </button>
              <FaceLogin onSignedIn={onSignedIn} />
              <QrLogin onSignedIn={onSignedIn} />
            </>
          ) : (
            !status ? <div className="stack-sm"><h1>회원가입 확인 중</h1><p className="muted">서버에서 가입 가능 여부를 확인하고 있어요.</p></div> : status.registrationOpen ? <Register status={status} onBack={goToLogin} /> : <div className="stack-sm"><h1>회원가입이 닫혀 있어요</h1><p className="muted">현재 새 계정 등록이 허용되지 않았어요. 관리자에게 회원가입 활성화를 요청해 주세요.</p><button type="button" className="btn btn-primary btn-block" onClick={goToLogin}>로그인으로 돌아가기</button></div>
          )}
        </div>
      </section>
    </div>
  );
}

/** Face sign-in: one tap on a trusted device, phone + face on any other device. */
function FaceLogin({ onSignedIn }: { onSignedIn: (o: Origin, name?: string, avatar?: string | null) => Promise<void> }) {
  const toast = useToast();
  const btn = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [phone, setPhone] = useState('');
  const headers = (): Record<string, string> => { const t = readKioskToken(); return t ? { 'x-kiosk-token': t } : {}; };
  const { data } = useQuery({
    queryKey: ['face-login'],
    queryFn: () => fetch('/api/auth/face-login', { headers: headers(), credentials: 'same-origin', cache: 'no-store' }).then((r) => r.json() as Promise<{ available: boolean }>),
    staleTime: 0,
  });
  async function go() {
    const trusted = Boolean(data?.available);
    if (!trusted && !phone.trim()) { toast('계정에 등록한 휴대전화 번호를 입력해 주세요.', 'error'); return; }
    setBusy(true);
    try {
      const { faceRun, setFaceSession } = await import('../lib/faceCheck');
      const d = await faceRun(async (samples) => {
        const endpoint = trusted ? '/api/auth/face-login' : '/api/auth/face-login-anywhere';
        let csrf: { csrfToken: string } | null = null;
        if (trusted) {
          const csrfResponse = await fetch('/api/auth/csrf', {
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { Accept: 'application/json' },
            signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(10_000) : undefined,
          });
          const csrfBody: unknown = await csrfResponse.json().catch(() => null);
          const token = csrfBody && typeof csrfBody === 'object' && 'csrfToken' in csrfBody
            ? (csrfBody as { csrfToken?: unknown }).csrfToken
            : null;
          if (!csrfResponse.ok || typeof token !== 'string' || !token) {
            throw new Error('보안 토큰을 확인하지 못했어요. 페이지를 새로고침한 뒤 다시 로그인해 주세요.');
          }
          csrf = { csrfToken: token };
        }
        const r = await fetch(endpoint, {
          method: 'POST', credentials: 'same-origin',
          headers: { ...headers(), 'Content-Type': 'application/json', Accept: 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf.csrfToken } : {}) },
          body: JSON.stringify(trusted ? { samples } : { phone, samples }),
        });
        const parsed: unknown = await r.json().catch(() => null);
        const body = parsed && typeof parsed === 'object'
          ? parsed as { csrfToken?: unknown; name?: string; avatar?: string | null; error?: string }
          : null;
        if (!r.ok || !body || typeof body.csrfToken !== 'string' || !body.csrfToken) {
          throw new Error(body && typeof body.error === 'string' ? body.error : '얼굴 로그인 응답이 비어 있어요. 다시 시도해 주세요.');
        }
        return body as { csrfToken: string; name?: string; avatar?: string | null };
      });
      if (!d || typeof d.csrfToken !== 'string' || !d.csrfToken) {
        throw new Error('얼굴 로그인 응답이 올바르지 않아요. 다시 시도해 주세요.');
      }
      setCsrf(d.csrfToken);
      setFaceSession(true);
      await onSignedIn(originOf(btn.current), d.name, d.avatar);
    } catch (error) {
      toast((error as Error).message || '얼굴로 로그인하지 못했어요.', 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack-sm">
      {!data?.available && (
        <label className="field">
          <span>얼굴 로그인 계정 확인</span>
          <input className="input" type="tel" inputMode="tel" autoComplete="tel" placeholder="등록한 휴대전화 번호" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </label>
      )}
      <button ref={btn} type="button" className="btn btn-lg btn-block" onClick={() => void go()} disabled={busy}>
        <ScanFace /> {busy ? '확인하는 중…' : '얼굴로 로그인'}
      </button>
      {!data?.available && <p className="tiny muted">처음 사용하는 기기에서도 등록된 얼굴로 로그인할 수 있어요.</p>}
    </div>
  );
}

function Register({ status, onBack }: { status?: Status; onBack: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState({ name: '', phone: '', dob: '', setupSecret: '', agreeTerms: false, noticeConsent: false });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await post<{ csrfToken?: string } | null>('/api/auth/register', form);
      if (!r || typeof r.csrfToken !== 'string' || !r.csrfToken) {
        throw new Error('가입 응답에 보안 토큰이 없어요. 다시 시도해 주세요.');
      }
      setCsrf(r.csrfToken);
      window.location.reload();
    } catch (error) {
      toast((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      <div className="stack-sm">
        <h1>계정 만들기</h1>
        <p className="muted">한 번만 등록하면, 다음부터는 패스키로 바로 들어와요.</p>
      </div>
      {status && !status.setupSecretConfigured && (
        <div className="notice notice-warn">
          <Info />
          <span>서버에 등록 보안키(INITIAL_REGISTRATION_SECRET)가 아직 설정되지 않았어요.</span>
        </div>
      )}
      <Field label="이름">
        <input className="input" value={form.name} onChange={set('name')} autoComplete="name" required maxLength={40} />
      </Field>
      <div className="grid-2">
        <Field label="휴대전화 번호">
          <input className="input" value={form.phone} onChange={set('phone')} inputMode="tel" autoComplete="tel" placeholder="010-1234-5678" required />
        </Field>
        <Field label="생년월일">
          <DateInput className="input" value={form.dob} onChange={(e) => setForm((f) => ({ ...f, dob: e.target.value }))} autoComplete="bday" required />
        </Field>
      </div>
      {status?.firstRegistration && <Field label="등록 보안키">
        <input className="input" type="password" value={form.setupSecret} onChange={set('setupSecret')} autoComplete="off" required />
      </Field>}
      <div className="stack-sm">
        <label className="check">
          <input type="checkbox" checked={form.agreeTerms} onChange={set('agreeTerms')} required />
          <span>
            개인정보 수집·이용에 동의해요 <span className="muted">(필수)</span>
            <span className="tiny muted" style={{ display: 'block' }}>
              전화번호는 암호화하고 생년월일은 되돌릴 수 없는 형태로만 보관해요.
            </span>
          </span>
        </label>
        <label className="check">
          <input type="checkbox" checked={form.noticeConsent} onChange={set('noticeConsent')} />
          <span>
            일정 알림·공지 수신에 동의해요 <span className="muted">(선택)</span>
          </span>
        </label>
      </div>
      <button className="btn btn-primary btn-lg btn-block" disabled={busy}>
        {busy ? '확인하는 중…' : '다음: 패스키 만들기'}
      </button>
      <button type="button" className="btn btn-ghost" onClick={onBack}>
        이미 계정이 있어요
      </button>
    </form>
  );
}

function PasskeySetup({ onDone }: { onDone: (o: Origin) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  async function create() {
    setBusy(true);
    try {
      await createPasskey();
      onDone(originOf(btn.current));
    } catch (error) {
      toast(passkeyError(error), 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack">
      <div className="stack-sm">
        <h1>패스키를 만들어 주세요</h1>
        <p className="muted">마지막 단계예요. 이 기기의 생체 인증으로 로그인 키를 만들어요. iCloud 키체인에 저장하면 iPhone, iPad, Mac에서 함께 쓸 수 있어요.</p>
      </div>
      <button ref={btn} className="btn btn-primary btn-lg btn-block passkey-btn" onClick={create} disabled={busy}>
        {busy && <span className="key-pulse" />}
        <KeyRound /> {busy ? '기기에서 확인하는 중…' : '패스키 만들기'}
      </button>
      <button
        className="btn btn-ghost"
        onClick={async () => {
          await post('/api/auth/logout').catch(() => {});
          window.location.reload();
        }}
      >
        나중에 하기 (로그아웃)
      </button>
    </div>
  );
}

type QrStart = { code: string; pollToken: string; pin: string; expiresIn: number };

/** Sign in by scanning a code with a phone that is already signed in (for computers without the passkey). */
function QrLogin({ onSignedIn }: { onSignedIn: (o: Origin, name?: string, avatar?: string | null) => Promise<void> }) {
  const toast = useToast();
  const [req, setReq] = useState<QrStart | null>(null);
  const [left, setLeft] = useState(0);
  const btn = useRef<HTMLButtonElement>(null);

  async function begin() {
    try {
      const r = await post<QrStart>('/api/auth/qr/start');
      setReq(r);
      setLeft(r.expiresIn);
    } catch (error) {
      toast(passkeyError(error), 'error');
    }
  }

  useEffect(() => {
    if (!req) return;
    let stop = false;
    const tick = setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000);
    const poll = setInterval(async () => {
      try {
        const r = await post<{ status: string; csrfToken?: string; name?: string; avatar?: string | null }>('/api/auth/qr/poll', { pollToken: req.pollToken });
        if (stop) return;
        if (r && r.status === 'approved' && typeof r.csrfToken === 'string' && r.csrfToken) {
          stop = true;
          setCsrf(r.csrfToken);
          markQrSession(true);
          await onSignedIn(originOf(btn.current), r.name, r.avatar);
        } else if (r.status === 'expired') {
          stop = true;
          setReq(null);
        }
      } catch {
        /* keep waiting */
      }
    }, 2000);
    return () => {
      stop = true;
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [req, onSignedIn]);

  useEffect(() => {
    if (req && left === 0) setReq(null);
  }, [req, left]);

  if (!req) {
    return (
      <button ref={btn} className="btn btn-block" onClick={begin}>
        QR로 로그인 (패스키가 없는 컴퓨터)
      </button>
    );
  }
  const qr = qrcode(0, 'M');
  qr.addData(`${window.location.origin}/qr?c=${req.code}`);
  qr.make();
  return (
    <div className="stack-sm" style={{ alignItems: 'center', textAlign: 'center' }}>
      <div style={{ background: '#fff', padding: 12, borderRadius: 12, width: 220 }} dangerouslySetInnerHTML={{ __html: qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true }) }} />
      <p className="tiny muted">로그인된 휴대폰 카메라로 QR을 찍고 허용해 주세요. ({left}초)</p>
      <button className="btn btn-sm" onClick={() => setReq(null)}>취소</button>
    </div>
  );
}
