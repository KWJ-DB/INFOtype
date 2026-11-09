import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getStroke } from 'perfect-freehand';
import { ChevronLeft, ChevronRight, Eraser, Hand, Highlighter, Keyboard, PenLine, Undo2 } from 'lucide-react';
import { get, patch, post, put } from '../lib/api';
import { useSession } from '../lib/session';
import { addDays, dday, nowMinutesKST, todayKST, WEEKDAYS, weekdayOf } from '../lib/format';
import { subjectColor } from '../lib/colors';
import { Skeleton, useAction } from '../components/ui';

/* Types ---------------------------------------------------------------------------------- */
type Block = { s: number; e: number; subject: string };
type Mark = '' | 'done' | 'half' | 'no' | 'later';
type Line = { text: string; mark: Mark };
type Stroke = { c: string; w: number; p: number[][] };
type Ink = { left?: Stroke[]; right?: Stroke[] };
type PTask = { id: string; title: string; category: string; completed: boolean; routine_id: string | null; material_page_to: number | null };
type Session = { id: string; subject: string; minutes: number; started_at: string; ended_at: string };
type Day = {
  date: string; goal: string; plan: Block[]; marks: Record<string, 'half' | 'no'>; ink: Ink; lines: Line[];
  mood: number | null; reflection: string; tasks: PTask[]; sessions: Session[];
  ddays: { id: string; title: string; date: string }[]; recent_subjects: string[]; study_minutes: number;
};
type Tool = 'pen' | 'eraser' | 'hl';
type Side = 'left' | 'right';

const START = 6 * 60;
const END = 26 * 60;
const STEP = 10;
const LINES = 15;
const PENS = ['#1c1c1e', '#3563e9', '#e5484d'];
const SIZES = [2.2, 4];
const hmShort = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

function dayMinute(iso: string, resetHour: number) {
  const d = new Date(new Date(iso).getTime() + 9 * 3600_000);
  const m = d.getUTCHours() * 60 + d.getUTCMinutes();
  return m < resetHour * 60 ? m + 1440 : m;
}
const toCells = (plan: Block[]) => { const m = new Map<number, string>(); for (const b of plan) for (let x = b.s; x < b.e; x += STEP) m.set(x, b.subject); return m; };
function toBlocks(cells: Map<number, string>): Block[] {
  const out: Block[] = [];
  for (const m of [...cells.keys()].sort((a, b) => a - b)) {
    const subject = cells.get(m)!;
    const last = out[out.length - 1];
    if (last && last.e === m && last.subject === subject) last.e = m + STEP; else out.push({ s: m, e: m + STEP, subject });
  }
  return out;
}

