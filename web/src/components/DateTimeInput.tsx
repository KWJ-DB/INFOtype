import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { CalendarDays } from 'lucide-react';

/**
 * 날짜·시간 칸: 숫자로 바로 입력해요. 날짜는 261102(또는 1102, 20261102), 시간은 0930(또는 930).
 * 바깥에는 기존 <input type="date|time">처럼 'YYYY-MM-DD' / 'HH:MM' 값과 { target: { value } } 이벤트를 넘겨요.
 */
type Change = (e: { target: { value: string } }) => void;
type Common = {
  value: string | null | undefined;
  onChange: Change;
  className?: string;
  style?: CSSProperties;
  required?: boolean;
  disabled?: boolean;
  min?: string;
  max?: string;
  title?: string;
  autoComplete?: string;
  'aria-label'?: string;
};

const WD = ['일', '월', '화', '수', '목', '금', '토'];
const pad = (n: number) => String(n).padStart(2, '0');

function validDate(y: number, m: number, d: number) {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** 숫자만 남겨 날짜로: 261102 → 2026-11-02, 1102 → 올해 11-02, 20261102 → 2026-11-02. */
export function parseDateDigits(text: string): string | null {
  const s = text.replace(/\D/g, '');
  let y: number; let m: number; let d: number;
  if (s.length === 8) { y = +s.slice(0, 4); m = +s.slice(4, 6); d = +s.slice(6, 8); }
  else if (s.length === 6) { y = 2000 + +s.slice(0, 2); if (y > new Date().getFullYear() + 10) y -= 100; m = +s.slice(2, 4); d = +s.slice(4, 6); }
  else if (s.length === 4) { y = new Date().getFullYear(); m = +s.slice(0, 2); d = +s.slice(2, 4); }
  else return null;
  return validDate(y, m, d) ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/** 0930 → 09:30, 930 → 09:30, 9 → 09:00, 2400 → 24:00은 안 돼요. */
export function parseTimeDigits(text: string): string | null {
  const s = text.replace(/\D/g, '');
  let h: number; let m: number;
  if (s.length === 4) { h = +s.slice(0, 2); m = +s.slice(2); }
  else if (s.length === 3) { h = +s.slice(0, 1); m = +s.slice(1); }
  else if (s.length === 1 || s.length === 2) { h = +s; m = 0; }
  else return null;
  return h < 24 && m < 60 ? `${pad(h)}:${pad(m)}` : null;
}

const showDate = (v: string) => {
  const [y, m, d] = v.split('-').map(Number);
  if (!y || !m || !d) return '';
  return `${String(y).slice(2)}.${pad(m)}.${pad(d)} (${WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]})`;
};

function DigitsInput({ kind, value, onChange, className = 'input', style, required, disabled, min, max, title, autoComplete, ...rest }: Common & { kind: 'date' | 'time' }) {
  const v = value ?? '';
  const pretty = kind === 'date' ? showDate(v) : v;
  const [text, setText] = useState(pretty);
  const [bad, setBad] = useState(false);
  const focused = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!focused.current) { setText(pretty); setBad(false); } }, [pretty]);
  const parse = kind === 'date' ? parseDateDigits : parseTimeDigits;
  const full = kind === 'date' ? [6, 8] : [4];

  function commit(next: string) {
    const digits = next.replace(/\D/g, '');
    if (!digits) { setBad(false); if (v) onChange({ target: { value: '' } }); return; }
    const out = parse(digits);
    if (!out || (min && out < min) || (max && out > max)) { setBad(true); return; }
    setBad(false);
    if (out !== v) onChange({ target: { value: out } });
  }

  return (
    <span className={`dt-input dt-${kind}${bad ? ' is-bad' : ''}${disabled ? ' is-off' : ''}`} style={style}>
      <input
        className={className}
        type="text"
        inputMode="numeric"
        enterKeyHint="done"
        autoComplete={autoComplete ?? 'off'}
        placeholder={kind === 'date' ? '날짜 (1102)' : '시간 (0930)'}
        value={text}
        required={required}
        disabled={disabled}
        title={title ?? (kind === 'date' ? '숫자 6자리로 입력 (예: 261102)' : '숫자 4자리로 입력 (예: 0930)')}
        aria-label={rest['aria-label']}
        aria-invalid={bad || undefined}
        onFocus={(e) => { focused.current = true; setText(kind === 'date' ? v.replace(/-/g, '').slice(2) : v.replace(':', '')); requestAnimationFrame(() => e.target.select()); }}
        onBlur={() => { focused.current = false; commit(text); setText(kind === 'date' ? showDate(parse(text.replace(/\D/g, '')) ?? v) : (parse(text.replace(/\D/g, '')) ?? v)); }}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, '').slice(0, kind === 'date' ? 8 : 4);
          setText(digits);
          setBad(false);
          if (full.includes(digits.length)) {
            const out = parse(digits);
            if (out && !(min && out < min) && !(max && out > max) && out !== v) onChange({ target: { value: out } });
          }
        }}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur(); } }}
      />
      {kind === 'date' && !disabled && (
        <>
          <button type="button" className="dt-pick" aria-label="달력에서 고르기" tabIndex={-1}
            onClick={(e) => { e.preventDefault(); const p = picker.current; if (!p) return; try { p.showPicker(); } catch { p.focus(); } }}>
            <CalendarDays size={16} />
          </button>
          <input ref={picker} className="dt-native" type="date" tabIndex={-1} aria-hidden value={v} min={min} max={max}
            onChange={(e) => { onChange({ target: { value: e.target.value } }); setText(showDate(e.target.value)); }} />
        </>
      )}
    </span>
  );
}

export function DateInput(props: Common) { return <DigitsInput kind="date" {...props} />; }
export function TimeInput(props: Common) { return <DigitsInput kind="time" {...props} />; }
