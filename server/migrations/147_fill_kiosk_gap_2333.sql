-- 2026-12-06 23:33–23:45 (15교시): 단어 시험 at the kiosk with the head down; the student sat there (told by the student). Filled.
INSERT INTO public.kiosk_seen(user_id, started_at, last_at)
SELECT DISTINCT user_id, timestamptz '2026-12-06 23:32:00+09', timestamptz '2026-12-06 23:46:00+09'
  FROM public.kiosk_seen
 WHERE last_at >= '2026-12-06 23:00:00+09' AND started_at < '2026-12-06 23:50:00+09';
