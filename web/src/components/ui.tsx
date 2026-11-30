import { SkeletonBox } from 'skullet/react';
import { SegmentedControl as GSegmented, Switch as GSwitch } from 'glisse';
import 'glisse/styles.css';
import { useSheetDrag } from '../lib/gestures';
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';

/* Toasts ------------------------------------------------------------------- */
type Toast = { id: number; kind: 'ok' | 'error'; text: string; action?: { label: string; run: () => void } };
const ToastCtx = createContext<(text: string, kind?: Toast['kind'], action?: Toast['action']) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, kind: Toast['kind'] = 'ok', action?: Toast['action']) => {
    // Only what needs attention: errors, and a way back after deleting something. Plain "done/saved" notes are
    // left out; the completion sheet and the screen itself already show that it worked.
    // a plan change sent to a parent is told once (never twice for the same request, never as a failure)
    const sent = /요청 보냈어요/.test(text);
    if (sent) kind = 'ok';
    if (kind !== 'error' && !sent && !(action && /삭제|지웠|버렸/.test(text))) return;
    const id = Date.now() + Math.random();
    setToasts((t) => (t.some((x) => x.text === text) ? t : [...t.slice(-2), { id, kind, text, action }]));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 6000 : action ? 6000 : 3200);
  }, []);
  useEffect(() => {
    const on = (e: Event) => push(String((e as CustomEvent<{ error?: string }>).detail?.error || '엄마에게 요청 보냈어요.'));
    window.addEventListener('infotype:plan-pending', on);
    return () => window.removeEventListener('infotype:plan-pending', on);
  }, [push]);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'error' ? 'error' : ''}`}>
            {t.kind === 'error' ? <AlertCircle /> : <CheckCircle2 />}
            <span>{t.text}</span>
            {t.action && (
              <button
                onClick={() => {
                  t.action?.run();
                  setToasts((all) => all.filter((x) => x.id !== t.id));
                }}
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/** Wrap an async action with error toasts. */
/* The button just pressed: while what it started is saving, it shows a spinner and cannot be pressed again. */
let lastButton: { el: HTMLButtonElement; at: number } | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const b = (e.target as Element | null)?.closest?.('button');
    if (b) lastButton = { el: b as HTMLButtonElement, at: Date.now() };
  }, true);
}

export function useAction() {
  const toast = useToast();
  return useCallback(
    async <T,>(fn: () => Promise<T>, success?: string | ((r: T) => string)): Promise<T | undefined> => {
      const btn = lastButton && Date.now() - lastButton.at < 1000 && lastButton.el.isConnected ? lastButton.el : null;
      if (btn?.dataset.busy) return undefined;
      const wasDisabled = btn?.disabled ?? false;
      if (btn) { btn.dataset.busy = '1'; btn.classList.add('is-busy'); btn.setAttribute('aria-busy', 'true'); btn.disabled = true; }
      try {
        const result = await fn();
        toast((typeof success === 'function' ? success(result) : success) || '완료했어요.');
        return result;
      } catch (error) {
        // waiting for a parent's approval is not a failure
        if ((error as { code?: string }).code === 'PENDING') toast((error as Error).message);
        else toast((error as Error).message || '요청을 처리하지 못했어요.', 'error');
        return undefined;
      } finally {
        if (btn) { delete btn.dataset.busy; btn.classList.remove('is-busy'); btn.removeAttribute('aria-busy'); btn.disabled = wasDisabled; }
      }
    },
    [toast],
  );
}

/* Dialog ------------------------------------------------------------------- */
export function Dialog({
  title,
  onClose,
  children,
  footer,
  size,
  dismissable = true,
  className = '',
  overlayClassName = '',
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'wide' | 'xl';
  dismissable?: boolean;
  className?: string;
  overlayClassName?: string;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  // The latest close handler, so the effect below runs once: re-running it on every render (a new
  // onClose each time) moved the focus back to the first field while typing.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const dismissRef = useRef(dismissable);
  dismissRef.current = dismissable;
  const softClose = useRef(() => {});
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const node = ref.current;
    // On touch screens (iPad, phone) focusing a text field pops the keyboard up over the content: focus the
    // dialog itself there, and only jump into the first field with a real keyboard and mouse.
    const touch = window.matchMedia?.('(pointer: coarse)').matches;
    const first = node?.querySelector<HTMLElement>(touch ? 'button:not(.icon-btn), a[href]' : '[autofocus], input, textarea, select, button:not(.icon-btn), a[href]');
    if (touch && node) { if (!node.hasAttribute('tabindex')) node.setAttribute('tabindex', '-1'); node.focus({ preventScroll: true }); }
    else first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dismissRef.current) softClose.current();
      if (e.key === 'Tab' && node) {
        const items = [...node.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((el) => !el.hasAttribute('disabled'));
        if (!items.length) return;
        const [a, b] = [items[0], items[items.length - 1]];
        if (e.shiftKey && document.activeElement === a) {
          e.preventDefault();
          b.focus();
        } else if (!e.shiftKey && document.activeElement === b) {
          e.preventDefault();
          a.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
  }, []);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [closing, setClosing] = useState(false);
  const close = () => { if (closing) return; setClosing(true); setTimeout(() => closeRef.current(), 110); };
  softClose.current = close;
  const isPhone = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 640px)').matches;
  useSheetDrag(ref, onClose, { enabled: dismissable && isPhone, dim: overlayRef });
  return createPortal(
    <div ref={overlayRef} className={`overlay ${overlayClassName}${closing ? ' is-closing' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && dismissable && close()}>
      <div ref={ref} className={`${closing ? 'is-closing ' : ''}dialog ${size ? `dialog-${size}` : ''} ${className}`} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        {isPhone && dismissable && <span className="sheet-grabber" aria-hidden />}
        <div className="dialog-head">
          <h2 id={titleId}>{title}</h2>
          {dismissable && (
            <button className="icon-btn" onClick={close} aria-label="닫기">
              <X />
            </button>
          )}
        </div>
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/* Confirm ------------------------------------------------------------------ */
type ConfirmOpts = { title: string; body?: string; confirm?: string; danger?: boolean };
const ConfirmCtx = createContext<(o: ConfirmOpts) => Promise<boolean>>(async () => false);
export const useConfirm = () => useContext(ConfirmCtx);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null);
  const ask = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => setState({ ...o, resolve })), []);
  const done = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  return (
    <ConfirmCtx.Provider value={ask}>
      {children}
      {state && (
        <Dialog
          title={state.title}
          onClose={() => done(false)}
          footer={
            <>
              <button className="btn" onClick={() => done(false)}>
                취소
              </button>
              <button className={`btn ${state.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => done(true)} autoFocus>
                {state.confirm ?? '확인'}
              </button>
            </>
          }
        >
          {state.body && <p className="muted">{state.body}</p>}
        </Dialog>
      )}
    </ConfirmCtx.Provider>
  );
}

/* Small pieces ------------------------------------------------------------- */
export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon}
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={`field ${className ?? ''}`}>
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

/** iOS segmented control (glisse): the selection springs between options and follows a drag. */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; label: string }) {
  // The options share the full width evenly (glisse sizes each segment from --lg-tab-width).
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const seg = w ? Math.max(56, Math.floor((w - 4) / options.length)) : 0;
  return (
    <div ref={ref} className="g-seg-wrap" style={seg ? ({ '--seg-w': `${seg}px` } as React.CSSProperties) : undefined}>
      <GSegmented className="g-seg" aria-label={label} value={value} onValueChange={(v) => onChange(v as T)} items={options} />
    </div>
  );
}

/** iOS switch row: label on the left, switch on the right. */
export function SwitchRow({ checked, onChange, children, disabled }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; disabled?: boolean }) {
  return (
    <label className="switch-row">
      <span className="switch-row__text">{children}</span>
      <GSwitch checked={checked} disabled={disabled} onCheckedChange={onChange} aria-label={typeof children === 'string' ? children : undefined} />
    </label>
  );
}

export function Progress({ value, label }: { value: number; label?: string }) {
  return (
    <div className="progress" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <i style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

export function Skeleton({ h = 18, w = '100%' }: { h?: number; w?: number | string }) {
  return <SkeletonBox height={h} width={w} radius={h >= 60 ? 14 : 8} />;
}

/** Consistent network/data failure state with an explicit retry action. */
export function LoadError({ title = '불러오지 못했어요', error, onRetry }: { title?: string; error: unknown; onRetry: () => void }) {
  const message = error instanceof Error && error.message ? error.message : '연결 상태를 확인하고 다시 시도해 주세요.';
  return (
    <Empty
      icon={<AlertCircle />}
      title={title}
      action={<button type="button" className="btn btn-sm" onClick={onRetry}>다시 시도</button>}
    >
      {message}
    </Empty>
  );
}

/** A click-outside popover menu anchored to its trigger. */
export function Menu({ trigger, children, align = 'right' }: { trigger: (open: () => void) => ReactNode; children: (close: () => void) => ReactNode; align?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      {trigger(() => setOpen((v) => !v))}
      {open && (
        <div className="menu" role="menu" style={{ [align]: 0, top: 'calc(100% + 4px)' }} onClick={() => setOpen(false)}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

/** Grade-level colour class: 1/2/3학년 → g1/g2/g3, anything else neutral. */
export const gradeClass = (grade: number | null | undefined) => (grade && grade >= 1 ? `g${((grade - 1) % 3) + 1}` : 'g0');

/** Stable subject colour class for the "colour by subject" setting. */
export function subjectClass(subject: string) {
  let h = 0;
  for (const ch of subject) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `g${(h % 3) + 1}`;
}

/** 걸리는 시간: hours and minutes picked separately (5-minute steps), so any length can be set. */
export function DurationInput({ value, onChange, max = 600, label = '걸리는 시간' }: { value: number; onChange: (m: number) => void; max?: number; label?: string }) {
  const h = Math.floor(value / 60), m = value % 60;
  const set = (hh: number, mm: number) => onChange(Math.min(max, Math.max(5, hh * 60 + mm)));
  return (
    <span className="dur-input" role="group" aria-label={label}>
      <select className="select" value={h} onChange={(e) => set(Number(e.target.value), m)} aria-label="시간">
        {Array.from({ length: Math.floor(max / 60) + 1 }, (_, i) => <option key={i} value={i}>{i}시간</option>)}
      </select>
      <select className="select" value={m - (m % 5)} onChange={(e) => set(h, Number(e.target.value))} aria-label="분">
        {Array.from({ length: 12 }, (_, i) => i * 5).map((x) => <option key={x} value={x}>{x}분</option>)}
      </select>
    </span>
  );
}
