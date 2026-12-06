-- 관리 교시: every 교시 checked. What cannot be kept (학교, 학원, 일정) the site already leaves out, so each 교시 is
-- simply 착석 or 부재 rather than 자율.
UPDATE public.users u
   SET settings_json = jsonb_set(u.settings_json, '{managed,days}', '{"0": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], "1": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], "2": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], "3": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], "4": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], "5": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], "6": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]}'::jsonb)
 WHERE u.settings_json->'managed' IS NOT NULL
   AND EXISTS (SELECT 1 FROM public.integrations i WHERE i.user_id = u.id AND i.provider = 'greenlamp');
