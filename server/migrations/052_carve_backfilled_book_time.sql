-- Book sittings were historically omitted from study_sessions and therefore were never
-- carved out of the Greenlamp daily bucket. Subtract only those newly backfilled book
-- sittings; print sittings were already attributed and carved by the previous implementation.
WITH book_minutes AS (
  SELECT ss.user_id, ss.date, SUM(ss.minutes)::int AS minutes
    FROM public.study_sessions ss
    JOIN public.material_sessions ms ON ms.id = ss.material_session_id
    JOIN public.materials m ON m.id = ms.material_id
   WHERE m.kind = 'book'
     AND ss.mode = 'stopwatch'
   GROUP BY ss.user_id, ss.date
)
UPDATE public.study_sessions gl
   SET minutes = GREATEST(0, gl.minutes - b.minutes),
       ended_at = gl.started_at + make_interval(mins => GREATEST(0, gl.minutes - b.minutes))
  FROM book_minutes b
 WHERE gl.user_id = b.user_id
   AND gl.date = b.date
   AND gl.subject = '그린램프'
   AND gl.mode = 'manual';

DELETE FROM public.study_sessions
 WHERE subject = '그린램프' AND mode = 'manual' AND minutes < 1;
