-- Preserve existing records while attributing each completed material sitting once.
ALTER TABLE public.study_sessions
  ADD COLUMN IF NOT EXISTS material_session_id uuid REFERENCES public.material_sessions(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS study_sessions_material_session_unique
  ON public.study_sessions(material_session_id) WHERE material_session_id IS NOT NULL;

-- Associate previously counted non-book sessions with their material sitting.
UPDATE public.study_sessions ss
   SET material_session_id = ms.id
  FROM public.material_sessions ms
 WHERE ss.material_session_id IS NULL
   AND ms.ended_at IS NOT NULL
   AND ms.minutes >= 1
   AND ss.user_id = ms.user_id
   AND ss.started_at = ms.started_at
   AND ss.ended_at = ms.ended_at
   AND ss.minutes = ms.minutes
   AND ss.mode = 'stopwatch';

-- Add older book sittings (and any other missing completed material sittings).
INSERT INTO public.study_sessions
  (id, user_id, subject, started_at, ended_at, minutes, date, mode, material_session_id)
SELECT gen_random_uuid(), ms.user_id, COALESCE(m.subject, ''),
       ms.started_at, ms.ended_at, ms.minutes,
       (ms.started_at AT TIME ZONE 'Asia/Seoul')::date, 'stopwatch', ms.id
  FROM public.material_sessions ms
  JOIN public.materials m ON m.id = ms.material_id AND m.user_id = ms.user_id
 WHERE ms.ended_at IS NOT NULL
   AND ms.minutes BETWEEN 1 AND 720
   AND NOT EXISTS (
     SELECT 1 FROM public.study_sessions ss
      WHERE ss.material_session_id = ms.id
         OR (ss.user_id = ms.user_id AND ss.started_at = ms.started_at
             AND ss.ended_at = ms.ended_at AND ss.minutes = ms.minutes
             AND ss.mode = 'stopwatch')
   );
