-- 자료함 ties: a book's share for the day as a task, and a book tied to a test (its range and date).
alter table public.tasks add column if not exists material_id uuid references public.materials(id) on delete set null;
create index if not exists tasks_material on public.tasks(material_id, due_date) where material_id is not null;
alter table public.materials add column if not exists exam_id uuid references public.assessments(id) on delete set null;
alter table public.materials add column if not exists range_end integer;
-- Each (item, day) gets its task once: deleting that task does not bring it back the same day.
create table if not exists public.material_task_runs (
  material_id uuid not null references public.materials(id) on delete cascade,
  date date not null,
  primary key (material_id, date)
);
