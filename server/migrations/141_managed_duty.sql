-- 의무 교시 (그린램프 개별 학습 시간표, 2026-12-06): shown 의무/자율 and checked; tasks still go into every 교시.
-- The member's own timetable link is kept so each sync reads it again.
UPDATE public.users u
   SET settings_json = jsonb_set(u.settings_json, '{managed}', (u.settings_json->'managed')
         || jsonb_build_object('duty', COALESCE(u.settings_json->'managed'->'duty', '{"0": [15, 16], "1": [16], "2": [16], "3": [13, 14, 15, 16], "4": [16], "5": [13, 14, 15, 16], "6": [16]}'::jsonb))
         || CASE WHEN u.display_name LIKE '%우진%' THEN jsonb_build_object('dutyUrl', 'https://link.millionz.kr/2cpQGDx') ELSE '{}'::jsonb END)
 WHERE u.settings_json->'managed' IS NOT NULL
   AND EXISTS (SELECT 1 FROM public.integrations i WHERE i.user_id = u.id AND i.provider = 'greenlamp');
