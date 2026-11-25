import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { pollActive, setPauseNow, togglePauseNow } from '../pages/materials-common';
import { sittingFocus, useStudyWatch, watchesHere } from '../lib/studyWatch';
import { WatchPanel } from './WatchPanel';
import { confirmMe } from '../lib/confirmMe';
import type { Active } from '../pages/materials-common';
import { FocusMode } from './FocusMode';
import { BURST_MS, scanBurst } from './ScanBurst';
import { mockLimit } from '../lib/mockLimits';
import { useToast } from './ui';

const KEY = 'infotype.padTimer';
/** An iPad (or another big touch screen) shows the timer by itself; any device can turn it on or off. */
export function padTimerOn(): boolean {
  try {
    const v = localStorage.getItem(KEY);
    if (v === '1') return true;
    if (v === '0') return false;
  } catch { /* no storage */ }
  const ipad = /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  return ipad || (navigator.maxTouchPoints > 1 && Math.min(window.screen.width, window.screen.height) >= 700);
}
export function setPadTimer(on: boolean) {
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* ignore */ }
  window.dispatchEvent(new Event('infotype:pad-timer'));
}

/**
 * 패드 타이머: with the site open on any screen, a sitting started elsewhere (the phone's camera on a label)
 * opens the big timer here within a few seconds. Closing or finishing hides it without changing this device's page.
 */
export function PadTimerHost() {
  const qc = useQueryClient();
  const activeId = qc.getQueryData<{ material_id?: string } | null>(['material-active'])?.material_id;
  const { data: hwNow } = useQuery({ queryKey: ['material-homework', activeId], queryFn: () => get<{ registered?: HwT | null; current?: HwT | null; open?: HwT[] }>(`/api/materials/${activeId}/homework`), enabled: Boolean(activeId), staleTime: 30_000 });
  const hwLine = homeworkLine(hwNow);
  const navigate = useNavigate();
  const [on, setOn] = useState(padTimerOn);
  useEffect(() => { const f = () => setOn(padTimerOn()); window.addEventListener('infotype:pad-timer', f); return () => window.removeEventListener('infotype:pad-timer', f); }, []);
  const { data: active } = useQuery({
    queryKey: ['material-active'],
    queryFn: () => pollActive(qc, () => get<Active | null>('/api/materials/active')),
    enabled: on,
    refetchInterval: (q) => (!on ? false : q.state.data === null ? 10000 : 1500),
    refetchIntervalInBackground: false,
  });
  const { data: exams } = useQuery({ queryKey: ['mock-exams'], queryFn: () => get<{ id: string; material_id: string | null; subject: string; title: string; answer_key: number[]; started_at?: string; duration_minutes?: number }[]>('/api/mock-exams'), enabled: on && Boolean(active), staleTime: 60_000 });
  const exam = active?.mock_exam ?? (active ? exams?.find((x) => x.material_id === active.material_id) : undefined);
  const [hidden, setHidden] = useState<string | null>(null);
  useEffect(() => { if (!active) setHidden(null); }, [active]);
  const seen = useRef<string | null>(null);
  const [shownId, setShownId] = useState<string | null>(null);
  const finishingExam = useRef(false);
  const toast = useToast();
  useEffect(() => {
    if (!active) { seen.current = null; setShownId(null); finishingExam.current = false; return; }
    if (seen.current === active.id) return;
    seen.current = active.id;
    // The account-wide ScanBurstHost plays the one start event from the phone.
    // Do not publish a second, locally-generated start animation from the pad timer.
    const t = setTimeout(() => setShownId(active.id), BURST_MS - 120);
    return () => clearTimeout(t);
  }, [active?.id]);
  const visible = Boolean(on && active && shownId === active.id && hidden !== active.id && window.location.pathname !== '/scan');
  // A sitting started from the phone's scan: the pad's camera keeps watch here too (timer runs only while focused).
  const watch = useStudyWatch(visible && watchesHere(), {
    autoPause: !exam,
    onPause: (p) => { const a = qc.getQueryData<Active | null>(['material-active']) ?? (active as unknown as Active); if (a) setPauseNow(qc, a, (x) => post('/api/materials/active/pause', { paused: x }), p); },
    isPaused: () => Boolean(qc.getQueryData<Active | null>(['material-active'])?.paused_at),
  });
  if (!on || !active || !visible) return null;
  return (
    <FocusMode
      title={active.title}
      startedAt={exam?.started_at ?? active.started_at}
      subtitle={hwLine}
      pausedAt={exam ? null : active.paused_at ?? null}
      pausedSeconds={exam ? 0 : active.paused_seconds ?? 0}
      onPause={exam ? undefined : () => togglePauseNow(qc, active as unknown as Active, (paused) => post('/api/materials/active/pause', { paused }))}
      timer={exam ? null : active.time_limit_minutes ?? null}
      below={watch.state !== 'off' ? <WatchPanel state={watch.state} stats={watch.stats} live={watch.live} onRetry={watch.retry} /> : null}
      onClose={() => setHidden(active.id)}
      limit={exam ? (exam.duration_minutes || mockLimit(exam.subject, exam)) : undefined}
      finishLabel={exam ? 'OMR 제출하러 가기' : undefined}
      onFinish={() => {
        if (finishingExam.current) return;
        if (exam) {
          // handing in the exam: it must be me first
          finishingExam.current = true;
          void confirmMe().then((me) => {
            finishingExam.current = false;
            if (!me.ok) { toast(me.reason, 'error'); return; }
            submitExam();
          });
          return;
        }
        // the camera's numbers go with the sitting when it is handed in
        const r = watch.report(); if (r) sittingFocus.set(active.id, r);
        setHidden(active.id);
      }}
    />
  );
  function submitExam() {
        if (!active || !exam) return;
        setHidden(active.id);
        finishingExam.current = true;
        // Save the sitting first, then open the same OMR camera flow as a manual submission.
        void post(`/api/materials/sessions/${active.id}/finish`, { done: true, focus: watch.report() ?? undefined }).then(() => {
          scanBurst(active.title, 'submit');
          navigate(`/mock-exams?grade=${exam.id}`);
        }).catch((error) => {
          finishingExam.current = false;
          setHidden(null);
          toast((error as Error).message || '모의고사를 제출하지 못했어요.', 'error');
        });
  }
}

type HwT = { title: string; due_date: string; material_page_from?: number | null; material_page_to?: number | null };
export function homeworkLine(hw: { registered?: HwT | null; current?: HwT | null; open?: HwT[]; no_homework?: boolean } | undefined | null) {
  if (!hw) return '';
  if (hw.no_homework) return '숙제없음';
  const t = hw.registered ?? hw.current ?? hw.open?.[0] ?? null;
  if (!t) return '숙제없음';
  const range = t.material_page_from != null || t.material_page_to != null ? `${t.material_page_from ?? t.material_page_to}–${t.material_page_to ?? t.material_page_from}쪽` : t.title.replace(/^.*?숙제 · /, '');
  return `숙제 ${range}`;
}
