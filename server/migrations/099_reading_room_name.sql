-- 스카 is called 독서실 now: the saved place names follow.
UPDATE public.materials SET location = replace(location, '스카', '독서실') WHERE location LIKE '%스카%';
UPDATE public.material_folders SET location = replace(location, '스카', '독서실') WHERE location LIKE '%스카%';
