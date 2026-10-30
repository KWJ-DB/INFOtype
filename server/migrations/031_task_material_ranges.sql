-- Explicit page/round ranges for existing tasks linked to books.
alter table public.tasks add column if not exists material_page_from integer;
alter table public.tasks add column if not exists material_page_to integer;
