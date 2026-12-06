-- 2026-12-06 13·14교시: short gaps (4 minutes or less) the kiosk lost the face while the student sat there (told by the
-- student), between 21:00 and 22:10. Only those are filled.
INSERT INTO public.kiosk_seen(user_id, started_at, last_at)
SELECT a.user_id, a.last_at, b.started_at
  FROM public.kiosk_seen a
  JOIN LATERAL (
    SELECT c.started_at FROM public.kiosk_seen c
     WHERE c.user_id = a.user_id AND c.started_at > a.last_at
     ORDER BY c.started_at LIMIT 1
  ) b ON true
 WHERE a.last_at BETWEEN '2026-12-06 21:00:00+09' AND '2026-12-06 22:10:00+09'
   AND b.started_at - a.last_at <= interval '4 minutes'
   AND b.started_at > a.last_at;
