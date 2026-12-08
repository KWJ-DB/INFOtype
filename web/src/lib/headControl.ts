/**
 * 고개로 누르기 (kiosk, a setting): the camera side. Only while a popup is up and the student is in front, the face
 * is read about 14 times a second and handed to the judging part (headCore): a small turn picks a button, a short "아" or a small 끄덕 presses it.
 */
import { detectFace, loadPresenceFaceModel } from './studyWatch';
import { makeHeadCore, type Look } from './headCore';

type P = { x: number; y: number };

export function startHeadControl(getVideo: () => HTMLVideoElement | null, isOn: () => boolean) {
  let stop = false;
  let popEl: Element | null = null;
  let core: ReturnType<typeof makeHeadCore> | null = null;
  let list: HTMLElement[] = [];
  const clearMarks = () => document.querySelectorAll('.is-head').forEach((b) => b.classList.remove('is-head'));
  const mark = () => { clearMarks(); if (core?.ready) list[core.choice]?.classList.add('is-head'); };
  void (async () => {
    const face = await loadPresenceFaceModel().catch(() => null);
    if (!face) return;
    const loop = () => {
      if (stop) return;
      const pop = document.querySelector('.kio-pop');
      const video = getVideo();
      const typing = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement;
      if (!pop || !video || video.readyState < 2 || !isOn() || typing) { clearMarks(); popEl = null; core = null; window.setTimeout(loop, 600); return; }
      if (pop !== popEl) {
        popEl = pop;
        list = [...pop.querySelectorAll<HTMLElement>('button:not([disabled])')]
          .filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
          .sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return Math.abs(ra.top - rb.top) > 24 ? ra.top - rb.top : ra.left - rb.left; });
        const main = list.findIndex((b) => b.classList.contains('kio-pop__btn') || b.classList.contains('round-send'));
        core = list.length ? makeHeadCore(list.length, main >= 0 ? main : 0) : null;
        clearMarks();
      }
      if (!core) { window.setTimeout(loop, 300); return; }
      let look: Look | null = null;
      try {
        const r = detectFace(face, video);
        const lm = r.faceLandmarks?.[0] as P[] | undefined;
        const m = r.facialTransformationMatrixes?.[0]?.data;
        if (lm && lm.length >= 455 && m) {
          // the nose between the two sides of the face, in the camera's picture
          const l = lm[234], rr = lm[454], nose = lm[1];
          const w = rr.x - l.x;
          const c = r.faceBlendshapes?.[0]?.categories ?? [];
          const blink = ((c.find((x) => x.categoryName === 'eyeBlinkLeft')?.score ?? 0) + (c.find((x) => x.categoryName === 'eyeBlinkRight')?.score ?? 0)) / 2;
          const mouth = c.find((x) => x.categoryName === 'jawOpen')?.score ?? 0;
          if (Math.abs(w) > 1e-4) look = { t: performance.now(), turn: (nose.x - (l.x + rr.x) / 2) / Math.abs(w), pitch: (Math.atan2(m[6], m[10]) * 180) / Math.PI, open: blink < 0.6, mouth };
        }
      } catch { look = null; }
      const a = core.look(look);
      mark();
      if (a?.kind === 'press') {
        const b = list[a.index];
        clearMarks();
        if (b) { b.classList.add('is-head-press'); window.setTimeout(() => b.classList.remove('is-head-press'), 400); b.click(); }
        popEl = null; core = null;
        window.setTimeout(loop, 900); return;
      }
      window.setTimeout(loop, 70);
    };
    loop();
  })();
  return () => { stop = true; clearMarks(); };
}
