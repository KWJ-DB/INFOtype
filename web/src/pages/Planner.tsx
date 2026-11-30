import { askFocus } from '../components/FocusAsk';
import { useTaskChecks } from '../components/tasks';
import { classifyStroke, isChevron, isCross } from '../lib/inkShapes';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getStroke } from 'perfect-freehand';
import { useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Clock, Eraser, Hand, Highlighter, PenLine, Redo2, Type, Undo2, X } from 'lucide-react';
import { get, patch, post, put } from '../lib/api';
import { useSession } from '../lib/session';
import { addDays, dday, todayKST, weekdayOf } from '../lib/format';
import { subjectColor } from '../lib/colors';
import { Skeleton, useAction } from '../components/ui';

/* Types ---------------------------------------------------------------------------------- */
type Block = { s: number; e: number; subject: string };
type Mark = '' | 'done' | 'half' | 'no' | 'later';
type Line = { cat?: string; text: string; mark: Mark; taskId?: string };
type Stroke = { c: string; w: number; p: number[][] };
type Ink = { left?: Stroke[]; right?: Stroke[] };
type Hl = { name: string; color: string };
type PTask = { id: string; title: string; category: string; subject?: string | null; completed: boolean; routine_id: string | null; material_id?: string | null; material_page_from?: number | null; material_page_to: number | null; material_range?: string | null };
/**
 * A page reloads often (another device, a finished task, coming back to the tab). A reload must never
 * undo what was just written, so every field changed here is remembered until its save has landed,
 * and a reload that started before that keeps the local value.
 */
const localEdits = new Map<string, Map<string, number>>();
const inFlight = new Map<string, Set<string>>();
/** Taps on a day's tasks still on their way to the server: until they all land, a reload keeps what the page shows. */
const tapsAway = new Map<string, number>();
const touch = (date: string, fields: string[]) => { const m = localEdits.get(date) ?? new Map<string, number>(); localEdits.set(date, m); for (const f of fields) m.set(f, Date.now()); };
async function fetchDay(qc: ReturnType<typeof useQueryClient>, date: string): Promise<Day> {
  const t0 = Date.now();
  const fresh = await get<Day>(`/api/planner/${date}`);
  const cur = qc.getQueryData<Day>(['planner', date]);
  if (!cur) return fresh;
  const out = { ...fresh } as Record<string, unknown>;
  const busy = inFlight.get(date);
  for (const [f, at] of localEdits.get(date) ?? []) if (at >= t0 - 50 || busy?.has(f)) out[f] = (cur as unknown as Record<string, unknown>)[f];
  if ((tapsAway.get(date) ?? 0) > 0) for (const f of ['tasks', 'marks', 'lines', 'row_order']) out[f] = (cur as unknown as Record<string, unknown>)[f];
  return out as unknown as Day;
}
type Session = { id: string; subject: string; minutes: number; started_at: string; ended_at: string; title?: string; material_id?: string | null; task_id?: string | null; page_from?: number | null; page_to?: number | null; progress_unit?: string | null };
type Day = {
  date: string; goal: string; plan: Block[]; marks: Record<string, 'half' | 'no'>; ink: Ink; lines: Line[]; row_order?: string[];
  mood: number | null; reflection: string; tasks: PTask[]; sessions: Session[];
  ddays: { id: string; title: string; date: string }[]; recent_subjects: string[]; study_minutes: number;
};
type Tool = 'pen' | 'marker' | 'eraser' | 'hl';
type InkApi = { set: (s: Stroke[], record?: boolean) => void; get: () => Stroke[] };
type SBlock = { kind: string; id: string; title: string; start: number | null; end: number | null; category?: string; cancelled?: boolean };

const START = 6 * 60;
const END = 30 * 60;
const STEP = 10;
const LINES = 16;
const PENS = ['#1c1c1e', '#3563e9', '#e5484d'];
const SIZES = [2.2, 4];
const MARKERS = ['#ffd43b', '#8ce99a', '#74c0fc'];
/** Highlighter ink is stored as an 8-digit colour (with alpha); it lies flat and under the pen. */
const isMarker = (c: string) => c.length === 9;
/** One colour per task: twelve hues far apart, then lighter and darker turns of them. */
const TASK_HL = ['#ffd43b', '#74c0fc', '#8ce99a', '#ffa8a8', '#b197fc', '#ffc078', '#63e6be', '#f783ac', '#a9e34b', '#91a7ff', '#e599f7', '#66d9e8'];
/** Highlighter shades per subject family: light to deep, all clearly one colour. */
const SUBJECT_SHADES: Record<string, string[]> = {
  국어: ['#a5d8ff', '#74c0fc', '#4dabf7', '#91a7ff', '#bac8ff'],
  수학: ['#ffc9c9', '#ffa8a8', '#ff8787', '#fcc2d7', '#faa2c1'],
  영어: ['#b2f2bb', '#8ce99a', '#69db7c', '#c0eb75', '#a9e34b'],
  역사: ['#ffec99', '#ffe066', '#ffd43b', '#fcc419', '#fff3bf'],
  사회: ['#ffd8a8', '#ffc078', '#ffa94d', '#ff922b', '#ffe8cc'],
  과학: ['#d0bfff', '#b197fc', '#9775fa', '#e5dbff', '#cc5de8'],
  정보: ['#99e9f2', '#66d9e8', '#3bc9db', '#96f2d7', '#63e6be'],
};
/** Anything outside those subjects: a family of its own, picked by its name. */
const OTHER_SHADES: string[][] = [
  ['#eebefa', '#e599f7', '#f3d9fa'],
  ['#c3fae8', '#96f2d7', '#e6fcf5'],
  ['#e9ecef', '#dee2e6', '#ced4da'],
  ['#ffdeeb', '#fcc2d7', '#fff0f6'],
];
/** The same task (a repeating homework, or a title without its page range) keeps one colour. */
const taskKey = (t: { routine_id?: string | null; material_id?: string | null; title: string }) => t.routine_id ? `r:${t.routine_id}` : t.material_id ? `m:${t.material_id}` : `t:${lineKey(t.title)}`;
/** A repeating homework or a book keeps one colour on every day: its own slot in the palette, worked out from its id. */
const homeSlot = (k: string) => [...k].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % TASK_HL.length;
const lineKey = (text: string) => text.replace(/\s·\s.*$/u, '').replace(/[0-9]+(\s*[–~-]\s*[0-9]+)?\s*(p|쪽|페이지)?/giu, '').replace(/\s+/g, ' ').trim();
const PRESETS = [
  '#1c1c1e', '#48484a', '#8e8e93', '#c7c7cc', '#ffffff', '#5b3a29',
  '#1d3a8a', '#3563e9', '#4f9cf9', '#7cc4f8', '#0f766e', '#34a37a',
  '#7dc67a', '#c7d94a', '#f5c13b', '#f08c2e', '#e5484d', '#d6336c',
  '#f28bb1', '#9b5de5', '#6c4ab6', '#b197fc', '#a47148', '#d4a373',
];
function readPref<T>(k: string, fallback: T): T {
  try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
}
function writePref(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage off */ } }

/** GoodNotes-style colour picker: presets, your own colours, and a custom one. */
function ColorPop({ value, at, onPick, onClose, name, onRename, onDelete }: { value: string; at: { x: number; y: number }; onPick: (c: string) => void; onClose: () => void; name?: string; onRename?: (n: string) => void; onDelete?: () => void }) {
  const [mine, setMine] = useState<string[]>(() => readPref('pl.myColors', []));
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const off = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    window.addEventListener('pointerdown', off, true);
    return () => window.removeEventListener('pointerdown', off, true);
  }, [onClose]);
  const left = Math.min(Math.max(12, at.x), window.innerWidth - 292);
  const top = Math.min(Math.max(12, at.y), window.innerHeight - 300);
  return (
    <div ref={ref} className="pl-pop" style={{ left, top }} role="dialog" aria-label="색 고르기">
      {onRename && (
        <div className="pl-pop__name">
          <input defaultValue={name} maxLength={12} aria-label="형광펜 이름" onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== name) onRename(v); }} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
          {onDelete && <button type="button" className="pl-pop__del" onClick={onDelete}>삭제</button>}
        </div>
      )}
      <div className="pl-pop__grid">
        {PRESETS.map((c) => <button type="button" key={c} aria-label={c} className={c === value ? 'on' : ''} style={{ background: c }} onClick={() => onPick(c)} />)}
      </div>
      <div className="pl-pop__mine">
        {mine.map((c) => <button type="button" key={c} aria-label={c} className={c === value ? 'on' : ''} style={{ background: c }} onClick={() => onPick(c)} />)}
        <label className="pl-pop__add" aria-label="내 색 추가">
          <input type="color" defaultValue={value} onChange={(e) => {
            const c = e.target.value;
            const next = [c, ...mine.filter((x) => x !== c)].slice(0, 11);
            setMine(next); writePref('pl.myColors', next); onPick(c);
          }} />
          <svg viewBox="0 0 24 24" aria-hidden><path d="M12 6v12M6 12h12" /></svg>
        </label>
      </div>
    </div>
  );
}



function dayMinute(iso: string, resetHour: number) {
  const d = new Date(new Date(iso).getTime() + 9 * 3600_000);
  const m = d.getUTCHours() * 60 + d.getUTCMinutes();
  return m < resetHour * 60 ? m + 1440 : m;
}
/** The coloured-in plan, minute by minute (a box can be coloured only partly). */
const toCells = (plan: Block[]) => { const m = new Map<number, string>(); for (const b of plan) for (let x = Math.round(b.s); x < b.e; x += 1) m.set(x, b.subject); return m; };
function toBlocks(cells: Map<number, string>): Block[] {
  const out: Block[] = [];
  for (const m of [...cells.keys()].sort((a, b) => a - b)) {
    const subject = cells.get(m)!;
    const last = out[out.length - 1];
    if (last && last.e === m && last.subject === subject) last.e = m + 1; else out.push({ s: m, e: m + 1, subject });
  }
  return out;
}
/** Per 10-minute box: its colour, and which part of it is coloured (0..1 from the left). */
function boxesOf(fine: Map<number, string>) {
  const out = new Map<number, string>(); const part = new Map<number, [number, number]>();
  for (const [m, subject] of fine) {
    const c = Math.floor(m / STEP) * STEP;
    if (!out.has(c) || m - c < (part.get(c)?.[0] ?? 1) * STEP) out.set(c, subject);
    const [l, r] = part.get(c) ?? [1, 0];
    part.set(c, [Math.min(l, (m - c) / STEP), Math.max(r, (m - c + 1) / STEP)]);
  }
  for (const [c, [l, r]] of part) if (l <= 0 && r >= 1) part.delete(c);
  return { boxes: out, part };
}

/* Page ----------------------------------------------------------------------------------- */

/** Every task is written at one size (long ones take two lines); only a long subject name is written smaller. */
const fitSize = (text: string, cat = false) => {
  const n = [...text].length;
  if (cat) return n <= 5 ? '2.05cqw' : '1.7cqw';
  return '2.25cqw';
};
function compactTaskTitle(title: string, category: string, pageFrom?: number | null, pageTo?: number | null, materialRange?: string | null) {
  let value = title.trim().replace(/^(?:숙제|할 일)\s*[:·|：-]\s*/u, '');
  const cat = category.trim();
  if (cat) {
    for (const prefix of [cat + ' · ', cat + ' | ', cat + ': ', cat + ' ']) {
      if (value.startsWith(prefix)) { value = value.slice(prefix.length); break; }
    }
  }
  const range = (materialRange ?? '').trim() || (pageTo != null
    ? (pageFrom != null && pageFrom !== pageTo ? `${pageFrom}–${pageTo}쪽` : `${pageTo}쪽`)
    : '');
  const hasRange = pageTo != null && (pageFrom != null && pageFrom !== pageTo
    ? new RegExp(`${pageFrom}\\s*[–~-]\\s*${pageTo}`).test(value)
    : new RegExp(`${pageTo}\\s*(?:쪽|p)?`, 'i').test(value));
  if (range && !hasRange && !value.includes(range)) {
    const part = value.match(/\s*\(\d+\/\d+\)$/u)?.[0] ?? '';
    value = `${value.slice(0, value.length - part.length).trim()} · ${range}${part}`;
  }
  return value.replace(/\s+/g, ' ').trim();
}
/**
 * A name as it is written on the planner. In the task list the academy or homework name in front stays
 * (keepFront); on the timetable only the book and its range are written. Bracketed notes such as "(2026년도 고2 적용)",
 * filler words and the subject already shown beside it are left out.
 */
