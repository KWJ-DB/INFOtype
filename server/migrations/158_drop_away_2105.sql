-- 2026-12-09 around 21:00–21:10: a 자리 비움 the camera made up (told by the student). Taken out, the time kept as seated.
DELETE FROM public.kiosk_seat WHERE kind = 'away' AND at >= '2026-12-09 20:55:00+09' AND at < '2026-12-09 21:11:00+09';
INSERT INTO public.kiosk_seen(user_id, started_at, last_at)
SELECT DISTINCT user_id, timestamptz '2026-12-09 20:55:00+09', timestamptz '2026-12-09 21:11:00+09'
  FROM public.kiosk_seen
 WHERE last_at >= '2026-12-09 20:30:00+09' AND started_at < '2026-12-09 21:11:00+09';
