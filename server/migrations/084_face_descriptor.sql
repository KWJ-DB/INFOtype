-- My registered face, as numbers only (128-number descriptors from several looks). No pictures.
ALTER TABLE users ADD COLUMN IF NOT EXISTS face_descriptor jsonb;
