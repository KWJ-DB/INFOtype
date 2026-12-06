-- 2026-12-06 14교시 (22:00–22:50): the student sat through it (told by the student); the kiosk's breaks in it are filled.
INSERT INTO public.kiosk_seen(user_id, started_at, last_at)
SELECT DISTINCT user_id, timestamptz '2026-12-06 22:00:00+09', LEAST(now(), timestamptz '2026-12-06 22:50:00+09')
  FROM public.kiosk_seen
 WHERE last_at >= '2026-12-06 22:00:00+09' AND started_at < '2026-12-06 22:50:00+09';