/* Page ----------------------------------------------------------------------------------- */
export default function Planner() {
  const { settings } = useSession();
  const run = useAction();
  const qc = useQueryClient();
  const today = todayKST();
  const [date, setDate] = useState(today);
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState(PENS[0]);
  const [size, setSize] = useState(SIZES[0]);
  const [label, setLabel] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  const [fingerDraw, setFingerDraw] = useState(false);
  const undo = useRef<{ side: Side; strokes: Stroke[] }[]>([]);
  const [, bump] = useState(0);
  const key = useMemo(() => ['planner', date], [date]);
  const q = useQuery({ queryKey: key, queryFn: () => get<Day>(`/api/planner/${date}`), staleTime: 15_000 });
  const d = q.data;

  const save = useCallback(async (body: Partial<Pick<Day, 'goal' | 'plan' | 'marks' | 'lines' | 'mood' | 'reflection'>>) => {
    qc.setQueryData<Day>(key, (old) => (old ? { ...old, ...body } : old));
    await run(() => put(`/api/planner/${date}`, body));
  }, [qc, key, run, date]);

  // Handwriting is saved shortly after the pen lifts, per page.
  const inkTimer = useRef<Record<Side, number | undefined>>({ left: undefined, right: undefined });
  const setInk = useCallback((side: Side, strokes: Stroke[], record = true) => {
    const prev = (qc.getQueryData<Day>(key)?.ink?.[side]) ?? [];
    if (record) { undo.current.push({ side, strokes: prev }); if (undo.current.length > 60) undo.current.shift(); bump((n) => n + 1); }
    qc.setQueryData<Day>(key, (old) => (old ? { ...old, ink: { ...old.ink, [side]: strokes } } : old));
    window.clearTimeout(inkTimer.current[side]);
    inkTimer.current[side] = window.setTimeout(() => { void run(() => put(`/api/planner/${date}`, { ink: { [side]: strokes } })); }, 900);
  }, [qc, key, run, date]);
  useEffect(() => { undo.current = []; bump((n) => n + 1); }, [date]);

  const brushes = useMemo(() => [...new Set([...settings.subjects, ...(d?.recent_subjects ?? []), ...(d?.plan ?? []).map((b) => b.subject), '식사', '이동', '휴식'])].filter(Boolean).slice(0, 14), [settings.subjects, d]);
  useEffect(() => { if (tool === 'hl' && !label && brushes.length) setLabel(brushes[0]); }, [tool, label, brushes]);

  const pen = { tool, color, size, fingerDraw };
  return (
    <div className="pl">
      <aside className="pl-rail" aria-label="플래너 도구">
        <div className="pl-rail__group">
          <button type="button" aria-label="전날" onClick={() => setDate(addDays(date, -1))}><ChevronLeft /></button>
          <button type="button" className={`pl-rail__today${date === today ? ' on' : ''}`} onClick={() => setDate(today)}>오늘</button>
          <button type="button" aria-label="다음날" onClick={() => setDate(addDays(date, 1))}><ChevronRight /></button>
        </div>
        <div className="pl-rail__group">
          <button type="button" aria-label="펜" aria-pressed={tool === 'pen'} className={tool === 'pen' ? 'on' : ''} onClick={() => setTool('pen')}><PenLine /></button>
          {tool === 'pen' && PENS.map((c) => <button type="button" key={c} aria-label="펜 색" aria-pressed={color === c} className={`pl-swatch${color === c ? ' on' : ''}`} onClick={() => setColor(c)}><i style={{ background: c }} /></button>)}
          {tool === 'pen' && SIZES.map((s) => <button type="button" key={s} aria-label={s === SIZES[0] ? '가는 펜' : '굵은 펜'} aria-pressed={size === s} className={`pl-size${size === s ? ' on' : ''}`} onClick={() => setSize(s)}><i style={{ width: s * 2.4, height: s * 2.4 }} /></button>)}
          <button type="button" aria-label="지우개" aria-pressed={tool === 'eraser'} className={tool === 'eraser' ? 'on' : ''} onClick={() => setTool('eraser')}><Eraser /></button>
          <button type="button" aria-label="형광펜으로 시간 칠하기" aria-pressed={tool === 'hl'} className={tool === 'hl' ? 'on' : ''} onClick={() => setTool('hl')}><Highlighter /></button>
        </div>
        <div className="pl-rail__group">
          <button type="button" aria-label="되돌리기" disabled={!undo.current.length} onClick={() => {
            const last = undo.current.pop(); bump((n) => n + 1);
            if (last) setInk(last.side, last.strokes, false);
          }}><Undo2 /></button>
          <button type="button" aria-label="키보드로 쓰기" aria-pressed={typing} className={typing ? 'on' : ''} onClick={() => setTyping(!typing)}><Keyboard /></button>
          <button type="button" aria-label="손가락으로 쓰기" aria-pressed={fingerDraw} className={fingerDraw ? 'on' : ''} onClick={() => setFingerDraw(!fingerDraw)}><Hand /></button>
        </div>
      </aside>
      {tool === 'hl' && (
        <div className="pl-labels" role="radiogroup" aria-label="형광펜">
          {brushes.map((b) => (
            <button type="button" role="radio" aria-checked={label === b} key={b} className={label === b ? 'on' : ''} style={{ '--sc': subjectColor(settings.subjects, b) } as React.CSSProperties} onClick={() => setLabel(b)}><i />{b}</button>
          ))}
        </div>
      )}
      <div className="pl-book">
        {!d ? (
          <><div className="pl-page"><Skeleton h={600} /></div><div className="pl-page"><Skeleton h={600} /></div></>
        ) : (
          <>
            <Paper side="left" strokes={d.ink.left ?? []} pen={pen} onInk={setInk}>
              <LeftPage key={`l-${date}`} d={d} date={date} today={today} typing={typing} subjects={settings.subjects} save={save} />
            </Paper>
            <Paper side="right" strokes={d.ink.right ?? []} pen={pen} onInk={setInk}>
              <RightPage key={`r-${date}`} d={d} date={date} today={today} typing={typing} subjects={settings.subjects} resetHour={settings.dayResetHour ?? 4} tool={tool} label={label} save={save} />
            </Paper>
          </>
        )}
      </div>
    </div>
  );
}