function shortTitle(title: string, subject = '', keepFront = false) {
  let parts = title.split(/\s*[·|]\s*/).map((x) => x.trim()).filter(Boolean);
  // A page range added after the name stays; the academy or homework name in front goes.
  const tail = parts.length > 1 && /^\d[\d\s,–~-]*(쪽|회차)?(까지)?$/u.test(parts[parts.length - 1]) ? parts.pop()! : '';
  if (parts.length > 1 && !keepFront) parts = parts.slice(1);
  if (tail) parts.push(tail);
  let t = parts.join(' ').replace(/\s*[([（][^)\]）]*[)\]）]/gu, ' ').replace(/(^|\s)(고등|중등|고등학교|중학교)(?=\s)/gu, ' ')
    .replace(/\s*\(\d+\/\d+\)\s*$/u, '').replace(/\s+/g, ' ').trim();
  if (subject && t.startsWith(`${subject} `)) t = t.slice(subject.length + 1).trim();
  return t || title.trim();
}
/**
 * A timetable box is small, so the name is shortened until all of it fits the boxes it spans:
 * whole short name, then book + range, then the book alone, and smaller two-line writing before anything is cut.
 */
const labelLen = (x: string) => [...x].reduce((n, ch) => n + (/[\d\s,–~\-+.]/u.test(ch) ? 0.55 : 1), 0);
/** Schedule entries (classes, academies, calendar) keep their whole name; only task names are shortened. */
const isRawLabel = (id: string) => /^(lesson|recurring|event|external|calendar|academy|school|meal|lunch)-/.test(id) || (/^[a-z]+-/.test(id) && !id.startsWith('task-'));
function labelTries(title: string, tone: string, raw = false) {
  if (raw) { const whole = title.replace(/\s+/g, ' ').trim(); const head = whole.split(/\s*[·|([]\s*|\s+/u)[0]; return [...new Set([whole, head].filter(Boolean))]; }
  // From the whole short name down to the shortest thing that still says what it is: book and pages, then the book.
  // "이샘 한국사 숙제 기출픽 한국사": the homework is the book after "숙제"; who gave it comes first and can go.
  const t = shortTitle(title, tone).replace(/(쪽|회차)?까지$/u, '').replace(/^.*?숙제\s+(?=\S)/u, '').trim();
  // The range is a number standing on its own ("2회", "10-20"), the last one; digits inside a name ("매3비") are the name.
  const all = [...t.matchAll(/(?:^|\s)(\d+(?:\s*[–~-]\s*\d+)?(?:\s*,\s*\d+(?:\s*[–~-]\s*\d+)?)*(?:회차|회|강|쪽|일째|차|단원)?)(?=\s|$)/gu)];
  const m = all.length ? all[all.length - 1] : null;
  const range = m && (m.index ?? 0) > 0 ? m[1].trim() : '';
  const name = range ? t.slice(0, m!.index).trim() : t;
  // The book's own name is its first word ("매3비", "쎈"); the words after it ("매일 지문 3개씩 공부하는 …") describe it.
  const first = name.split(' ')[0] ?? name;
  // A short name keeps its second word ("쎈 수학"); a long description drops straight to the book's name.
  const words = name.split(' ');
  const two = words.length <= 3 ? words.slice(0, 2).join(' ') : '';
  // A book in parts keeps which part it is ("개념편", "유형편"): without it the name says nothing.
  const part = words.slice(1).find((w) => /편$/u.test(w)) ?? '';
  const withPart = part ? `${first} ${part}` : '';
  return [...new Set([
    t,
    two && !part ? (range ? `${two} ${range}` : two) : '',
    withPart && range ? `${withPart} ${range}` : '',
    withPart && range ? `${part} ${range}` : '',
    !part && range ? `${first} ${range}` : '',
    withPart, part, first,
  ].filter(Boolean))];
}
/** Subjects that belong together share one colour family: 대수, 공통수학1 and 수학 are all 수학. */
const FAMILIES: [string, RegExp][] = [
  ['수학', /수학|대수|미적|기하|확률|통계|수[1-2ⅠⅡ]|쎈|개념\+유형/u],
  ['국어', /국어|문학|독서|화법|작문|언어|매체|비문학|문법/u],
  ['영어', /영어|영단어|영문|독해|english/iu],
  ['역사', /역사|한국사|세계사|동아시아/u],
  ['사회', /사회|지리|윤리|정치|경제|법과|도덕/u],
  ['과학', /과학|물리|화학|생명|지구|생물/u],
  ['정보', /정보|코딩|프로그래밍|인공지능/u],
];
const family = (name: string) => FAMILIES.find(([, re]) => re.test(name))?.[0] ?? name;
const taskCat = (t: PTask) => (t.subject && (t.category === '숙제' || t.routine_id) ? t.subject : t.category && !['할 일', '숙제'].includes(t.category) ? t.category : t.subject) || '';
/** The n-th item of a subject gets a neighbouring shade of that subject's colour: same family, not the same colour. */
function shade(hex: string, n: number) {
  if (!n || !/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  const r = parseInt(hex.slice(1, 3), 16) / 255; const g = parseInt(hex.slice(3, 5), 16) / 255; const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b); const l = (max + min) / 2;
  let h = 0; let s = 0;
  if (max !== min) {
    const d = max - min; s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6;
  }
  const steps = [[0, 0], [-0.13, 14], [0.09, -14], [-0.2, 26], [0.14, -26], [-0.07, 36]];
  const [dl, dh] = steps[n % steps.length];
  const L = Math.min(0.9, Math.max(0.35, l + dl)); const H = ((h * 360 + dh + 360) % 360) / 360; const S = Math.min(1, s * (dl < 0 ? 1.1 : 0.95));
  const f = (p: number, q: number, t: number) => { if (t < 0) t += 1; if (t > 1) t -= 1; if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 1 / 2) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; };
  const q = L < 0.5 ? L * (1 + S) : L + S - L * S; const p = 2 * L - q;
  const to = (x: number) => Math.round(x * 255).toString(16).padStart(2, '0');
  return `#${to(f(p, q, H + 1 / 3))}${to(f(p, q, H))}${to(f(p, q, H - 1 / 3))}`;
}
const hm = (m: number) => ({ h: Math.floor(m / 60), m: String(m % 60).padStart(2, '0') });
const WD_EN = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

/* Planner: one day per page; in landscape yesterday and today lie open side by side --------- */
export default function Planner() {
  const { settings } = useSession();
  const today = todayKST();
  const navigate = useNavigate();
  const [date, setDate] = useState(today);
  const [turn, setTurn] = useState<'next' | 'prev' | null>(null);
  const [tool, setTool] = useState<Tool>('pen');
  const [pens, setPens] = useState<string[]>(() => readPref('pl.pens', PENS));
  const [slot, setSlot] = useState(0);
  const color = pens[slot] ?? PENS[0];
  const [size, setSize] = useState(SIZES[0]);
  const [markers, setMarkers] = useState<string[]>(() => readPref('pl.markers', MARKERS));
  const [mslot, setMslot] = useState(0);
  const redo = useRef<{ date: string; strokes: Stroke[] }[]>([]);
  const [hls, setHls] = useState<Hl[]>(() => readPref('pl.hl2', []));
  const [hl, setHl] = useState(0);
  const [typing, setTyping] = useState(false);
  const [fingerDraw, setFingerDraw] = useState(false);
  const [dateColor, setDateColor] = useState<string>(() => readPref('pl.dateColor', '#d64545'));
  const [pop, setPop] = useState<{ kind: 'pen' | 'marker' | 'date' | 'hl'; x: number; y: number } | null>(null);
  const undo = useRef<{ date: string; strokes: Stroke[] }[]>([]);
  const [, bump] = useState(0);
  const inkApi = useRef<Record<string, InkApi>>({});

  const go = (to: string) => { if (to === date) return; setTurn(to > date ? 'next' : 'prev'); setDate(to); };
  useEffect(() => { if (!turn) return; const t = window.setTimeout(() => setTurn(null), 420); return () => window.clearTimeout(t); }, [turn, date]);
  // A swipe across the paper with one finger turns the page.
  const swipe = useRef<{ x: number; y: number; id: number } | null>(null);

  const pen = tool === 'marker' ? { tool, color: `${markers[mslot] ?? MARKERS[0]}66`, size: 9, fingerDraw } : { tool, color, size, fingerDraw };
  const doUndo = useCallback(() => {
    const last = undo.current.pop();
    if (!last) return;
    const api = inkApi.current[last.date];
    if (api) { redo.current.push({ date: last.date, strokes: api.get() }); api.set(last.strokes, false); }
    bump((n) => n + 1);
  }, []);
  const doRedo = useCallback(() => {
    const next = redo.current.pop();
    if (!next) return;
    const api = inkApi.current[next.date];
    if (api) { undo.current.push({ date: next.date, strokes: api.get() }); api.set(next.strokes, false); }
    bump((n) => n + 1);
  }, []);
  // Two fingers tapped together undo, three redo, the way note apps do it (web pages cannot hear the Pencil's own double-tap or squeeze).
  useEffect(() => {
    let tap: { n: number; at: number; x: number; y: number; moved: boolean } | null = null;
    const fingers = (e: TouchEvent) => [...e.touches].filter((t) => (t as Touch & { touchType?: string }).touchType !== 'stylus');
    const start = (e: TouchEvent) => {
      const f = fingers(e);
      if (f.length >= 2) tap = { n: Math.max(tap?.n ?? 0, f.length), at: tap?.at ?? Date.now(), x: f[0].clientX, y: f[0].clientY, moved: false };
    };
    const move = (e: TouchEvent) => { const f = fingers(e); if (tap && f[0] && Math.hypot(f[0].clientX - tap.x, f[0].clientY - tap.y) > 12) tap.moved = true; };
    const end = (e: TouchEvent) => {
      if (!tap || fingers(e).length) return;
      const t = tap; tap = null;
      if (t.moved || Date.now() - t.at > 350) return;
      if (t.n === 2) doUndo(); else if (t.n >= 3) doRedo();
    };
    window.addEventListener('touchstart', start, { passive: true });
    window.addEventListener('touchmove', move, { passive: true });
    window.addEventListener('touchend', end);
    return () => { window.removeEventListener('touchstart', start); window.removeEventListener('touchmove', move); window.removeEventListener('touchend', end); };
  }, [doUndo, doRedo]);
  const pushUndo = useCallback((d: string, prev: Stroke[]) => { undo.current.push({ date: d, strokes: prev }); if (undo.current.length > 80) undo.current.shift(); redo.current = []; bump((n) => n + 1); }, []);
  const saveHls = (next: Hl[]) => { setHls(next); writePref('pl.hl2', next); };
  // Highlighters start empty and come from the subjects written beside the tasks, in the colour of their lines.
  const qcTop = useQueryClient();
  const dayQ = useQuery({ queryKey: ['planner', date], queryFn: () => fetchDay(qcTop, date), staleTime: 0 });
  const brushes = useMemo<Hl[]>(() => {
    const names = new Set(hls.map((h) => h.name));
    const extra: Hl[] = [];
    const add = (n?: string | null) => { const v = (n ?? '').trim(); if (v && v !== '할 일' && !names.has(v)) { names.add(v); extra.push({ name: v, color: hls.find((h) => family(h.name) === family(v))?.color ?? subjectColor(settings.subjects, family(v)) }); } };
    for (const t of dayQ.data?.tasks ?? []) add(t.subject && (t.category === '숙제' || t.routine_id) ? t.subject : t.category === '숙제' ? '' : t.category);
    for (const l of dayQ.data?.lines ?? []) add(l.cat);
    return [...hls, ...extra];
  }, [hls, dayQ.data?.tasks, dayQ.data?.lines, settings.subjects]); // eslint-disable-line react-hooks/exhaustive-deps
  // Editing a subject brush saves it as one of your highlighters.
  const saveBrush = (i: number, patchH: Partial<Hl>) => {
    if (i < hls.length) saveHls(hls.map((h, j) => (j === i ? { ...h, ...patchH } : h)));
    else saveHls([...hls, { ...brushes[i], ...patchH }]);
  };
  const pages = [date];

  return (
    <div className="pl">
      <aside className="pl-rail" aria-label="플래너 도구">
        <div className="pl-rail__group">
          <button type="button" aria-label="플래너 닫기" onClick={() => { if (window.history.length > 1) navigate(-1); else navigate('/'); }}><X /></button>
        </div>
        <div className="pl-rail__group">
          <button type="button" aria-label="전날" onClick={() => go(addDays(date, -1))}><ChevronLeft /></button>
          <button type="button" className={`pl-rail__today${date === today ? ' on' : ''}`} onClick={() => go(today)}>오늘</button>
          <button type="button" aria-label="다음날" onClick={() => go(addDays(date, 1))}><ChevronRight /></button>
        </div>
        <div className="pl-rail__group">
          <button type="button" aria-label="펜" aria-pressed={tool === 'pen'} className={tool === 'pen' ? 'on' : ''} onClick={() => setTool('pen')}><PenLine /></button>
          {tool === 'pen' && pens.map((c, i) => (
            <button type="button" key={i} aria-label={slot === i ? '이 펜 색 바꾸기' : '펜 색'} aria-pressed={slot === i} className={`pl-swatch${slot === i ? ' on' : ''}`}
              onClick={(e) => { if (slot === i) { const r = e.currentTarget.getBoundingClientRect(); setPop({ kind: 'pen', x: r.right + 10, y: r.top - 20 }); } else setSlot(i); }}>
              <i style={{ background: c }} />
            </button>
          ))}
          {tool === 'pen' && <button type="button" aria-label={size === SIZES[0] ? '굵게 쓰기' : '가늘게 쓰기'} className="pl-size" onClick={() => setSize(size === SIZES[0] ? SIZES[1] : SIZES[0])}><i style={{ width: size * 2.6, height: size * 2.6 }} /></button>}
          <button type="button" aria-label="형광펜" aria-pressed={tool === 'marker'} className={tool === 'marker' ? 'on' : ''} onClick={() => setTool('marker')}><Highlighter /></button>
          {tool === 'marker' && markers.map((c, i) => (
            <button type="button" key={`m${i}`} aria-label={mslot === i ? '이 형광펜 색 바꾸기' : '형광펜 색'} aria-pressed={mslot === i} className={`pl-swatch is-marker${mslot === i ? ' on' : ''}`}
              onClick={(e) => { if (mslot === i) { const r = e.currentTarget.getBoundingClientRect(); setPop({ kind: 'marker', x: r.right + 10, y: r.top - 20 }); } else setMslot(i); }}>
              <i style={{ background: c }} />
            </button>
          ))}
          <button type="button" aria-label="지우개" aria-pressed={tool === 'eraser'} className={tool === 'eraser' ? 'on' : ''} onClick={() => setTool('eraser')}><Eraser /></button>
          <button type="button" aria-label="시간 칠하기" aria-pressed={tool === 'hl'} className={tool === 'hl' ? 'on' : ''} onClick={() => setTool('hl')}><Clock /></button>
        </div>
        <div className="pl-rail__group">
          <button type="button" aria-label="되돌리기" disabled={!undo.current.length} onClick={doUndo}><Undo2 /></button>
          <button type="button" aria-label="다시 하기" disabled={!redo.current.length} onClick={doRedo}><Redo2 /></button>
          <button type="button" aria-label="글자로 쓰기" aria-pressed={typing} className={typing ? 'on' : ''} onClick={() => setTyping(!typing)}><Type /></button>
          <button type="button" aria-label="손가락으로 쓰기" aria-pressed={fingerDraw} className={fingerDraw ? 'on' : ''} onClick={() => setFingerDraw(!fingerDraw)}><Hand /></button>
        </div>
      </aside>
      {tool === 'hl' && (
        <div className="pl-labels" role="radiogroup" aria-label="형광펜">
          {brushes.map((h, i) => (
            <button type="button" role="radio" aria-checked={hl === i} key={`${h.name}-${i}`} className={hl === i ? 'on' : ''} style={{ '--sc': h.color } as React.CSSProperties}
              onClick={(e) => { if (hl === i) { const r = e.currentTarget.getBoundingClientRect(); setPop({ kind: 'hl', x: r.left, y: r.top - 330 }); } else setHl(i); }}>
              <i />{h.name}
            </button>
          ))}
          {brushes.length < 16 && hls.length < 12 && <button type="button" className="pl-labels__add" aria-label="형광펜 추가" onClick={() => { const n = [...hls, { name: `형광펜 ${hls.length + 1}`, color: PRESETS[(hls.length * 5) % PRESETS.length] }]; saveHls(n); setHl(n.length - 1); }}>+</button>}
        </div>
      )}
      {pop && (
        <ColorPop value={pop.kind === 'pen' ? color : pop.kind === 'marker' ? markers[mslot] : pop.kind === 'date' ? dateColor : brushes[hl]?.color ?? '#8fd3c7'} at={pop} onClose={() => setPop(null)}
          name={pop.kind === 'hl' ? brushes[hl]?.name : undefined}
          onRename={pop.kind === 'hl' ? (name) => saveBrush(hl, { name }) : undefined}
          onDelete={pop.kind === 'hl' && hl < hls.length && hls.length > 1 ? () => { saveHls(hls.filter((_, i) => i !== hl)); setHl(0); setPop(null); } : undefined}
          onPick={(c) => {
            if (pop.kind === 'pen') { const next = pens.map((x, i) => (i === slot ? c : x)); setPens(next); writePref('pl.pens', next); setPop(null); }
            else if (pop.kind === 'marker') { const next = markers.map((x, i) => (i === mslot ? c : x)); setMarkers(next); writePref('pl.markers', next); setPop(null); }
            else if (pop.kind === 'date') { setDateColor(c); writePref('pl.dateColor', c); setPop(null); }
            else saveBrush(hl, { color: c });
          }} />
      )}
      <Zoom>
        <div
          className={`pl-book${turn ? ` is-turn-${turn}` : ''}`}
          onPointerDown={(e) => { if (e.pointerType === 'touch' && !fingerDraw && tool !== 'hl') swipe.current = { x: e.clientX, y: e.clientY, id: e.pointerId }; }}
          onPointerUp={(e) => {
            const s = swipe.current; swipe.current = null;
            if (!s || s.id !== e.pointerId) return;
            const dx = e.clientX - s.x; const dy = e.clientY - s.y;
            if (Math.abs(dx) > 90 && Math.abs(dx) > Math.abs(dy) * 2) go(addDays(date, dx < 0 ? 1 : -1));
          }}
          onPointerCancel={() => { swipe.current = null; }}
        >
          {pages.map((d) => (
            <DayPage key={d} date={d} today={today} pen={pen} typing={typing} subjects={settings.subjects} resetHour={settings.dayResetHour ?? 4}
              hls={brushes} hl={tool === 'hl' ? brushes[hl] ?? null : null} dateColor={dateColor}
              className=""
              onDateColor={(x, y) => setPop({ kind: 'date', x, y })}
              registerInk={(api) => { inkApi.current[d] = api; }} pushUndo={pushUndo} />
          ))}
        </div>
      </Zoom>
    </div>
  );
}

/**
 * Two fingers pinch the notebook in and out and move it, like a photo (only this page zooms; Ctrl + wheel on a computer).
 * The notebook always scrolls inside its own box, so zooming never makes the page jump.
 */
function Zoom({ children }: { children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [base, setBase] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [height, setHeight] = useState<number | null>(null);
  const scaleRef = useRef(1); scaleRef.current = scale;
  useLayoutEffect(() => {
    const el = box.current; const c = content.current;
    if (!el || !c) return;
    const measure = () => {
      if (scaleRef.current === 1) setBase({ w: el.clientWidth, h: c.offsetHeight });
      const top = el.getBoundingClientRect().top + window.scrollY;
      const bar = window.matchMedia('(max-width: 1024px)').matches ? 92 : 12;
      setHeight(Math.max(320, window.innerHeight - top - bar));
    };
    measure();
    const ro = new ResizeObserver(measure); ro.observe(el); ro.observe(c);
    window.addEventListener('resize', measure);
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
  }, []);
  useEffect(() => {
    const el = box.current; if (!el) return;
    let g: { dist: number; scale: number; px: number; py: number } | null = null;
    const fingers = (e: TouchEvent) => [...e.touches].filter((t) => (t as Touch & { touchType?: string }).touchType !== 'stylus');
    const mid = (f: Touch[]) => { const r = el.getBoundingClientRect(); return { x: (f[0].clientX + f[1].clientX) / 2 - r.left, y: (f[0].clientY + f[1].clientY) / 2 - r.top }; };
    const onStart = (e: TouchEvent) => {
      const f = fingers(e);
      if (f.length !== 2) { g = null; return; }
      const m = mid(f);
      // The point of the paper under the fingers, in unzoomed paper units.
      g = { dist: Math.hypot(f[0].clientX - f[1].clientX, f[0].clientY - f[1].clientY), scale: scaleRef.current, px: (el.scrollLeft + m.x) / scaleRef.current, py: (el.scrollTop + m.y) / scaleRef.current };
    };
    const onMove = (e: TouchEvent) => {
      const f = fingers(e);
      if (!g || f.length !== 2) return;
      e.preventDefault();
      const dist = Math.hypot(f[0].clientX - f[1].clientX, f[0].clientY - f[1].clientY);
      const next = Math.min(3, Math.max(1, g.scale * (dist / g.dist)));
      const m = mid(f);
      scaleRef.current = next;
      setScale(next);
      // Keep that same point of the paper under the fingers while they move and spread.
      const gx = g.px; const gy = g.py;
      requestAnimationFrame(() => { el.scrollLeft = gx * next - m.x; el.scrollTop = gy * next - m.y; });
    };
    const onEnd = (e: TouchEvent) => {
      if (fingers(e).length >= 2) return;
      g = null;
      if (scaleRef.current < 1.06 && scaleRef.current !== 1) { scaleRef.current = 1; setScale(1); }
    };
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const mx = e.clientX - r.left; const my = e.clientY - r.top;
      const px = (el.scrollLeft + mx) / scaleRef.current; const py = (el.scrollTop + my) / scaleRef.current;
      const next = Math.min(3, Math.max(1, scaleRef.current * Math.exp(-e.deltaY / 200)));
      scaleRef.current = next; setScale(next);
      requestAnimationFrame(() => { el.scrollLeft = px * next - mx; el.scrollTop = py * next - my; });
    };
    const noGesture = (e: Event) => e.preventDefault();
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('gesturestart', noGesture);
    el.addEventListener('gesturechange', noGesture);
    return () => {
      el.removeEventListener('touchstart', onStart); el.removeEventListener('touchmove', onMove); el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd); el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', noGesture); el.removeEventListener('gesturechange', noGesture);
    };
  }, []);
  const zoomed = scale > 1.001 && base.w > 0;
  return (
    <div ref={box} className={`pl-zoom${zoomed ? ' is-zoomed' : ''}`} style={height ? { height } : undefined}>
      <div className="pl-zoom__inner" style={zoomed ? { width: base.w * scale, height: base.h * scale } : undefined}>
        <div ref={content} style={zoomed ? { width: base.w, transform: `scale(${scale})`, transformOrigin: '0 0' } : undefined}>{children}</div>
      </div>
      {zoomed && <button type="button" className="pl-zoom__reset" onClick={() => { scaleRef.current = 1; setScale(1); }}>{Math.round(scale * 100)}%</button>}
    </div>
  );
}


