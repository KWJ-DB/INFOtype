-- 2026-12-06 13교시: the kiosk lost the face from about 21:27 to 21:30 while the student sat there (told by the student).
-- That one gap is filled; nothing else is touched.
INSERT INTO public.kiosk_seen(user_id, started_at, last_at)
SELECT a.user_id, a.last_at, b.started_at
  FROM public.kiosk_seen a
  JOIN public.kiosk_seen b ON b.user_id = a.user_id
 WHERE a.last_at BETWEEN '2026-12-06 21:22:00+09' AND '2026-12-06 21:29:00+09'
   AND b.started_at BETWEEN '2026-12-06 21:27:00+09' AND '2026-12-06 21:34:00+09'
   AND b.started_at > a.last_at
   AND NOT EXISTS (SELECT 1 FROM public.kiosk_seen c WHERE c.user_id = a.user_id AND c.started_at > a.last_at AND c.started_at < b.started_at);
