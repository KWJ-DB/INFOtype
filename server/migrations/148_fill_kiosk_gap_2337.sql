-- 2026-12-08 23:37–23:40 (15교시): the student sat at the desk (told by the student). Filled.
INSERT INTO public.kiosk_seen(user_id, started_at, last_at)
SELECT DISTINCT user_id, timestamptz '2026-12-08 23:36:00+09', timestamptz '2026-12-08 23:41:00+09'
  FROM public.kiosk_seen
 WHERE last_at >= '2026-12-08 23:00:00+09' AND started_at < '2026-12-08 23:50:00+09';
-- 15교시 judged again with it (a 부재 kept before this ran is taken back)
DELETE FROM public.managed_checks WHERE date = '2026-12-08' AND start_time = '23:00' AND result = 'missed';
