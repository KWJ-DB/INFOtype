import { useCallback, useEffect, useRef, useState } from 'react';
import { Eraser, Grid3x3, Highlighter, PenLine, Redo2, Rows3, Square, Trash2, Undo2 } from 'lucide-react';
import type { Drawing, Stroke } from '../lib/types';

export const BOARD_W = 1200;
export const BOARD_H = 800;
const INKS = ['#1c1c1e', '#2f6feb', '#12a37a', '#d9465f', '#e0912b', '#8a5cf6'];
const SIZES = [2, 4, 8];

export const emptyDrawing = (): Drawing => ({ width: BOARD_W, height: BOARD_H, background: 'blank', strokes: [] });

function paintBackground(ctx: CanvasRenderingContext2D, d: Drawing) {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, d.width, d.height);
  if (d.background === 'blank') return;
  ctx.strokeStyle = '#e4e7ec';
  ctx.lineWidth = 1;
  const step = 40;
  ctx.beginPath();
  if (d.background === 'grid') for (let x = step; x < d.width; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, d.height); }
  for (let y = step; y < d.height; y += step) { ctx.moveTo(0, y); ctx.lineTo(d.width, y); }
  ctx.stroke();
}

function paintStroke(ctx: CanvasRenderingContext2D, s: Stroke) {
  const pts = s.points;
  if (!pts.length) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalCompositeOperation = 'source-over';
  ctx.strokeStyle = s.tool === 'eraser' ? '#ffffff' : s.color;
  ctx.globalAlpha = s.tool === 'marker' ? 0.35 : 1;
  const width = (p?: number) => (s.tool === 'pen' ? s.size * (0.55 + 0.9 * (p ?? 0.5)) : s.size * (s.tool === 'marker' ? 3 : 4));
  if (pts.length === 1) {
    ctx.fillStyle = ctx.strokeStyle;
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], width(pts[0][2]) / 2, 0, Math.PI * 2);
    ctx.fill();
  } else if (s.tool === 'marker') {
    ctx.lineWidth = width();
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (const p of pts.slice(1)) ctx.lineTo(p[0], p[1]);
    ctx.stroke();
  } else {
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1, p] = pts[i];
      ctx.lineWidth = width(p);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
  }
  ctx.restore();
}

export function renderDrawing(canvas: HTMLCanvasElement, d: Drawing, pixelRatio = 1) {
  canvas.width = d.width * pixelRatio;
  canvas.height = d.height * pixelRatio;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  paintBackground(ctx, d);
  for (const s of d.strokes) paintStroke(ctx, s);
}

export function MemoThumb({ drawing }: { drawing: Drawing }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current) renderDrawing(ref.current, drawing, 0.4);
  }, [drawing]);
  return <canvas ref={ref} className="thumb" aria-label="그림 미리보기" />;
}

