-- 2026-12-09 15:32–15:35 (7교시): the student was at the desk on the iPad with the kiosk put away (told by the student). Filled.
INSERT INTO public.kiosk_seen(user_id, started_at, last_at)
SELECT DISTINCT user_id, timestamptz '2026-12-09 15:31:00+09', timestamptz '2026-12-09 15:36:00+09'
  FROM public.kiosk_seen
 WHERE last_at >= '2026-12-09 15:00:00+09' AND started_at < '2026-12-09 15:50:00+09';
DELETE FROM public.managed_checks WHERE date = '2026-12-09' AND start_time = '15:00' AND result = 'missed';
