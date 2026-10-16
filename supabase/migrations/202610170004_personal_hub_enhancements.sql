-- Personal workspace enhancements: dated project file notes.
ALTER TABLE public.files ADD COLUMN IF NOT EXISTS project_log_date date;
ALTER TABLE public.files ADD COLUMN IF NOT EXISTS upload_note text NOT NULL DEFAULT '';
ALTER TABLE public.files ADD COLUMN IF NOT EXISTS google_drive_file_id text;
CREATE INDEX IF NOT EXISTS files_user_project_date_idx ON public.files(user_id, project_id, project_log_date);
