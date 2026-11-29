-- 준비물 "안 챙겨요" for one day (not needed that time)
ALTER TABLE supplies ADD COLUMN IF NOT EXISTS skip_date date;