/* Paper with an ink layer ---------------------------------------------------------------- */
const pathCache = new WeakMap<number[][], { scale: number; path: Path2D | null }>();
/** A finished stroke's outline is worked out once per size and kept. */
function cachedPath(s: Stroke, scale: number, flat: boolean) {
  const hit = pathCache.get(s.p);
  if (hit && hit.scale === scale) return hit.path;
  const path = strokePath(s.p, s.w, scale, flat);
  pathCache.set(s.p, { scale, path });
  return path;
}
function strokePath(points: number[][], w: number, scale: number, flat = false) {
  const real = points.some((p) => p[2] != null && p[2] !== 50);
  // Pencil pressure only nudges the width (about ±25%), so small letters stay even and readable.
  const press = (p: number | undefined) => 0.5 + (Math.min(100, Math.max(0, p ?? 50)) - 50) / 100 * 0.5;
  const outline = getStroke(points.map(([x, y, p]) => [x * scale, y * scale, press(p)]), flat
    ? { size: w * scale * 2.2, thinning: 0, smoothing: 0.5, streamline: 0.55, simulatePressure: false, start: { cap: false }, end: { cap: false } }
    : { size: w * scale * 2.3, thinning: real ? 0.32 : 0.3, smoothing: 0.6, streamline: 0.4, simulatePressure: !real, start: { taper: 0, cap: true }, end: { taper: 0, cap: true } });
  if (!outline.length) return null;
  const path = new Path2D();
  path.moveTo(outline[0][0], outline[0][1]);
  for (let i = 1; i < outline.length - 1; i += 1) {
    const [x0, y0] = outline[i]; const [x1, y1] = outline[i + 1];
    path.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
  }
  path.closePath();
  return path;
}

