-- A project can be shared by link: anyone holding the token may view its journal and files (read only).
-- NULL = not shared. Turning sharing off clears the token, so the old link stops working at once.
alter table public.projects add column if not exists share_token text;
create unique index if not exists projects_share_token on public.projects(share_token) where share_token is not null;
