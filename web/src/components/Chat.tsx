import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, ImagePlus, X } from 'lucide-react';

export type ChatMessage = { id: string; sender: 'student' | 'parent'; body: string; photo: boolean; created_at: string; read_at: string | null };

type Props = {
  me: 'student' | 'parent';
  load: (after?: string) => Promise<ChatMessage[]>;
  send: (form: FormData) => Promise<ChatMessage>;
  photoUrl: (id: string) => string;
  onError?: (message: string) => void;
};

const KST = 'Asia/Seoul';
const dayOf = (iso: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: KST, month: 'long', day: 'numeric', weekday: 'short' }).format(new Date(iso));
const timeOf = (iso: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: KST, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

/** A photo is made smaller on the device before it is sent (long side 1600px). */
async function shrink(file: File): Promise<Blob> {
  if (file.type === 'image/gif') return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    const out = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.85));
    return out ?? file;
  } catch {
    return file;
  }
}

/** 채팅: text and photos between the student and the parents. */
export function Chat({ me, load, send, photoUrl, onError }: Props) {
  const [list, setList] = useState<ChatMessage[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState('');
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const last = useRef<string | undefined>(undefined);

  const merge = useCallback((more: ChatMessage[]) => {
    if (!more.length) return;
    setList((cur) => {
      const have = new Set((cur ?? []).map((m) => m.id));
      const next = [...(cur ?? []), ...more.filter((m) => !have.has(m.id))];
      last.current = next[next.length - 1]?.created_at;
      return next;
    });
  }, []);

  useEffect(() => {
    let stop = false;
    void load().then((l) => { if (!stop) { setList(l); last.current = l[l.length - 1]?.created_at; } }).catch(() => { if (!stop) setFailed(true); });
    const t = setInterval(() => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return;
      void load(last.current).then((more) => { if (!stop) merge(more); }).catch(() => undefined);
    }, 4000);
    return () => { stop = true; clearInterval(t); };
  }, [load, merge]);

  // new messages scroll into view when the list was already at the bottom
  useLayoutEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [list]);

  async function choose(f: File | undefined) {
    if (!f) return;
    if (!f.type.startsWith('image/')) { onError?.('사진만 보낼 수 있어요.'); return; }
    const blob = await shrink(f);
    setPhoto((p) => { if (p) URL.revokeObjectURL(p.url); return { blob, url: URL.createObjectURL(blob) }; });
  }

  // shown at once (sending), the field cleared right away; the server's copy replaces it when it answers
  async function submit() {
    if (!text.trim() && !photo) return;
    const body = text.trim();
    const shot = photo;
    const fd = new FormData();
    fd.append('body', body);
    if (shot) fd.append('photo', shot.blob, 'photo.jpg');
    const tmp = `tmp-${Date.now()}`;
    const temp: ChatMessage & { pending?: boolean; localPhoto?: string } = { id: tmp, sender: me, body, photo: Boolean(shot), created_at: new Date().toISOString(), read_at: null, pending: true, localPhoto: shot?.url };
    stick.current = true;
    setList((cur) => [...(cur ?? []), temp]);
    setText('');
    setPhoto(null);
    if (field.current) field.current.style.height = 'auto';
    field.current?.focus();
    setBusy(Boolean(shot));
    try {
      const m = await send(fd);
      setList((cur) => {
        const rest = (cur ?? []).filter((x) => x.id !== tmp && x.id !== m.id);
        const next = [...rest, m].sort((a, b) => a.created_at.localeCompare(b.created_at));
        last.current = next[next.length - 1]?.created_at;
        return next;
      });
      if (shot) URL.revokeObjectURL(shot.url);
    } catch (e) {
      setList((cur) => (cur ?? []).filter((x) => x.id !== tmp));
      setText((t) => t || body);
      if (shot) setPhoto(shot);
      onError?.((e as Error).message || '보내지 못했어요.');
    } finally {
      setBusy(false);
    }
  }

  // the keyboard up on a phone or iPad: the chat fills exactly what is still visible, so the box sits right on the keyboard
  // (the tab bar and the page around it go out of the way)
  const wrap = useRef<HTMLDivElement>(null);
  const [kb, setKb] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv || !focused || !window.matchMedia('(pointer: coarse)').matches) { setKb(false); return; }
    const fit = () => {
      const up = window.innerHeight - vv.height > 120;
      setKb(up);
      const el = wrap.current;
      if (el) { el.style.setProperty('--vvt', `${vv.offsetTop}px`); el.style.setProperty('--vvh', `${vv.height}px`); }
      if (up) { const b = box.current; if (b && stick.current) b.scrollTop = b.scrollHeight; }
    };
    fit();
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    const t = window.setTimeout(fit, 350);
    return () => { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); window.clearTimeout(t); };
  }, [focused]);
  useEffect(() => { document.documentElement.classList.toggle('chat-kb', kb); return () => document.documentElement.classList.remove('chat-kb'); }, [kb]);

  return (
    <div className={`chat${kb ? ' is-kb' : ''}`} ref={wrap}>
      <div className="chat-list" ref={box} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        {failed && !list ? (
          <div className="chat-empty">불러오지 못했어요</div>
        ) : list === null ? (
          <div className="chat-empty"><span className="chat-spin" aria-label="불러오는 중" /></div>
        ) : !list.length ? (
          <div className="chat-empty">{me === 'student' ? '엄마와 나눈 이야기가 여기에 남아요' : '아이와 나눈 이야기가 여기에 남아요'}</div>
        ) : list.map((m, i) => {
          const prev = list[i - 1];
          const next = list[i + 1];
          const newDay = !prev || dayOf(prev.created_at) !== dayOf(m.created_at);
          const mine = m.sender === me;
          // the time shows once, under the last of a run sent in the same minute
          const showTime = !next || next.sender !== m.sender || timeOf(next.created_at) !== timeOf(m.created_at) || dayOf(next.created_at) !== dayOf(m.created_at);
          return (
            <div key={m.id} className="chat-item">
              {newDay && <div className="chat-day">{dayOf(m.created_at)}</div>}
              <div className={`chat-row${mine ? ' is-mine' : ''}`}>
                <div className="chat-stack">
                  {m.photo && (
                    <button type="button" className="chat-photo" onClick={() => setOpen(m.id)} aria-label="사진 크게 보기">
                      <img src={(m as { localPhoto?: string }).localPhoto ?? photoUrl(m.id)} alt="" loading="lazy" onLoad={() => { const el = box.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }} />
                    </button>
                  )}
                  {m.body && <p className="chat-bubble">{m.body}</p>}
                </div>
                {showTime && <span className={`chat-meta num${(m as { pending?: boolean }).pending ? ' is-pending' : ''}`}>{mine && m.read_at ? <b>읽음</b> : null}{timeOf(m.created_at)}</span>}
              </div>
            </div>
          );
        })}
      </div>

      <form className="chat-compose" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        {photo && (
          <div className="chat-pending">
            <img src={photo.url} alt="" />
            <button type="button" onClick={() => { URL.revokeObjectURL(photo.url); setPhoto(null); }} aria-label="사진 빼기"><X size={14} /></button>
          </div>
        )}
        <div className="chat-bar">
          <button type="button" className="chat-icon" onClick={() => pick.current?.click()} aria-label="사진 보내기"><ImagePlus size={22} /></button>
          <input ref={pick} type="file" accept="image/*" hidden onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
          <textarea
            ref={field}
            className="chat-field"
            rows={1}
            value={text}
            maxLength={2000}
            placeholder="메시지"
            aria-label="메시지"
            onChange={(e) => { setText(e.target.value); e.target.style.height = 'auto'; e.target.style.height = `${Math.min(140, e.target.scrollHeight)}px`; }}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(pointer: fine)').matches) { e.preventDefault(); void submit(); } }}
          />
          <button type="submit" className="chat-send" onPointerDown={(e) => e.preventDefault()} disabled={busy || (!text.trim() && !photo)} aria-label="보내기">{busy ? <span className="chat-spin is-small" /> : <ArrowUp size={20} strokeWidth={2.4} />}</button>
        </div>
      </form>

      {open && (
        <div className="chat-viewer" role="dialog" aria-modal="true" onClick={() => setOpen(null)}>
          <img src={photoUrl(open)} alt="" />
          <button type="button" className="chat-viewer__close" aria-label="닫기"><X size={22} /></button>
        </div>
      )}
    </div>
  );
}