/** Pressure-aware drawing board for mouse, touch and Apple Pencil (palm rejection once a pen is used). */
export function DrawingBoard({ value, onChange }: { value: Drawing; onChange: (d: Drawing) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [tool, setTool] = useState<Stroke['tool']>('pen');
  const [color, setColor] = useState(INKS[0]);
  const [size, setSize] = useState(SIZES[1]);
  const [redo, setRedo] = useState<Stroke[]>([]);
  const current = useRef<Stroke | null>(null);
  const penSeen = useRef(false);
  const drawing = useRef(value);
  drawing.current = value;

  const redraw = useCallback(() => {
    if (canvas.current) renderDrawing(canvas.current, drawing.current, Math.min(2, window.devicePixelRatio || 1));
  }, []);
  useEffect(redraw, [value, redraw]);

  const point = (e: React.PointerEvent): [number, number, number] => {
    const rect = canvas.current!.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * value.width;
    const y = ((e.clientY - rect.top) / rect.height) * value.height;
    const p = e.pointerType === 'pen' ? e.pressure || 0.5 : 0.5;
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(p * 100) / 100];
  };

  const down = (e: React.PointerEvent) => {
    if (e.pointerType === 'pen') penSeen.current = true;
    if (penSeen.current && e.pointerType === 'touch') return; // palm rejection
    e.currentTarget.setPointerCapture(e.pointerId);
    current.current = { tool, color, size, points: [point(e)] };
  };
  const move = (e: React.PointerEvent) => {
    const s = current.current;
    if (!s) return;
    const events = 'getCoalescedEvents' in e.nativeEvent ? (e.nativeEvent as PointerEvent).getCoalescedEvents() : [];
    const list = events.length ? events : [e.nativeEvent];
    const ctx = canvas.current!.getContext('2d')!;
    for (const ev of list) {
      const pt = point({ ...e, clientX: ev.clientX, clientY: ev.clientY, pressure: ev.pressure } as React.PointerEvent);
      const last = s.points[s.points.length - 1];
      if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 0.8) continue;
      s.points.push(pt);
      paintStroke(ctx, { ...s, points: [last, pt] });
    }
  };
  const up = () => {
    const s = current.current;
    current.current = null;
    if (!s) return;
    setRedo([]);
    onChange({ ...drawing.current, strokes: [...drawing.current.strokes, s] });
  };

  return (
    <div className="board">
      <div className="board-tools" role="toolbar" aria-label="그리기 도구">
        <button type="button" className="tool" aria-pressed={tool === 'pen'} onClick={() => setTool('pen')} title="펜"><PenLine /></button>
        <button type="button" className="tool" aria-pressed={tool === 'marker'} onClick={() => setTool('marker')} title="형광펜"><Highlighter /></button>
        <button type="button" className="tool" aria-pressed={tool === 'eraser'} onClick={() => setTool('eraser')} title="지우개"><Eraser /></button>
        <span style={{ width: 8 }} />
        {INKS.map((c) => (
          <button type="button" key={c} className="ink" style={{ background: c }} aria-pressed={color === c && tool !== 'eraser'} onClick={() => { setColor(c); if (tool === 'eraser') setTool('pen'); }} aria-label={`색 ${c}`} />
        ))}
        <span style={{ width: 8 }} />
        {SIZES.map((s) => (
          <button type="button" key={s} className="tool" aria-pressed={size === s} onClick={() => setSize(s)} title={`굵기 ${s}`}>
            <span style={{ width: s + 3, height: s + 3, borderRadius: '50%', background: 'currentColor' }} />
          </button>
        ))}
        <span className="grow" />
        <button type="button" className="tool" onClick={() => onChange({ ...value, background: value.background === 'blank' ? 'grid' : value.background === 'grid' ? 'lines' : 'blank' })} title="배경 바꾸기">
          {value.background === 'grid' ? <Grid3x3 /> : value.background === 'lines' ? <Rows3 /> : <Square />}
        </button>
        <button type="button" className="tool" disabled={!value.strokes.length} onClick={() => { setRedo([...redo, value.strokes[value.strokes.length - 1]]); onChange({ ...value, strokes: value.strokes.slice(0, -1) }); }} title="되돌리기"><Undo2 /></button>
        <button type="button" className="tool" disabled={!redo.length} onClick={() => { onChange({ ...value, strokes: [...value.strokes, redo[redo.length - 1]] }); setRedo(redo.slice(0, -1)); }} title="다시 하기"><Redo2 /></button>
        <button type="button" className="tool" disabled={!value.strokes.length} onClick={() => { setRedo([]); onChange({ ...value, strokes: [] }); }} title="모두 지우기"><Trash2 /></button>
      </div>
      <canvas ref={canvas} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} aria-label="그림판" style={{ aspectRatio: `${value.width} / ${value.height}` }} />
    </div>
  );
}

/** PNG export used to save a drawing as a file. */
export function drawingToBlob(d: Drawing): Promise<Blob> {
  const c = document.createElement('canvas');
  renderDrawing(c, d, 2);
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('이미지를 만들지 못했어요.'))), 'image/png'));
}
