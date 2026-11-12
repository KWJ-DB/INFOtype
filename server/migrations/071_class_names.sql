-- Section names for my class (영어A, 기가B …) by date and period, entered from the school's own timetable.
-- The school feed only says "영어"; these names are shown instead, and repeat on the same weekday and period
-- in later weeks while the subject there stays the same.
CREATE TABLE IF NOT EXISTS public.class_names (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  date date NOT NULL,
  period smallint NOT NULL,
  subject text NOT NULL,
  teacher text NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, date, period)
);

-- This week's timetable for 경신중학교 3학년 3반, as shown by the school on 2026-11-12.
INSERT INTO public.class_names(user_id, date, period, subject, teacher)
SELECT u.id, v.date::date, v.period, v.subject, v.teacher
  FROM public.users u
  CROSS JOIN (VALUES
    ('2026-11-09',1,'과학A','이준'),('2026-11-09',2,'수학','김희'),('2026-11-09',3,'체육A','김도'),('2026-11-09',4,'영어C','이동'),('2026-11-09',5,'중국어','이은'),('2026-11-09',6,'음악','김정'),
    ('2026-11-10',1,'체육B','조양'),('2026-11-10',2,'미술','김예'),('2026-11-10',3,'기가A','김동'),('2026-11-10',4,'과학A','이준'),('2026-11-10',5,'스포츠','김강'),('2026-11-10',6,'영어A','김갑'),('2026-11-10',7,'수학','김희'),
    ('2026-11-11',1,'기가B','유형'),('2026-11-11',2,'역사','홍채'),('2026-11-11',3,'중국어','이은'),('2026-11-11',4,'체육A','김도'),('2026-11-11',5,'국어A','박도'),('2026-11-11',6,'수학','김희'),
    ('2026-11-12',1,'역사','홍채'),('2026-11-12',2,'영어B','이태'),('2026-11-12',3,'수학','김희'),('2026-11-12',4,'국어B','이자'),('2026-11-12',5,'과학B','정순'),('2026-11-12',6,'음악실','김정'),
    ('2026-11-13',1,'미술','김예'),('2026-11-13',2,'국어A','박도'),('2026-11-13',3,'영어C','이동'),('2026-11-13',4,'국어B','이자'),('2026-11-13',5,'과학B','정순'),('2026-11-13',6,'기가A','김동')
  ) AS v(date, period, subject, teacher)
 WHERE u.settings_json->>'schoolName' = '경신중학교'
   AND regexp_replace(COALESCE(u.settings_json->>'schoolGrade', u.settings_json->>'defaultSchoolYear', ''), '\D', '', 'g') = '3'
   AND regexp_replace(COALESCE(u.settings_json->>'schoolClass', ''), '\D', '', 'g') = '3'
ON CONFLICT (user_id, date, period) DO UPDATE SET subject = excluded.subject, teacher = excluded.teacher;
