-- 2026-12-09 15교시 (23:00–): 단어 학습 at the kiosk, the face not always seen (told by the student). Filled.
INSERT INTO public.kiosk_seen(user_id, started_at, last_at)
SELECT DISTINCT user_id, timestamptz '2026-12-09 22:59:00+09', timestamptz '2026-12-09 23:35:00+09'
  FROM public.kiosk_seen
 WHERE last_at >= '2026-12-09 22:00:00+09' AND started_at < '2026-12-09 23:35:00+09';
DELETE FROM public.kiosk_seat WHERE kind = 'away' AND at >= '2026-12-09 23:00:00+09' AND at < '2026-12-09 23:35:00+09';
