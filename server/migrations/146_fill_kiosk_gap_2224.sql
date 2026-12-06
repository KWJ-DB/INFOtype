-- 2026-12-06 22:24–22:28 (14교시): the kiosk lost the face while the student sat there (told by the student). Filled.
INSERT INTO public.kiosk_seen(user_id, started_at, last_at)
SELECT DISTINCT user_id, timestamptz '2026-12-06 22:23:00+09', timestamptz '2026-12-06 22:29:00+09'
  FROM public.kiosk_seen
 WHERE last_at >= '2026-12-06 22:00:00+09' AND started_at < '2026-12-06 22:50:00+09';
