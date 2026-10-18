-- A log entry is a small page: a block body like the project page, written the way Notion pages are.
alter table public.project_logs add column if not exists content jsonb not null default '[]'::jsonb;
