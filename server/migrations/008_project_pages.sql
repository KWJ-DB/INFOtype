-- Projects are pages: an emoji icon and a free-form body made of blocks (text, headings, to-dos, code ...).
alter table public.projects add column if not exists icon text not null default '';
alter table public.projects add column if not exists content jsonb not null default '[]'::jsonb;
