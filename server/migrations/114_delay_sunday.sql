-- 딜레이 해결: Sunday afternoon held like a class (13:00–18:00) for catching up, for the student planning with 관리형.
INSERT INTO public.recurring_events(id, user_id, title, category, weekday, start_time, end_time, location, color, created_at, updated_at)
SELECT gen_random_uuid(), u.id, '딜레이 해결', '개인', 0, '13:00', '18:00', '', '', now(), now()
  FROM public.users u
 WHERE COALESCE(u.settings_json->'managed'->>'on', 'true') <> 'false'
   AND EXISTS (SELECT 1 FROM public.tasks t WHERE t.user_id = u.id)
   AND NOT EXISTS (SELECT 1 FROM public.recurring_events r WHERE r.user_id = u.id AND r.title = '딜레이 해결');