function Paper({ strokes, pen, onInk, className = '', children }: { strokes: Stroke[]; pen: { tool: Tool; color: string; size: number; fingerDraw: boolean; typing?: boolean }; onInk: (s: Stroke[]) => void; className?: string; children: React.ReactNode }) {
  const holdTimer = useRef(0); const anchor = useRef<[number, number] | null>(null); const snapped = useRef(false);
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef<Stroke | null>(null);
  const statusTarget = useRef<HTMLButtonElement | null>(null);
  const erasing = useRef<Stroke[] | null>(null);
  const penRef = useRef(pen); penRef.current = pen;
  const strokesRef = useRef(strokes); strokesRef.current = strokes;

  // Finished strokes are drawn once into a cached layer; while the pen moves only the live stroke is added on top,
  // so writing stays smooth however full the page gets.
  const cache = useRef<{ canvas: HTMLCanvasElement; key: unknown; w: number; h: number } | null>(null);
  const paint = (ctx: CanvasRenderingContext2D, list: Stroke[], scale: number, fresh = false) => {
    const pathOf = (s: Stroke, flat: boolean) => (fresh ? strokePath(s.p, s.w, scale, flat) : cachedPath(s, scale, flat));
    ctx.globalCompositeOperation = 'multiply';
    for (const s of list) if (isMarker(s.c)) { const path = pathOf(s, true); if (path) { ctx.fillStyle = s.c; ctx.fill(path); } }
    ctx.globalCompositeOperation = 'source-over';
    for (const s of list) if (!isMarker(s.c)) { const path = pathOf(s, false); if (path) { ctx.fillStyle = s.c; ctx.fill(path); } }
  };
  const draw = useCallback(() => {
    const el = wrap.current; const cv = canvas.current;
    if (!el || !cv) return;
    const w = el.clientWidth; const h = el.clientHeight;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const W = Math.round(w * dpr); const H = Math.round(h * dpr);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const ctx = cv.getContext('2d'); if (!ctx) return;
    const scale = w / 1000;
    const base = erasing.current ?? strokesRef.current;
    let c = cache.current;
    const prev = c?.key as Stroke[] | undefined;
    // One stroke added: draw just that one onto what is already there.
    if (c && prev && c.w === W && c.h === H && base.length === prev.length + 1 && (prev.length === 0 || base[prev.length - 1] === prev[prev.length - 1]) && base[0] === (prev[0] ?? base[0])) {
      const octx = c.canvas.getContext('2d');
      if (octx) { octx.setTransform(dpr, 0, 0, dpr, 0, 0); paint(octx, [base[base.length - 1]], scale); c.key = base; }
    }
    if (!c || c.key !== base || c.w !== W || c.h !== H) {
      const off = c?.canvas ?? document.createElement('canvas');
      off.width = W; off.height = H;
      const octx = off.getContext('2d');
      if (octx) { octx.setTransform(dpr, 0, 0, dpr, 0, 0); octx.clearRect(0, 0, w, h); paint(octx, base, scale); }
      c = cache.current = { canvas: off, key: base, w: W, h: H };
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(c.canvas, 0, 0);
    if (live.current) { ctx.setTransform(dpr, 0, 0, dpr, 0, 0); paint(ctx, [live.current], scale, true); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // While the pen moves, the screen is redrawn once per frame however many points arrive.
  const frame = useRef(0);
  const drawSoon = useCallback(() => { if (!frame.current) frame.current = requestAnimationFrame(() => { frame.current = 0; draw(); }); }, [draw]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  useLayoutEffect(() => { draw(); }, [strokes, draw]);
  useEffect(() => {
    const el = wrap.current; if (!el) return;
    const ro = new ResizeObserver(() => draw()); ro.observe(el);
    // Apple Pencil must never scroll the page; fingers still do.
    const stopStylus = (e: TouchEvent) => {
      // Text mode: the Pencil writes into the fields and iPadOS turns the handwriting into text, so nothing is held back.
      if (penRef.current.typing) return;
      const t = e.touches[0] as Touch & { touchType?: string };
      // While the Pencil is writing, a resting palm must not scroll the page either.
      if ((t?.touchType === 'stylus' && !(e.target as HTMLElement).closest('input, textarea, button')) || live.current || erasing.current) e.preventDefault();
    };
    el.addEventListener('touchstart', stopStylus, { passive: false });
    el.addEventListener('touchmove', stopStylus, { passive: false });
    return () => { ro.disconnect(); el.removeEventListener('touchstart', stopStylus); el.removeEventListener('touchmove', stopStylus); };
  }, [draw]);

  const rect = useRef<DOMRect | null>(null);
  const point = (e: { clientX: number; clientY: number; pointerType: string; pressure: number }) => {
    const r = rect.current ?? wrap.current!.getBoundingClientRect();
    const k = 1000 / r.width;
    return [Math.round((e.clientX - r.left) * k * 10) / 10, Math.round((e.clientY - r.top) * k * 10) / 10, e.pointerType === 'pen' ? Math.round((e.pressure || 0.5) * 100) : 50];
  };
  const eraseAt = (x: number, y: number) => {
    const src = erasing.current ?? strokesRef.current;
    const r = 14;
    const next = src.filter((s) => !s.p.some(([px, py]) => (px - x) ** 2 + (py - y) ** 2 < r * r));
    if (next.length !== src.length) { erasing.current = next; drawSoon(); }
  };
  const rubbed = useRef(new Set<Element>());
  const eraseMark = (x: number, y: number) => {
    const hit = document.elementFromPoint(x, y);
    const cell = hit?.closest('[data-m].on');
    if (cell && !rubbed.current.has(cell)) { rubbed.current.add(cell); cell.dispatchEvent(new CustomEvent('planner:erase-cell', { bubbles: true })); }
    const el = hit?.closest('[data-mark-target][data-mark]');
    if (!el || rubbed.current.has(el)) return;
    rubbed.current.add(el); el.dispatchEvent(new CustomEvent('planner:erase-mark'));
  };
  const onDown = (e: React.PointerEvent) => {
    const p = penRef.current;
    // Keyboard mode and pen mode never mix: while typing, the Pencil only taps.
    if (p.typing) return;
    if (p.tool === 'hl') return;
    const target = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-mark-target]');
    // Apple Pencil never activates a status control: it must draw a symbol inside that exact box.
    if (target && e.pointerType === 'pen') {
      e.preventDefault(); e.stopPropagation(); statusTarget.current = target;
    } else if ((e.target as HTMLElement).closest('[data-hit], input, textarea, button')) return;
    if (e.pointerType !== 'pen' && !(p.fingerDraw || e.pointerType === 'mouse')) return;
    e.preventDefault();
    wrap.current?.setPointerCapture(e.pointerId);
    rect.current = wrap.current?.getBoundingClientRect() ?? null;
    const pt = point(e);
    if (p.tool === 'eraser') { erasing.current = strokesRef.current; rubbed.current = new Set(); eraseAt(pt[0], pt[1]); eraseMark(e.clientX, e.clientY); return; }
    live.current = { c: p.color, w: p.size, p: [pt] };
    draw();
  };
  const onMove = (e: React.PointerEvent) => {
    if (!live.current && !erasing.current) return;
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
    for (const ev of events.length ? events : [e.nativeEvent]) {
      const pt = point(ev);
      if (erasing.current) { eraseAt(pt[0], pt[1]); eraseMark(ev.clientX, ev.clientY); }
      else if (live.current) {
        if (snapped.current) live.current.p[live.current.p.length - 1] = [pt[0], pt[1], 50];
        else live.current.p.push(pt);
        // Holding the pen still at the end of a line straightens it, as in note apps; keep holding to aim the end.
        const a = anchor.current;
        if (!a || Math.hypot(pt[0] - a[0], pt[1] - a[1]) > 5) {
          anchor.current = [pt[0], pt[1]];
          window.clearTimeout(holdTimer.current);
          if (!snapped.current) holdTimer.current = window.setTimeout(() => {
            const l = live.current; if (!l || l.p.length < 6) return;
            const f = l.p[0]; const e2 = l.p[l.p.length - 1];
            if (Math.hypot(e2[0] - f[0], e2[1] - f[1]) < 45) return;
            l.p = [[f[0], f[1], 50], [e2[0], e2[1], 50]]; snapped.current = true; navigator.vibrate?.(8); drawSoon();
          }, 520);
        }
      }
    }
    if (live.current) drawSoon();
  };
  const onUp = () => {
    window.clearTimeout(holdTimer.current); anchor.current = null; snapped.current = false; rect.current = null;
    cancelAnimationFrame(frame.current); frame.current = 0;
    if (live.current) {
      const s = live.current; live.current = null;
      if (s.p.length === 1) s.p.push([s.p[0][0] + 0.5, s.p[0][1] + 0.5, s.p[0][2]]);
      const points = s.p;
      const xs = points.map((v) => v[0]), ys = points.map((v) => v[1]);
      const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
      const width = maxX - minX, height = maxY - minY;
      let target = statusTarget.current;
      statusTarget.current = null;
      // A mark started just outside its box (a circle begun at the edge) still belongs to the box under its middle.
      if (!target && width < 130 && height < 110) {
        const page = wrap.current?.getBoundingClientRect();
        if (page && page.width > 0) {
          const k = page.width / 1000;
          const cx = page.left + (minX + width / 2) * k, cy = page.top + (minY + height / 2) * k;
          target = (document.elementsFromPoint(cx, cy).map((el) => el.closest<HTMLButtonElement>('[data-mark-target]')).find(Boolean) ?? null);
        }
      }
      let recognized: Mark | null = target || (width < 130 && height < 110) ? classifyStroke(points) : null;
      const consumed = new Set<Stroke>();
      if (target) {
        const page = wrap.current?.getBoundingClientRect();
        const box = target.getBoundingClientRect();
        if (page && page.width > 0) {
          const k = 1000 / page.width;
          const left = (box.left - page.left) * k - 10, right = (box.right - page.left) * k + 10;
          const top = (box.top - page.top) * k - 10, bottom = (box.bottom - page.top) * k + 10;
          const inside = (stroke: Stroke) => stroke.p.every(([x, y]) => x >= left && x <= right && y >= top && y <= bottom);
          const prior = strokesRef.current.filter(inside);
          const previous = prior[prior.length - 1];
          if (!recognized && previous && isCross(previous.p, s.p)) recognized = 'no';
          // A head drawn on its own before the shaft, or an earlier try, goes with the mark.
          if (!recognized && previous && isChevron(previous.p) && classifyStroke([...previous.p, ...s.p]) === 'later') recognized = 'later';
          // The head drawn after the shaft on a box that already shows the arrow just finishes it.
          if (!recognized && target.dataset.mark === 'later' && isChevron(s.p)) { onInk(strokesRef.current.filter((x) => !prior.includes(x))); draw(); return; }
          if (recognized && recognized === target.dataset.mark) { onInk(strokesRef.current.filter((x) => !prior.includes(x))); draw(); return; }
          if (recognized) for (const st of prior) consumed.add(st);
        }
      }
      if (target && recognized) {
        target.dispatchEvent(new CustomEvent('planner:handwritten-mark', { detail: { mark: recognized } }));
        // Consume only the recognized symbol strokes; keep every other note on the page.
        onInk(strokesRef.current.filter((stroke) => !consumed.has(stroke)));
        draw();
      } else onInk([...strokesRef.current, s]);
    } else if (erasing.current) {
      const next = erasing.current; erasing.current = null;
      if (next.length !== strokesRef.current.length) onInk(next); else draw();
    }
  };

  return (
    <div ref={wrap} className={`pl-page ${className}${pen.typing ? ' is-typing' : pen.fingerDraw && pen.tool !== 'hl' ? ' is-finger' : ''}`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onClickCapture={(e) => { const native = e.nativeEvent as PointerEvent; if (native.pointerType === 'pen' && !penRef.current.typing) { e.preventDefault(); e.stopPropagation(); } }}>
      {children}
      <canvas ref={canvas} className="pl-ink" aria-hidden />
    </div>
  );
}

/* Marks: circle, triangle, cross, arrow ---------------------------------------------------- */
function MarkBox({ mark, onTap, onHandwritten, onErase, auto }: { mark: Mark; onTap?: () => void; onHandwritten?: (mark: Mark) => void; onErase?: () => void; auto?: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  // Only a mark that has just changed is drawn in; rows that move or reload stay still.
  const seen = useRef<Mark | null>(null);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (seen.current !== null && seen.current !== mark && mark) setFresh(true);
    seen.current = mark;
    if (!mark) setFresh(false);
  }, [mark]);
  useEffect(() => {
    const el = ref.current; if (!el || !onHandwritten) return;
    const handle = (event: Event) => onHandwritten((event as CustomEvent<{ mark: Mark }>).detail?.mark ?? 'done');
    el.addEventListener('planner:handwritten-mark', handle);
    return () => el.removeEventListener('planner:handwritten-mark', handle);
  }, [onHandwritten]);
  // Rubbing a mark out with the eraser takes it back (an arrow brings the task back to this day).
  useEffect(() => {
    const el = ref.current; if (!el || !onErase || !mark) return;
    el.addEventListener('planner:erase-mark', onErase);
    return () => el.removeEventListener('planner:erase-mark', onErase);
  }, [onErase, mark]);
  const icon = (
    <svg viewBox="0 0 24 24" aria-hidden>
      {mark === 'done' && <circle cx="12" cy="12" r="7.5" pathLength={1} transform="rotate(-90 12 12)" />}
      {mark === 'half' && <path d="M12 5l7.5 13h-15z" pathLength={1} />}
      {mark === 'no' && <><path d="M6.5 6.5l11 11" pathLength={1} /><path d="M17.5 6.5l-11 11" pathLength={1} style={{ animationDelay: '.14s' }} /></>}
      {mark === 'later' && <><path d="M5 12h13" pathLength={1} /><path d="M13 6.5l5.5 5.5-5.5 5.5" pathLength={1} style={{ animationDelay: '.14s' }} /></>}
    </svg>
  );
  const label = { '': '표시 안 함', done: '했어요', half: '반만 했어요', no: '못 했어요', later: '미뤘어요' }[mark];
  if (!onTap) return <span className={`pl-mark is-${mark || 'none'}${auto ? ' is-auto' : ''}`} aria-label={label}>{icon}</span>;
  return <button ref={ref} type="button" data-hit data-mark-target data-mark={mark || undefined} className={`pl-mark is-${mark || 'none'}${fresh ? ' is-fresh' : ''}`} aria-label={label}
    onClick={() => onTap()}>{icon}</button>;
}

/* Left page: date, D-day, goal, to-do lines ------------------------------------------------ */

/* One day on one page ------------------------------------------------------------------------ */
function DayPage({ date, today, pen, typing, subjects, resetHour, hls, hl, dateColor, className, onDateColor, registerInk, pushUndo }: {
  date: string; today: string; pen: { tool: Tool; color: string; size: number; fingerDraw: boolean }; typing: boolean; subjects: string[]; resetHour: number;
  hls: Hl[]; hl: Hl | null; dateColor: string; className: string; onDateColor: (x: number, y: number) => void;
  registerInk: (api: InkApi) => void; pushUndo: (date: string, prev: Stroke[]) => void;
}) {
  const run = useAction();
  const qc = useQueryClient();
  const key = useMemo(() => ['planner', date], [date]);
  const q = useQuery({ queryKey: key, queryFn: () => fetchDay(qc, date), staleTime: 0, refetchOnWindowFocus: true });
  const d = q.data;
  // Everything on the page is saved as you go: changes are gathered for a moment and sent together,
  // and anything still waiting is sent when the page is hidden or left.
  const pending = useRef<Record<string, unknown>>({});
  const timer = useRef<number | undefined>(undefined);
  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    const body = pending.current; pending.current = {};
    const fields = Object.keys(body);
    if (!fields.length) return;
    const busy = inFlight.get(date) ?? new Set<string>(); inFlight.set(date, busy);
    for (const f of fields) busy.add(f);
    try { await run(() => put(`/api/planner/${date}`, body)); }
    finally { for (const f of fields) if (!(f in pending.current)) busy.delete(f); touch(date, fields); }
  }, [run, date]);
  const queue = useCallback((body: Record<string, unknown>) => {
    Object.assign(pending.current, body);
    touch(date, Object.keys(body));
    const busy = inFlight.get(date) ?? new Set<string>(); inFlight.set(date, busy);
    for (const f of Object.keys(body)) busy.add(f);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { void flush(); }, 300);
  }, [flush, date]);
  useEffect(() => {
    const hide = () => { if (document.visibilityState === 'hidden') void flush(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', hide);
    return () => { document.removeEventListener('visibilitychange', hide); window.removeEventListener('pagehide', hide); void flush(); };
  }, [flush]);
  const save = useCallback(async (body: Partial<Pick<Day, 'goal' | 'plan' | 'marks' | 'lines' | 'row_order' | 'mood' | 'reflection'>>) => {
    qc.setQueryData<Day>(key, (old) => (old ? { ...old, ...body } : old));
    queue(body);
  }, [qc, key, queue]);
  const setInk = useCallback((strokes: Stroke[], record = true) => {
    const prev = qc.getQueryData<Day>(key)?.ink?.left ?? [];
    if (record) pushUndo(date, prev);
    qc.setQueryData<Day>(key, (old) => (old ? { ...old, ink: { ...old.ink, left: strokes } } : old));
    queue({ ink: { left: strokes } });
  }, [qc, key, date, pushUndo, queue]);
  useEffect(() => { registerInk({ set: setInk, get: () => qc.getQueryData<Day>(key)?.ink?.left ?? [] }); }, [registerInk, setInk, qc, key]);
  const sched = useQuery({ queryKey: ['week', date, 1, true], queryFn: () => get<{ days: { blocks: SBlock[] }[] }>(`/api/schedule/week?from=${date}&days=1&external=1`), staleTime: 60_000 });
  const blocks = sched.data?.days?.[0]?.blocks ?? NO_BLOCKS;

  if (!d) return <div className={`pl-page ${className}`}><div className="pl-sheet"><Skeleton h={500} /></div></div>;
  return (
    <Paper strokes={d.ink.left ?? []} pen={typing ? { ...pen, typing: true } : pen} onInk={setInk} className={className}>
      <DaySheet key={date} d={d} blocks={blocks} date={date} today={today} typing={typing} subjects={subjects} resetHour={resetHour} hls={hls} hl={hl} dateColor={dateColor} onDateColor={onDateColor} save={save} />
    </Paper>
  );
}

const NO_BLOCKS: SBlock[] = [];
/** Writing on the page only changes its ink, so the sheet underneath is not drawn again for each stroke. */
const DaySheet = memo(DaySheetInner, (a, b) => {
  for (const k of Object.keys(a) as (keyof typeof a)[]) {
    if (k === 'd' || k === 'onDateColor') continue;
    if (a[k] !== b[k]) return false;
  }
  for (const k of Object.keys(a.d) as (keyof Day)[]) if (k !== 'ink' && a.d[k] !== b.d[k]) return false;
  return true;
});
function DaySheetInner({ d, blocks, date, today, typing, subjects, resetHour, hls, hl, dateColor, onDateColor, save }: {
  d: Day; blocks: SBlock[]; date: string; today: string; typing: boolean; subjects: string[]; resetHour: number; hls: Hl[]; hl: Hl | null;
  dateColor: string; onDateColor: (x: number, y: number) => void; save: (b: Partial<Day>) => Promise<void>;
}) {
  const run = useAction();
  const qc = useQueryClient();
  const [goal, setGoal] = useState(d.goal);
  const [memo, setMemo] = useState(d.reflection);
  const free = Math.max(0, LINES - d.tasks.length);
  const [lines, setLines] = useState<Line[]>(() => Array.from({ length: Math.max(free, d.lines.length) }, (_, i) => d.lines[i] ?? { text: '', mark: '' }));
  const [fine, setCells] = useState(() => toCells(d.plan));
  const { boxes: cells, part: planPart } = useMemo(() => boxesOf(fine), [fine]);
  // Which row each task and free line sits on. Rows keep their order; a task that leaves closes its row,
  // and a new task takes the first blank row with no ink on it.
  const [order, setOrder] = useState<string[]>(() => d.row_order ?? []);
  const listRef = useRef<HTMLUListElement>(null);
  const taskIds = d.tasks.map((t) => t.id).join(',');
  useEffect(() => {
    const ids = taskIds ? taskIds.split(',') : [];
    const lineKeys = lines.map((_, i) => `f${i}`);
    const now = new Set([...ids, ...lineKeys]);
    const start = order.length ? order : [...ids, ...lineKeys];
    const next = [...start];
    const blank = (k: string) => { if (!k.startsWith('f')) return false; const l = lines[Number(k.slice(1))]; return Boolean(l) && !l.text.trim() && !l.mark && !(l.cat ?? '').trim() && !l.taskId; };
    const inked = (pos: number) => {
      const li = listRef.current?.children[pos] as HTMLElement | undefined; const page = li?.closest('.pl-page') as HTMLElement | null;
      if (!li || !page) return false;
      const pr = page.getBoundingClientRect(); const r = li.getBoundingClientRect(); const k = 1000 / pr.width;
      const x0 = (r.left - pr.left) * k, x1 = (r.right - pr.left) * k, y0 = (r.top - pr.top) * k, y1 = (r.bottom - pr.top) * k;
      return (qc.getQueryData<Day>(['planner', date])?.ink?.left ?? d.ink.left ?? []).some((st) => st.p.some((pt) => pt[0] >= x0 && pt[0] <= x1 && pt[1] >= y0 && pt[1] <= y1));
    };
    // Rows whose task has gone are taken out, and an empty row with nothing written or drawn on it does not stay
    // between written rows: what is below moves up.
    const gone = next.map((k) => !now.has(k));
    const empty = next.map((k, j) => !gone[j] && blank(k) && !inked(j));
    const lastUsed = next.reduce((m, _k, j) => (!gone[j] && !empty[j] ? j : m), -1);
    const kept = next.filter((_, j) => !gone[j] && !(empty[j] && j < lastUsed));
    const moved = next.filter((_, j) => empty[j] && j < lastUsed);
    next.length = 0; next.push(...kept, ...moved);
    for (const k of lineKeys) if (!next.includes(k)) next.push(k);
    for (const id of ids) {
      if (next.includes(id)) continue;
      const pos = next.findIndex((k, j) => blank(k) && !inked(j));
      if (pos >= 0) { const line = next[pos]; next[pos] = id; next.push(line); } else next.push(id);
    }
    if (next.join() !== order.join()) { setOrder(next); if (next.join() !== (d.row_order ?? []).join()) void save({ row_order: next }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskIds, lines.length]);
  const drag = useRef<{ erase: boolean; last: number | null } | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const colorOf = (name: string) => {
    const f = family(name);
    return hls.find((h) => h.name === name)?.color ?? hls.find((h) => h.name === f)?.color ?? hls.find((h) => family(h.name) === f)?.color ?? subjectColor(subjects, f);
  };
  const refresh = () => { for (const k of ['planner', 'tasks', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] }); };

  /* Tasks: tap the box to step ○ → △ → × → → (carry to tomorrow) → empty */
  const checks = useTaskChecks();
  const missedHere = new Set((checks.data ?? []).filter((c) => c.date === date && c.result === 'missed' && c.task_id).map((c) => c.task_id!));
  // a planned time that passed undone shows its X here unless a mark was written by hand
  const taskMark = (t: PTask): Mark => (t.completed ? 'done' : d.marks[t.id] ?? (missedHere.has(t.id) ? 'no' : ''));
  // Quick taps one after another: each reads what the last one left, not what the page showed before.
  const latest = () => qc.getQueryData<Day>(['planner', date]) ?? d;
  const listTimer = useRef(0);
  const chains = useRef(new Map<string, Promise<unknown>>());
  const parked = useRef(new Map<string, PTask>());
  // one after another per task, so quick taps reach the server in the order they were made
  const queue = (id: string, fn: () => Promise<unknown>) => {
    // what the page shows now stays until this tap (and the ones after it) reach the server
    touch(date, ['tasks', 'marks', 'lines', 'row_order']);
    tapsAway.set(date, (tapsAway.get(date) ?? 0) + 1);
    const job = (chains.current.get(id) ?? Promise.resolve()).then(fn).catch(() => undefined)
      .finally(() => { tapsAway.set(date, Math.max(0, (tapsAway.get(date) ?? 1) - 1)); touch(date, ['tasks', 'marks', 'lines', 'row_order']); });
    chains.current.set(id, job);
  };
  async function stepTask(t0: PTask, forced?: Mark) {
    const now = latest();
    const t = now.tasks.find((x) => x.id === t0.id) ?? t0;
    const cur = (t.completed ? 'done' : now.marks[t.id] ?? '') as Mark;
    const next: Mark = forced ?? (cur === '' ? 'done' : cur === 'done' ? 'half' : cur === 'half' ? 'no' : cur === 'no' ? 'later' : '');
    navigator.vibrate?.(8);
    if (next === 'later') {
      // shown at once; the server catches up behind (and the page reloads if it fails)
      {
        const marks = { ...latest().marks }; delete marks[t.id];
        // The postponed task stays on its own row: a spare blank line takes over that row and carries the arrow.
        const isBlank = (l: Line | undefined) => Boolean(l) && !l!.text.trim() && !l!.mark && !(l!.cat ?? '').trim() && !l!.taskId;
        let k = -1;
        for (let j = order.length - 1; j >= 0; j -= 1) { const key = order[j]; if (key.startsWith('f') && isBlank(lines[Number(key.slice(1))])) { k = Number(key.slice(1)); break; } }
        if (k < 0) k = lines.findIndex((l) => isBlank(l));
        if (k < 0) k = lines.length;
        const nextLines = [...lines]; nextLines[k] = { text: t.title, mark: 'later' as Mark, taskId: t.id, cat: taskCat(t) };
        const rest = order.filter((x) => x !== `f${k}`);
        const nextOrder = rest.includes(t.id) ? rest.map((x) => (x === t.id ? `f${k}` : x)) : [...rest, `f${k}`];
        setLines(nextLines); setOrder(nextOrder);
        parked.current.set(t.id, { ...t, completed: false });
        qc.setQueryData<Day>(['planner', date], (old) => old ? { ...old, marks, tasks: old.tasks.filter((x) => x.id !== t.id) } : old);
        queue(t.id, async () => {
          const r = await run(() => post(`/api/daily/${date}/carry-over`, { to: addDays(date, 1), ids: [t.id] }));
          if (!r) { refresh(); return; }
          void save({ lines: nextLines, marks, row_order: nextOrder });
          window.clearTimeout(listTimer.current);
          listTimer.current = window.setTimeout(() => { for (const k of ['tasks', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] }); }, 1200);
        });
      }
      return;
    }
    const marks = { ...latest().marks };
    if (next === 'half' || next === 'no') marks[t.id] = next; else delete marks[t.id];
    const completed = next === 'done';
    qc.setQueryData<Day>(['planner', date], (old) => old ? { ...old, marks, tasks: old.tasks.map((x) => x.id === t.id ? { ...x, completed } : x) } : old);
    // the tap shows at once; saving and the other lists follow quietly (no wait between taps)
    const lists = next === 'no' || cur === 'no' || completed !== t.completed;
    queue(t.id, async () => {
      if (completed !== t.completed) {
        const r = await run(() => patch(`/api/tasks/${t.id}`, { completed }));
        if (!r) { refresh(); return; }
      }
      await Promise.resolve(save({ marks }));
      // X takes the task off the to-do lists (and taking the X off puts it back)
      if (lists) { window.clearTimeout(listTimer.current); listTimer.current = window.setTimeout(() => { for (const k of ['tasks', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] }); }, 1200); }
    });
  }
  const completeTaskFromInk = async (t: PTask) => {
    if (t.completed) return;
    const marks = { ...d.marks }; delete marks[t.id];
    qc.setQueryData<Day>(['planner', date], (old) => old ? { ...old, marks, tasks: old.tasks.map((x) => x.id === t.id ? { ...x, completed: true } : x) } : old);
    const r = await run(() => patch(`/api/tasks/${t.id}`, { completed: true }));
    if (!r) { refresh(); return; }
    askFocus({ taskId: t.id, title: t.title });
    void save({ marks }); refresh();
  };
  const completeLineFromInk = (i: number) => {
    const next = lines.map((l, j) => (j === i ? { ...l, mark: 'done' as Mark } : l));
    setLines(next); void save({ lines: next });
  };
  const undoPostpone = async (taskId: string, lineIndex: number) => {
    navigator.vibrate?.(8);
    // The task comes back onto the row its arrow was on at once; the line it used goes back to being a spare blank one.
    const next = lines.map((l, i) => (i === lineIndex && l.taskId === taskId ? { text: '', mark: '' as Mark } : l));
    const nextOrder = [...order.filter((x) => x !== taskId).map((x) => (x === `f${lineIndex}` ? taskId : x)), `f${lineIndex}`];
    const back = parked.current.get(taskId);
    setLines(next); setOrder(nextOrder);
    if (back) qc.setQueryData<Day>(['planner', date], (old) => old && !old.tasks.some((x) => x.id === taskId) ? { ...old, tasks: [...old.tasks, back] } : old);
    queue(taskId, async () => {
      const r = await run(() => post(`/api/daily/${date}/carry-over/undo`, { ids: [taskId] }));
      if (!r) { refresh(); return; }
      parked.current.delete(taskId);
      void save({ lines: next, row_order: nextOrder });
      if (!back) refresh();
      window.clearTimeout(listTimer.current);
      listTimer.current = window.setTimeout(() => { for (const k of ['tasks', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] }); }, 1200);
    });
  };
  const stepLine = (i: number) => {
    const order: Mark[] = ['', 'done', 'half', 'no', 'later'];
    navigator.vibrate?.(8);
    setLines((prev) => {
      const next = prev.map((l, j) => (j === i ? { ...l, mark: order[(order.indexOf(l.mark) + 1) % order.length] } : l));
      void save({ lines: next });
      return next;
    });
  };

  /** A sitting's book with how far it went: "매3비 3회", "쎈 12-20쪽". */
  const withRange = (x: Session) => {
    const t = x.title || '';
    if (!t || x.page_to == null) return t;
    const from = x.page_from ?? null;
    if (x.progress_unit === 'round') return `${t} ${from != null && x.page_to - from > 1 ? `${from + 1}-${x.page_to}` : x.page_to}회`;
    return `${t} ${from != null && from < x.page_to ? `${from}-${x.page_to}` : x.page_to}쪽`;
  };
  /* Timetable: highlighter cells (10 minutes each) and, underneath, what the study records say */
  const { actual, actualInfo, actualCol, actualPart } = useMemo(() => {
    const m = new Map<number, string>(); const info = new Map<number, { id: string; title: string; tone: string }>();
    // Study done on a book (or task) that a task here is linked to is painted in that task's colour, a shade deeper.
    const col = new Map<number, string>(); const part = new Map<number, [number, number]>();
    for (const s of d.sessions) {
      const linked = d.tasks.find((t) => (s.task_id && t.id === s.task_id) || (s.material_id && t.material_id === s.material_id));
      const tc = linked?.id;
      // Green Lamp counts toward net study time, but is intentionally hidden only on the timetable.
      if ((s.subject || '').trim().toLocaleLowerCase() === '그린램프') continue;
      const a = dayMinute(s.started_at, resetHour);
      let b = dayMinute(s.ended_at, resetHour);
      if (b < a) b += 1440;
      // A box studied for only part of its ten minutes is coloured only that far.
      for (let c = Math.floor(a / STEP) * STEP; c < b; c += STEP) {
        const lo = Math.max(a, c), hi = Math.min(b, c + STEP);
        if (hi - lo < 1) continue;
        if (tc) col.set(c, tc); m.set(c, s.subject || '공부'); info.set(c, { id: `${s.title || s.subject || s.id}`, title: withRange(s) || '', tone: s.subject || '' });
        const [l, r] = part.get(c) ?? [1, 0];
        part.set(c, [Math.min(l, (lo - c) / STEP), Math.max(r, (hi - c) / STEP)]);
      }
    }
    for (const [c, [l, r]] of part) if (l <= 0 && r >= 1) part.delete(c);
    return { actual: m, actualInfo: info, actualCol: col, actualPart: part };
  }, [d.sessions, d.tasks, resetHour]);
  // The minute under the pen: the box, and how far across it.
  const cellAt = (x: number, y: number) => {
    const el = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>('[data-m]');
    if (!el?.dataset.m) return null;
    const r = el.getBoundingClientRect();
    return Number(el.dataset.m) + Math.max(0, Math.min(STEP - 1, Math.floor(((x - r.left) / (r.width || 1)) * STEP)));
  };
  const paint = (m: number) => {
    if (!hl || !drag.current || drag.current.last === m) return;
    const from = drag.current.last ?? m;
    drag.current.last = m;
    const erase = drag.current.erase;
    setCells((prev) => {
      const n = new Map(prev);
      for (let x = Math.min(from, m); x <= Math.max(from, m); x += 1) { if (erase) n.delete(x); else n.set(x, hl.name); }
      return n;
    });
  };
  const onDown = (e: React.PointerEvent) => {
    if (!hl) return;
    const m = cellAt(e.clientX, e.clientY);
    if (m == null) return;
    e.preventDefault(); e.stopPropagation();
    grid.current?.setPointerCapture(e.pointerId);
    drag.current = { erase: fine.get(m) === hl.name, last: null };
    navigator.vibrate?.(6);
    paint(m);
  };
  const onMove = (e: React.PointerEvent) => { if (drag.current) { const m = cellAt(e.clientX, e.clientY); if (m != null) paint(m); } };
  const onUp = () => {
    if (!drag.current) return;
    drag.current = null;
    setCells((cur) => { void save({ plan: toBlocks(cur) }); return cur; });
  };
  // The eraser also rubs out boxes I coloured on the timetable (not the schedule or study records).
  useEffect(() => {
    const el = grid.current; if (!el) return;
    let timer = 0;
    const rub = (e: Event) => {
      const m = Number((e.target as HTMLElement).closest<HTMLElement>('[data-m]')?.dataset.m);
      if (!Number.isFinite(m)) return;
      setCells((prev) => {
        let hit = false; const n = new Map(prev);
        for (let x = m; x < m + STEP; x += 1) if (n.delete(x)) hit = true;
        if (!hit) return prev;
        window.clearTimeout(timer); timer = window.setTimeout(() => void save({ plan: toBlocks(n) }), 250); return n;
      });
    };
    el.addEventListener('planner:erase-cell', rub);
    return () => { el.removeEventListener('planner:erase-cell', rub); };
  }, [save]);
  // Shades inside one colour family: school and calendar names first, then each task row gets the next shade.
  const shades = useMemo(() => {
    const names = new Map<string, string[]>(); const rows = new Map<string, number>();
    for (const b of blocks) {
      if (b.kind === 'task' || b.start == null || b.cancelled) continue;
      const f = family(b.title); const l = names.get(f) ?? []; if (!l.includes(b.title)) { l.push(b.title); names.set(f, l); }
    }
    const used = new Map<string, number>();
    const next = (key: string, cat: string) => { if (!cat) return; const f = family(cat); const n = used.get(f) ?? names.get(f)?.length ?? 0; rows.set(key, n); used.set(f, n + 1); };
    for (const t of d.tasks) next(t.id, taskCat(t));
    lines.forEach((l, i) => next(`f${i}`, (l.cat ?? '').trim() || hls.find((h) => l.text.startsWith(h.name))?.name || ''));
    return { names, rows };
  }, [blocks, d.tasks, lines, hls]);
  // Every task gets its own colour, in the order the rows are written; the same task keeps the same colour.
  const tones = useMemo(() => {
    const byKey = new Map<string, string>(); const byRow = new Map<string, string>();
    const used = new Map<string, Set<string>>();
    // Each subject has its own colour family; inside it every task gets a different shade, so 국어 things are all blues
    // and a 수학 thing is plainly something else.
    const pick = (k: string, subject: string) => {
      let c = byKey.get(k);
      if (c) return c;
      const fam = family(subject || '');
      const shades = SUBJECT_SHADES[fam] ?? OTHER_SHADES[homeSlot(`f:${fam}`) % OTHER_SHADES.length];
      const taken = used.get(fam) ?? new Set<string>(); used.set(fam, taken);
      // Books and repeating homework keep their own shade on every day (the next free one if another took it today).
      const fixed = k.startsWith('r:') || k.startsWith('m:');
      const start = fixed ? homeSlot(k) % shades.length : 0;
      const free = Array.from({ length: shades.length }, (_, n) => shades[(start + n) % shades.length]).find((x) => !taken.has(x));
      c = free ?? shade(shades[taken.size % shades.length], 1 + Math.floor(taken.size / shades.length));
      taken.add(c); byKey.set(k, c);
      return c;
    };
    const info = (row: string): [string, string] | null => {
      const t = d.tasks.find((x) => x.id === row); if (t) return [taskKey(t), taskCat(t) || family(t.title)];
      const l = row.startsWith('f') ? lines[Number(row.slice(1))] : undefined; if (!l || !l.text.trim()) return null;
      const from = l.taskId ? d.tasks.find((x) => x.id === l.taskId) : undefined;
      return from ? [taskKey(from), taskCat(from) || family(from.title)] : [`t:${lineKey(l.text)}`, l.cat || family(l.text)];
    };
    const rows = [...order, ...d.tasks.map((t) => t.id), ...lines.map((_, n) => `f${n}`)];
    for (const t of d.tasks) { const k = taskKey(t); if (k.startsWith('r:') || k.startsWith('m:')) pick(k, taskCat(t) || family(t.title)); }
    for (const r of rows) { if (byRow.has(r)) continue; const v = info(r); if (v) byRow.set(r, pick(v[0], v[1])); }
    return byRow;
  }, [d.tasks, lines, order]);
  // The day's schedule fills its 10-minute boxes along each hour row, the way it is coloured in on paper.
  const sched = useMemo(() => {
    const m = new Map<number, { title: string; tone: string; meal: boolean; id: string; nth: number; col?: string; lo: number; hi: number }>();
    for (const b of blocks) {
      if (b.start == null || b.end == null || b.cancelled) continue;
      let s0 = b.start < resetHour * 60 ? b.start + 1440 : b.start;
      let e0 = b.end < resetHour * 60 ? b.end + 1440 : b.end;
      if (e0 <= s0) e0 += 1440;
      s0 = Math.max(START, s0); e0 = Math.min(END, e0);
      const mine = b.kind === 'task' ? d.tasks.find((t) => t.id === b.id) : undefined;
      const tone = b.kind === 'task' ? ((mine ? taskCat(mine) : '') || (b.category && !['할 일', '숙제'].includes(b.category) ? b.category : '') || family(b.title)) : b.title;
      const nth = b.kind === 'task' ? shades.rows.get(b.id) ?? 0 : Math.max(0, shades.names.get(family(tone))?.indexOf(tone) ?? 0);
      // Each box is coloured only for the minutes the class (or event) takes; a box shared by two goes to the longer.
      for (let c = Math.floor(s0 / STEP) * STEP; c < e0; c += STEP) {
        const lo = Math.max(s0, c), hi = Math.min(e0, c + STEP);
        if (hi - lo < 1) continue;
        const had = m.get(c);
        if (had && (had.hi - had.lo) >= hi - lo) continue;
        m.set(c, { title: b.title, tone, nth, col: b.kind === 'task' ? tones.get(b.id) : undefined, meal: b.kind === 'meal' || b.kind === 'lunch', id: `${b.kind}-${b.id}`, lo, hi });
      }
    }
    return m;
  }, [blocks, resetHour, d.tasks, shades, tones]);
  // Where something else was actually studied during a planned box, the box gives way: that time shows what was done.
  const shown = useMemo(() => {
    const m = new Map(sched);
    for (const [k, e] of sched) {
      if (e.meal) continue;
      const info = actualInfo.get(k);
      if (!info?.title) continue;
      const tid = actualCol.get(k);
      const head = (x: string) => (x.replace(/^.*?숙제\s+(?=\S)/u, '').trim().split(/\s+/)[0] ?? '');
      const same = tid ? tid === e.id : head(e.title) === head(info.title);
      if (!same) m.delete(k);
    }
    return m;
  }, [sched, actualInfo, actualCol]);
  // Each name is written once. It takes the event's first row when the whole name fits there;
  // otherwise it runs down into the rows below that the event also covers, in the widest box it can get.
  const placeLabels = (src: Map<number, { id: string; title: string; tone: string }>) => {
    const segs = new Map<string, { title: string; tone: string; raw: boolean; rows: { h: number; c0: number; c1: number }[] }>();
    for (let m = START; m < END; m += STEP) {
      const e = src.get(m); if (!e) continue;
      const h = Math.floor(m / 60); const c = (m % 60) / STEP;
      const g = segs.get(e.id) ?? { title: e.title, tone: e.tone, raw: isRawLabel(e.id), rows: [] }; segs.set(e.id, g);
      const last = g.rows[g.rows.length - 1];
      if (last && last.h === h && last.c1 === c - 1) last.c1 = c; else g.rows.push({ h, c0: c, c1: c });
    }
    // One short name per block, on one line, in the block's widest row: never spilling across rows or cut mid-word.
    // The whole name only when it is short and fits; otherwise the book and its 회/range, then the book alone.
    const out = new Map<number, { run: number; text: string; small: boolean; last: boolean; fs: number }>();
    for (const g of segs.values()) {
      const row = g.rows.reduce((b, r) => (r.c1 - r.c0 > b.c1 - b.c0 ? r : b), g.rows[0]);
      const run = row.c1 - row.c0 + 1;
      const all = labelTries(g.title, g.tone, g.raw);
      const tries = g.raw ? all : all.filter((t, k) => k === all.length - 1 || labelLen(t) <= 10);
      const fit = (per: number) => tries.find((t) => labelLen(t) <= run * per - 0.6);
      const normal = fit(3);
      const text = normal ?? fit(3.9) ?? tries[tries.length - 1];
      out.set(row.h * 60 + row.c0 * STEP, { run, text, small: !normal, last: true, fs: 0 });
    }
    return out;
  };
  const labelAt = useMemo(() => placeLabels(shown), [shown]);
  // A study record with no planned box under it still says which book it was.
  const studied = useMemo(() => {
    const m = new Map<number, { id: string; title: string; tone: string }>();
    for (const [k, v] of actualInfo) if (!shown.has(k) && v.title) m.set(k, v);
    return m;
  }, [actualInfo, shown]);
  const studiedAt = useMemo(() => placeLabels(studied), [studied]);
  /** The colour of the task a studied cell belongs to (study on its book, by scan or by task), if any. */
  const linkedTone = (m: number) => { const id = actualCol.get(m); return id ? tones.get(id) : undefined; };
  const hours: number[] = [];
  for (let h = START; h < END; h += 60) hours.push(h);
  const total = hm(d.study_minutes);
  const dd = d.ddays.slice(0, 2);
  const stars = ['아쉬워요', '조금 아쉬워요', '보통', '좋아요', '아주 좋아요'];

  return (
    <div className="pl-sheet pl-day">
      <section className="pl-top">
        <div className="pl-block">
          <span className="pl-cap">DATE</span>
          <button type="button" data-hit className="pl-date__day" style={{ '--dc': dateColor } as React.CSSProperties} aria-label="날짜 색 바꾸기" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onDateColor(r.left, r.bottom + 8); }}>
            <b>{date.slice(0, 4)}{date.slice(5, 7)}{date.slice(8, 10)}</b>
            <span className={date === today ? 'is-today' : ''}>{WD_EN[weekdayOf(date)]}</span>
          </button>
        </div>
        <div className="pl-block">
          <span className="pl-cap">D-DAY</span>
          <div className="pl-ddays">{dd.length ? dd.map((x) => <span key={x.id}>{x.title} <em style={{ color: dateColor }}>{dday(x.date, date)}</em></span>) : null}</div>
        </div>
        <div className="pl-block">
          <span className="pl-cap">COMMENT</span>
          {typing
            ? <textarea className={`pl-comment-line${goal.length > 20 ? ' is-long' : ''}`} rows={2} value={goal} maxLength={60} aria-label="코멘트" onChange={(e) => { const v = e.target.value.replace(/\n/g, ' '); setGoal(v); void save({ goal: v }); }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.blur(); } }} onBlur={() => { if (goal.trim() !== d.goal) void save({ goal: goal.trim() }); }} />
            : <div className={`pl-comment-line${d.goal.length > 20 ? ' is-long' : ''}`}>{d.goal}</div>}
        </div>
        <div className="pl-block">
          <span className="pl-cap">순공시간</span>
          <div className="pl-total" style={{ color: dateColor }}>{total.h}<small>H</small>{total.m}<small>M</small></div>
        </div>
      </section>

      <section className="pl-mid">
        <div className="pl-tasks">
          <span className="pl-cap">TASKS{(() => {
            const moved = new Set(lines.filter((l) => l.taskId && l.mark === 'later').map((l) => l.taskId));
            const own = d.tasks.filter((t) => !moved.has(t.id));
            const all = own.length + lines.filter((l) => l.text.trim()).length;
            const done = own.filter((t) => t.completed).length + lines.filter((l) => l.text.trim() && l.mark === 'done').length;
            return all > 0 ? <b className={`pl-cap__n${done === all ? ' is-all' : ''}`}>{done}/{all}</b> : null;
          })()}</span>
          <ul ref={listRef}>
            {(() => {
              // One list on paper: the day's tasks, then the free lines. A subject is written once for a run of
              // lines with the same subject, and those lines share its highlighter colour.
              // A line that holds a task's name (postponed here, or left by an older version) is written short like a task.
              const fromTask = (l: Line) => Boolean(l.taskId) || /\s·\s/.test(l.text);
              // No subject written beside it: a highlighter named in the text, or else the subject family the text belongs to.
              const guessCat = (text: string) => { if (!text.trim()) return ''; const t = shortTitle(text); return [...hls].sort((a, b) => b.name.length - a.name.length).find((h) => t.includes(h.name))?.name ?? (family(t) !== t ? family(t) : ''); };
              const unordered = [
                ...d.tasks.map((t) => { const cat = taskCat(t); return { kind: 'task' as const, key: t.id, cat, text: shortTitle(compactTaskTitle(t.title, t.category, t.material_page_from, t.material_page_to, t.material_range), cat, true), full: t.title, mark: taskMark(t), t, i: -1 }; }),
                ...lines.map((l, i) => ({ kind: 'line' as const, key: `f${i}`, taskId: l.taskId, cat: (l.cat ?? '').trim() || hls.find((h) => l.text.startsWith(h.name))?.name || guessCat(l.text), text: fromTask(l) ? shortTitle(l.text, '', true) : l.text, full: l.text, mark: l.mark, t: null as PTask | null, i })),
              ];
              // Rows stay where they were first written: the saved order decides, anything new goes after it.
              const byKey = new Map(unordered.map((r) => [r.key, r]));
              const rows = [...order.filter((k) => byKey.has(k)).map((k) => byKey.get(k)!), ...unordered.filter((r) => !order.includes(r.key))];
              // Taking a mark off a free line; a postponed task comes back to this day.
              const clearLine = (i: number) => () => { const l = lines[i]; if (!l) return; if (l.mark === 'later' && l.taskId) void undoPostpone(l.taskId, i); else { const next = lines.map((x, j) => j === i ? { ...x, mark: '' as Mark } : x); setLines(next); void save({ lines: next }); } };
              return rows.map((r, n) => {
                const prev = rows[n - 1];
                const showCat = Boolean(r.cat) && (!prev || prev.cat !== r.cat);
                const sameAsPrev = Boolean(r.cat) && prev?.cat === r.cat;
                const c = r.text.trim() ? tones.get(r.key) ?? null : null;
                const size = fitSize(r.text);
                return (
                  <li key={r.key} className={`is-${r.mark || 'none'}${sameAsPrev ? ' is-cont' : ''}`} style={{ '--fs': size } as React.CSSProperties}>
                    {typing && r.kind === 'line' ? (
                      <input className="pl-task__catin" value={lines[r.i].cat ?? ''} maxLength={12} aria-label={`할 일 ${r.i + 1} 과목`}
                        style={{ '--fs': fitSize(lines[r.i].cat ?? '', true) } as React.CSSProperties}
                        onChange={(e) => { const next = lines.map((x, j) => (j === r.i ? { ...x, cat: e.target.value } : x)); setLines(next); void save({ lines: next }); }}
                        onBlur={() => { if (JSON.stringify(lines) !== JSON.stringify(d.lines)) void save({ lines }); }}
                        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); (e.currentTarget.parentElement?.querySelector('textarea') as HTMLTextAreaElement | null)?.focus(); } }} />
                    ) : <span className="pl-task__cat">{showCat ? r.cat : ''}</span>}
                    {typing && r.kind === 'line' ? (
                      <textarea className="pl-task__input" rows={2} value={lines[r.i].text} maxLength={60} aria-label={`할 일 ${r.i + 1}`}
                        onChange={(e) => { const next = lines.map((x, j) => (j === r.i ? { ...x, text: e.target.value.replace(/\n/g, ' ') } : x)); setLines(next); void save({ lines: next }); }}
                        onBlur={() => { if (JSON.stringify(lines) !== JSON.stringify(d.lines)) void save({ lines }); }}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                          e.preventDefault();
                          const nx = e.currentTarget.closest('li')?.nextElementSibling?.querySelector('input, textarea');
                          if (nx) (nx as HTMLElement).focus(); else e.currentTarget.blur();
                        }} />
                    ) : (
                      <span className="pl-task__text" title={r.kind === 'task' ? r.full : undefined}>{r.text && c ? <mark style={{ '--hc': c } as React.CSSProperties}>{r.text}</mark> : r.text}</span>
                    )}
                    {r.kind === 'task'
                      ? <MarkBox mark={r.mark}
                        onTap={r.mark === 'later' ? () => void undoPostpone(r.t!.id, r.i) : () => void stepTask(r.t!)}
                        onErase={() => void stepTask(r.t!, '')}
                        onHandwritten={(mark) => { if (mark === 'done') void completeTaskFromInk(r.t!); else void stepTask(r.t!, mark); }} />
                      : <MarkBox mark={r.mark}
                          onTap={r.mark === 'later' ? clearLine(r.i) : () => stepLine(r.i)}
                          onErase={clearLine(r.i)}
                            onHandwritten={(mark) => { if (mark === 'done') completeLineFromInk(r.i); else if (mark === 'later') { const l = lines[r.i]; if (l.mark === 'later') return; if (l.taskId) void undoPostpone(l.taskId, r.i); else { const next = lines.map((x, j) => j === r.i ? { ...x, mark } : x); setLines(next); void save({ lines: next }); } } else { const next = lines.map((x, j) => j === r.i ? { ...x, mark } : x); setLines(next); void save({ lines: next }); } }} />}
                  </li>
                );
              });
            })()}
          </ul>
        </div>
        <div className="pl-time">
          <span className="pl-cap">TIMETABLE</span>
          <div ref={grid} className={`pl-tt${hl ? ' is-painting' : ''}`} data-hit={hl ? '' : undefined} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
            {hours.map((h) => (
              <div key={h} className="pl-tt__row">
                <span className="pl-tt__hour">{((Math.floor(h / 60) + 11) % 12) + 1}</span>
                <span className="pl-tt__cells" style={{ overflow: 'visible' }}>
                  {[0, 1, 2, 3, 4, 5].map((i) => {
                    const m = h + i * STEP; const a = actual.get(m); const p = cells.get(m) ?? a; const auto = !cells.has(m) && Boolean(a); const e = shown.get(m);
                    const pp = p ? (cells.has(m) ? planPart.get(m) : actualPart.get(m)) : undefined; const dp = a ? actualPart.get(m) : undefined;
                    const ep = e && !e.meal && (e.lo > m || e.hi < m + STEP) ? [(e.lo - m) / STEP, (e.hi - m) / STEP] : undefined;
                    const at = e ? labelAt.get(m) : undefined; const run = at?.run ?? 0; const startsHere = !!e && (run > 0 || (!!e.meal && shown.get(m - STEP)?.id !== e.id));
                    const st = e ? undefined : studiedAt.get(m); const sInfo = st ? studied.get(m) : undefined;
                    // The last piece may run past its boxes (to the end of the row) rather than be cut.
                    const boxed = (seg: { run: number; fs: number }, off = 0) => ({ left: `${off * 100}%`, width: `${(seg.run - off) * 100}%`, ...(seg.fs ? { '--fs': `${seg.fs}cqw` } : {}) }) as React.CSSProperties;
                    // A name starts where its class (or study) really starts inside the box.
                    const eOff = e && e.lo > m ? Math.min(0.9, (e.lo - m) / STEP) : 0;
                    const sOff = st ? Math.min(0.9, actualPart.get(m)?.[0] ?? 0) : 0;
                    return (
                      <span key={m} data-m={m} className={`pl-tt__cell${pp ? ' is-part' : ''}${dp ? ' is-dpart' : ''}${ep && !p ? ' is-epart' : ''}${p ? ' on' : ''}${auto ? ' is-auto' : ''}${auto && linkedTone(m) ? ' is-linked' : ''}${p && (i === 0 || (cells.get(m - STEP) ?? actual.get(m - STEP)) !== p) ? ' p-s' : ''}${p && (i === 5 || (cells.get(m + STEP) ?? actual.get(m + STEP)) !== p) ? ' p-e' : ''}${a ? ' done' : ''}${a && (i === 0 || actual.get(m - STEP) !== a) ? ' d-s' : ''}${a && (i === 5 || actual.get(m + STEP) !== a) ? ' d-e' : ''}${e ? (e.meal ? ' is-meal' : ' is-ev') : ''}${e && !e.meal && (i === 0 || shown.get(m - STEP)?.id !== e.id) ? ' e-s' : ''}${e && !e.meal && (i === 5 || shown.get(m + STEP)?.id !== e.id) ? ' e-e' : ''}`}
                        style={{ ...(ep ? { '--el': `${ep[0] * 100}%`, '--er': `${(1 - ep[1]) * 100}%` } : {}), ...(pp ? { '--pl': `${pp[0] * 100}%`, '--pr': `${(1 - pp[1]) * 100}%` } : {}), ...(dp ? { '--dl': `${dp[0] * 100}%`, '--dr': `${(1 - dp[1]) * 100}%` } : {}), '--c': p ? (auto && linkedTone(m) ? `color-mix(in srgb, ${linkedTone(m)} 82%, #1c2440)` : colorOf(p)) : undefined, '--r': a ? (linkedTone(m) ? `color-mix(in srgb, ${linkedTone(m)} 60%, #1c2440)` : colorOf(a)) : undefined, '--e': e && !e.meal ? e.col ?? shade(colorOf(e.tone), e.nth) : undefined, position: 'relative', overflow: 'visible', zIndex: startsHere || st ? 20 : 1 } as React.CSSProperties}
                        title={[e?.title, p, a && `기록 ${a}`].filter(Boolean).join(' · ') || undefined}>
                        {startsHere && e && (e.meal
                          ? <span className="pl-tt__meal" style={{ width: `${run * 100}%` }} aria-label={e.title}><svg viewBox="0 0 24 24" aria-hidden><circle cx="12" cy="12" r="9.5" /><path d="M9 7v4.5M7.5 7v3a1.5 1.5 0 003 0V7M9 11.5V17M15 7c-1.2 0-1.8 1.6-1.8 3.5S14 13 15 13m0-6v10" /></svg><i /></span>
                          : at && <span className={`pl-tt__label${at.small ? ' is-small' : ''}${at.fs ? ' is-wrap' : ''}`} style={boxed(at, eOff)} title={e.title}>{at.text}</span>)}
                        {st && <span className={`pl-tt__label${st.small ? ' is-small' : ''}${st.fs ? ' is-wrap' : ''}`} style={boxed(st, sOff)} title={sInfo?.title}>{st.text}</span>}
                      </span>
                    );
                  })}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="pl-bottom">
        <div className="pl-memo">
          <span className="pl-cap">MEMO</span>
          {typing
            ? <textarea className="pl-memo__text" value={memo} maxLength={5000} aria-label="메모" onChange={(e) => { setMemo(e.target.value); void save({ reflection: e.target.value }); }} />
            : <div className="pl-memo__text">{d.reflection}</div>}
        </div>
        <div className="pl-stars" role="radiogroup" aria-label="오늘 만족도">
          {[1, 2, 3, 4, 5].map((n) => (
            <button type="button" data-hit role="radio" aria-checked={d.mood === n} aria-label={stars[n - 1]} key={n} className={d.mood != null && n <= d.mood ? 'on' : ''} style={{ '--sc': dateColor } as React.CSSProperties} onClick={() => { navigator.vibrate?.(6); void save({ mood: d.mood === n ? null : n }); }}>
              <svg viewBox="0 0 24 24" aria-hidden><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" /></svg>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}