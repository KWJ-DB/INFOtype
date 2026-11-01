import { useEffect, useRef, useState } from 'react';

/** One render at a time: phones choke when a dozen PDF pages draw at once. */
let queue: Promise<unknown> = Promise.resolve();
const enqueue = <T,>(job: () => Promise<T>) => { const run = queue.then(job, job); queue = run.catch(() => undefined); return run; };
let lib: Promise<typeof import('pdfjs-dist')> | null = null;
const pdfjs = () => (lib ??= import('pdfjs-dist').then((m) => { m.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString(); return m; }));

/** Draws one cut-out question (a small PDF from the server) at the card's width, once it scrolls into view. */
export function QuestionView({ src }: { src: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let cancelled = false;
    const draw = () => enqueue(async () => {
      if (cancelled) return;
      setState('loading');
      try {
        const lib = await pdfjs();
        const res = await fetch(src, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(String(res.status));
        const doc = await lib.getDocument({ data: new Uint8Array(await res.arrayBuffer()) }).promise;
        const page = await doc.getPage(1);
        const base = page.getViewport({ scale: 1 });
        const cssW = el.clientWidth || base.width;
        const vp = page.getViewport({ scale: (cssW / base.width) * Math.min(2, window.devicePixelRatio || 1) });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        canvas.style.width = '100%';
        await page.render({ canvasContext: canvas.getContext('2d')!, viewport: vp }).promise;
        void doc.destroy();
        if (cancelled) return;
        el.replaceChildren(canvas);
        setState('ok');
      } catch {
        if (!cancelled) setState('error');
      }
    });
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { io.disconnect(); void draw(); } }, { rootMargin: '300px' });
    io.observe(el);
    return () => { cancelled = true; io.disconnect(); };
  }, [src]);
  return (
    <div className={`qview is-${state}`}>
      <div ref={box} />
      {(state === 'idle' || state === 'loading') && <span className="qview-wait">문항 불러오는 중…</span>}
      {state === 'error' && <span className="qview-wait">이 문항을 시험지에서 찾지 못했어요.</span>}
    </div>
  );
}
