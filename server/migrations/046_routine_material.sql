-- 반복 숙제 tied to a book: each day's task carries the book, and the range is filled in when it is scanned.
alter table public.task_routines add column if not exists material_id uuid references public.materials(id) on delete set null;