/* Paper with an ink layer ---------------------------------------------------------------- */
function strokePath(points: number[][], w: number, scale: number) {
  const outline = getStroke(points.map(([x, y, p]) => [x * scale, y * scale, (p ?? 50) / 100]), {
    size: w * scale * 2.2, thinning: 0.55, smoothing: 0.6, streamline: 0.45,
    simulatePressure: points.every((p) => p[2] == null || p[2] === 50),
  });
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

function Paper({ side, strokes, pen, onInk, children }: { side: Side; strokes: Stroke[]; pen: { tool: Tool; color: string; size: number; fingerDraw: boolean }; onInk: (side: Side, s: Stroke[]) => void; children: React.ReactNode }) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef<Stroke | null>(null);
  const erasing = useRef<Stroke[] | null>(null);
  const penRef = useRef(pen); penRef.current = pen;
  const strokesRef = useRef(strokes); strokesRef.current = strokes;

  const draw = useCallback(() => {
    const el = wrap.current; const cv = canvas.current;
    if (!el || !cv) return;
    const w = el.clientWidth; const h = el.clientHeight;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const ctx = cv.getContext('2d'); if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const scale = w / 1000;
    for (const s of [...(erasing.current ?? strokesRef.current), ...(live.current ? [live.current] : [])]) {
      const path = strokePath(s.p, s.w, scale);
      if (path) { ctx.fillStyle = s.c; ctx.fill(path); }
    }
  }, []);
  useLayoutEffect(() => { draw(); }, [strokes, draw]);
  useEffect(() => {
    const el = wrap.current; if (!el) return;
    const ro = new ResizeObserver(() => draw()); ro.observe(el);
    // Apple Pencil must never scroll the page; fingers still do.
    const stopStylus = (e: TouchEvent) => {
      const t = e.touches[0] as Touch & { touchType?: string };
      if (t?.touchType === 'stylus' && !(e.target as HTMLElement).closest('input, textarea, button')) e.preventDefault();
    };
    el.addEventListener('touchstart', stopStylus, { passive: false });
    el.addEventListener('touchmove', stopStylus, { passive: false });
    return () => { ro.disconnect(); el.removeEventListener('touchstart', stopStylus); el.removeEventListener('touchmove', stopStylus); };
  }, [draw]);

  const point = (e: { clientX: number; clientY: number; pointerType: string; pressure: number }) => {
    const r = wrap.current!.getBoundingClientRect();
    const k = 1000 / r.width;
    return [Math.round((e.clientX - r.left) * k * 10) / 10, Math.round((e.clientY - r.top) * k * 10) / 10, e.pointerType === 'pen' ? Math.round((e.pressure || 0.5) * 100) : 50];
  };
  const eraseAt = (x: number, y: number) => {
    const src = erasing.current ?? strokesRef.current;
    const r = 14;
    const next = src.filter((s) => !s.p.some(([px, py]) => (px - x) ** 2 + (py - y) ** 2 < r * r));
    if (next.length !== src.length) { erasing.current = next; draw(); }
  };
  const onDown = (e: React.PointerEvent) => {
    const p = penRef.current;
    if (p.tool === 'hl') return;
    if ((e.target as HTMLElement).closest('[data-hit], input, textarea, button')) return;
    if (e.pointerType !== 'pen' && !(p.fingerDraw || e.pointerType === 'mouse')) return;
    e.preventDefault();
    wrap.current?.setPointerCapture(e.pointerId);
    const pt = point(e);
    if (p.tool === 'eraser') { erasing.current = strokesRef.current; eraseAt(pt[0], pt[1]); return; }
    live.current = { c: p.color, w: p.size, p: [pt] };
    draw();
  };
  const onMove = (e: React.PointerEvent) => {
    if (!live.current && !erasing.current) return;
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
    for (const ev of events.length ? events : [e.nativeEvent]) {
      const pt = point(ev);
      if (erasing.current) eraseAt(pt[0], pt[1]);
      else if (live.current) live.current.p.push(pt);
    }
    if (live.current) draw();
  };
  const onUp = () => {
    if (live.current) {
      const s = live.current; live.current = null;
      if (s.p.length === 1) s.p.push([s.p[0][0] + 0.5, s.p[0][1] + 0.5, s.p[0][2]]);
      onInk(side, [...strokesRef.current, s]);
    } else if (erasing.current) {
      const next = erasing.current; erasing.current = null;
      if (next.length !== strokesRef.current.length) onInk(side, next); else draw();
    }
  };

  return (
    <div ref={wrap} className={`pl-page is-${side}${pen.fingerDraw && pen.tool !== 'hl' ? ' is-finger' : ''}`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
      {children}
      <canvas ref={canvas} className="pl-ink" aria-hidden />
    </div>
  );
}

/* Marks: circle, triangle, cross, arrow ---------------------------------------------------- */
function MarkBox({ mark, onTap, auto }: { mark: Mark; onTap?: () => void; auto?: boolean }) {
  const icon = (
    <svg viewBox="0 0 24 24" aria-hidden>
      {mark === 'done' && <circle cx="12" cy="12" r="7.5" />}
      {mark === 'half' && <path d="M12 5l7.5 13h-15z" />}
      {mark === 'no' && <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />}
      {mark === 'later' && <path d="M5 12h13M13 6.5l5.5 5.5-5.5 5.5" />}
    </svg>
  );
  const label = { '': '표시 안 함', done: '했어요', half: '반만 했어요', no: '못 했어요', later: '미뤘어요' }[mark];
  if (!onTap) return <span className={`pl-mark is-${mark || 'none'}${auto ? ' is-auto' : ''}`} aria-label={label}>{icon}</span>;
  return <button type="button" data-hit className={`pl-mark is-${mark || 'none'}`} aria-label={label} onClick={onTap}>{icon}</button>;
}

/* Left page: date, D-day, goal, to-do lines ------------------------------------------------ */
function LeftPage({ d, date, today, typing, subjects, save }: { d: Day; date: string; today: string; typing: boolean; subjects: string[]; save: (b: Partial<Day>) => Promise<void> }) {
  const run = useAction();
  const qc = useQueryClient();
  const [goal, setGoal] = useState(d.goal);
  const free = Math.max(0, LINES - d.tasks.length);
  const [lines, setLines] = useState<Line[]>(() => Array.from({ length: Math.max(free, d.lines.length) }, (_, i) => d.lines[i] ?? { text: '', mark: '' }));
  const refresh = () => { for (const k of ['planner', 'tasks', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] }); };
  const taskMark = (t: PTask): Mark => (t.completed ? 'done' : d.marks[t.id] ?? '');
  async function stepTask(t: PTask) {
    const cur = taskMark(t);
    const next: Mark = cur === '' ? 'done' : cur === 'done' ? 'half' : cur === 'half' ? 'no' : '';
    navigator.vibrate?.(8);
    const marks = { ...d.marks };
    if (next === 'half' || next === 'no') marks[t.id] = next; else delete marks[t.id];
    const completed = next === 'done';
    qc.setQueryData<Day>(['planner', date], (old) => old ? { ...old, marks, tasks: old.tasks.map((x) => x.id === t.id ? { ...x, completed } : x) } : old);
    if (completed !== t.completed) {
      const r = await run(() => patch(`/api/tasks/${t.id}`, { completed }));
      if (!r) { refresh(); return; }
      for (const k of ['tasks', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] });
    }
    void save({ marks });
  }
  const saveLines = (next: Line[]) => { setLines(next); void save({ lines: next }); };
  const stepLine = (i: number) => {
    const order: Mark[] = ['', 'done', 'half', 'no', 'later'];
    navigator.vibrate?.(8);
    saveLines(lines.map((l, j) => (j === i ? { ...l, mark: order[(order.indexOf(l.mark) + 1) % order.length] } : l)));
  };
  const open = d.tasks.filter((t) => !t.completed && !(t.routine_id && t.material_page_to != null));
  return (
    <div className="pl-sheet">
      <header className="pl-date">
        <b>{Number(date.slice(5, 7))}.{date.slice(8, 10)}</b>
        <span className={date === today ? 'is-today' : ''}>{WEEKDAYS[weekdayOf(date)]}</span>
        <span className="pl-dday">{d.ddays.slice(0, 2).map((x) => <em key={x.id}>{x.title} {dday(x.date, date)}</em>)}</span>
      </header>
      <div className="pl-goal">
        <small>GOAL</small>
        {typing ? (
          <input value={goal} maxLength={200} aria-label="오늘의 목표" onChange={(e) => setGoal(e.target.value)} onBlur={() => { if (goal.trim() !== d.goal) void save({ goal: goal.trim() }); }} />
        ) : <span>{d.goal}</span>}
      </div>
      <div className="pl-sec">TO DO</div>
      <ul className="pl-lines">
        {d.tasks.map((t) => {
          const auto = Boolean(t.routine_id && t.material_page_to != null);
          return (
            <li key={t.id} className={`is-${taskMark(t) || 'none'}`}>
              {auto ? <MarkBox mark={taskMark(t)} auto /> : <MarkBox mark={taskMark(t)} onTap={() => void stepTask(t)} />}
              <span className="pl-line__text"><i style={{ background: subjectColor(subjects, t.category) }} />{t.title}</span>
            </li>
          );
        })}
        {lines.map((l, i) => (
          <li key={`f${i}`} className={`is-${l.mark || 'none'}`}>
            <MarkBox mark={l.mark} onTap={() => stepLine(i)} />
            {typing ? (
              <input className="pl-line__input" value={l.text} maxLength={120} aria-label={`할 일 ${i + 1}`}
                onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
                onBlur={() => { if (JSON.stringify(lines) !== JSON.stringify(d.lines)) void save({ lines }); }}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  const nx = e.currentTarget.closest('li')?.nextElementSibling?.querySelector('input');
                  if (nx) (nx as HTMLInputElement).focus(); else e.currentTarget.blur();
                }} />
            ) : <span className="pl-line__text">{l.text}</span>}
          </li>
        ))}
      </ul>
      {open.length > 0 && (
        <button type="button" data-hit className="pl-carry" onClick={async () => {
          const r = await run(() => post(`/api/daily/${date}/carry-over`, { to: addDays(date, 1), ids: open.map((t) => t.id) }));
          if (r) {
            navigator.vibrate?.(10);
            // Today's page keeps the moved ones with an arrow, the way it is drawn on paper.
            const rest = lines.filter((l) => l.text || l.mark);
            saveLines([...open.map((t) => ({ text: t.title, mark: 'later' as Mark })), ...rest].slice(0, 40));
            refresh();
          }
        }}>남은 할 일 내일로</button>
      )}
    </div>
  );
}

