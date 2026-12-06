-- 그린램프 개별 학습 시간표 (2026-12-06): 0교시 08:30–08:59, then 1–15교시 every hour on the hour to :50, no meal
-- breaks in it. The times are the 독서실's own, so every member linked to 그린램프 gets them; the checked 교시 go to
-- those who never changed the old ones.
UPDATE public.users u
   SET settings_json = jsonb_set(COALESCE(u.settings_json, '{}'::jsonb), '{managed}',
         COALESCE(u.settings_json->'managed', '{"on": true}'::jsonb)
         || jsonb_build_object('times', '[["08:30", "08:59"], ["09:00", "09:50"], ["10:00", "10:50"], ["11:00", "11:50"], ["12:00", "12:50"], ["13:00", "13:50"], ["14:00", "14:50"], ["15:00", "15:50"], ["16:00", "16:50"], ["17:00", "17:50"], ["18:00", "18:50"], ["19:00", "19:50"], ["20:00", "20:50"], ["21:00", "21:50"], ["22:00", "22:50"], ["23:00", "23:50"]]'::jsonb)
         || CASE WHEN u.settings_json->'managed'->'days' IS NULL OR u.settings_json->'managed'->'times' IS NULL
                   OR jsonb_array_length(u.settings_json->'managed'->'times') = 13
                 THEN jsonb_build_object('days', '{"0": [15, 16], "1": [16], "2": [16], "3": [13, 14, 15, 16], "4": [16], "5": [13, 14, 15, 16], "6": [16]}'::jsonb)
                 ELSE '{}'::jsonb END)
 WHERE EXISTS (SELECT 1 FROM public.integrations i WHERE i.user_id = u.id AND i.provider = 'greenlamp');
