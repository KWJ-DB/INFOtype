-- Material study sessions inherit their material's subject, or the scanned title when no subject is set.
UPDATE public.study_sessions ss
   SET subject = COALESCE(NULLIF(m.subject, ''), m.title)
  FROM public.material_sessions ms
  JOIN public.materials m ON m.id = ms.material_id AND m.user_id = ms.user_id
 WHERE ss.material_session_id = ms.id
   AND (ss.subject IS NULL OR btrim(ss.subject) = '' OR ss.subject = '기타');

-- Also repair historical material sittings that were linked by exact timestamp before the attribution column existed.
UPDATE public.study_sessions ss
   SET subject = COALESCE(NULLIF(m.subject, ''), m.title)
  FROM public.material_sessions ms
  JOIN public.materials m ON m.id = ms.material_id AND m.user_id = ms.user_id
 WHERE ss.user_id = ms.user_id
   AND ss.started_at = ms.started_at
   AND ss.ended_at = ms.ended_at
   AND ss.mode = 'stopwatch'
   AND (ss.subject IS NULL OR btrim(ss.subject) = '' OR ss.subject = '기타');