/* Right page: time boxes (PLAN painted, DONE from records), mood, comment ------------------- */
function RightPage({ d, date, today, typing, subjects, resetHour, tool, label, save }: { d: Day; date: string; today: string; typing: boolean; subjects: string[]; resetHour: number; tool: Tool; label: string | null; save: (b: Partial<Day>) => Promise<void> }) {
  const [cells, setCells] = useState(() => toCells(d.plan));
  const [text, setText] = useState(d.reflection);
  const drag = useRef<{ erase: boolean; last: number | null } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const actual = useMemo(() => {
    const m = new Map<number, string>();
    for (const s of d.sessions) {
      const a = dayMinute(s.started_at, resetHour);
      let b = dayMinute(s.ended_at, resetHour);
      if (b < a) b += 1440;
      for (let c = Math.floor(a / STEP) * STEP; c < b; c += STEP) if (Math.min(b, c + STEP) - Math.max(a, c) >= 5) m.set(c, s.subject || '공부');
    }
    return m;
  }, [d.sessions, resetHour]);
  const [now, setNow] = useState(() => nowMinutesKST());
  useEffect(() => { const t = window.setInterval(() => setNow(nowMinutesKST()), 60_000); return () => window.clearInterval(t); }, []);
  const nowM = date === today ? now : null;

  const painting = tool === 'hl' && Boolean(label);
  const cellAt = (x: number, y: number) => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const v = el?.closest<HTMLElement>('[data-m]')?.dataset.m;
    return v == null ? null : Number(v);
  };
  const paint = (m: number) => {
    if (!label || !drag.current || drag.current.last === m) return;
    drag.current.last = m;
    setCells((prev) => { const n = new Map(prev); if (drag.current?.erase) n.delete(m); else n.set(m, label); return n; });
  };
  const onDown = (e: React.PointerEvent) => {
    if (!painting) return;
    const m = cellAt(e.clientX, e.clientY);
    if (m == null) return;
    e.preventDefault(); e.stopPropagation();
    grid.current?.setPointerCapture(e.pointerId);
    drag.current = { erase: cells.get(m) === label, last: null };
    navigator.vibrate?.(6);
    paint(m);
  };
  const onMove = (e: React.PointerEvent) => { if (drag.current) { const m = cellAt(e.clientX, e.clientY); if (m != null) paint(m); } };
  const onUp = () => {
    if (!drag.current) return;
    drag.current = null;
    setCells((cur) => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => void save({ plan: toBlocks(cur) }), 400); return cur; });
  };

  const hours: number[] = [];
  for (let h = START; h < END; h += 60) hours.push(h);
  const planned = toBlocks(cells).reduce((a, b) => a + b.e - b.s, 0);
  const labels = ['아쉬워요', '조금 아쉬워요', '보통', '좋아요', '아주 좋아요'];
  return (
    <div className="pl-sheet">
      <header className="pl-time-head">
        <span><small>공부</small><b>{hmShort(d.study_minutes)}</b></span>
        <span><small>계획</small><b>{hmShort(planned)}</b></span>
        <span className="pl-mood" role="radiogroup" aria-label="오늘 만족도">
          {[1, 2, 3, 4, 5].map((n) => (
            <button type="button" data-hit role="radio" aria-checked={d.mood === n} aria-label={labels[n - 1]} key={n} className={d.mood != null && n <= d.mood ? 'on' : ''} onClick={() => { navigator.vibrate?.(6); void save({ mood: d.mood === n ? null : n }); }}>
              <svg viewBox="0 0 24 24" aria-hidden><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" /></svg>
            </button>
          ))}
        </span>
      </header>
      <div ref={grid} className={`pl-grid${painting ? ' is-painting' : ''}`} data-hit={painting ? '' : undefined} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        <div className="pl-row is-head" aria-hidden><span /><span>PLAN</span><span>DONE</span></div>
        {hours.map((h) => (
          <div key={h} className="pl-row">
            <span className="pl-hour">{String(Math.floor(h / 60) % 24).padStart(2, '0')}</span>
            <span className="pl-half">
              {[0, 1, 2, 3, 4, 5].map((i) => {
                const m = h + i * STEP; const p = cells.get(m);
                return <span key={m} data-m={m} className={`pl-cell${p ? ' on' : ''}`} style={p ? ({ '--c': subjectColor(subjects, p) } as React.CSSProperties) : undefined} title={p} />;
              })}
            </span>
            <span className="pl-half is-done">
              {[0, 1, 2, 3, 4, 5].map((i) => {
                const m = h + i * STEP; const a = actual.get(m);
                return <span key={m} className={`pl-cell${a ? ' on' : ''}${nowM != null && m <= nowM && nowM < m + STEP ? ' is-now' : ''}`} style={a ? ({ '--c': subjectColor(subjects, a) } as React.CSSProperties) : undefined} title={a} />;
              })}
            </span>
          </div>
        ))}
      </div>
      <div className="pl-sec">COMMENT</div>
      {typing ? (
        <textarea className="pl-comment is-typing" value={text} maxLength={5000} aria-label="하루 돌아보기" onChange={(e) => setText(e.target.value)} onBlur={() => { if (text !== d.reflection) void save({ reflection: text }); }} />
      ) : <div className="pl-comment">{d.reflection}</div>}
    </div>
  );
}
