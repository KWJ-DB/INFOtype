-- What the camera saw during a sitting (focus score, time away, phone, dozing...). No pictures.
ALTER TABLE material_sessions ADD COLUMN IF NOT EXISTS focus jsonb;
ALTER TABLE study_sessions ADD COLUMN IF NOT EXISTS focus jsonb;
