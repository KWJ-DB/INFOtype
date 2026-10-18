-- A gradebook item can stand for one assessment: a score entered on either side shows on the other.
alter table public.grade_items add column if not exists assessment_id uuid references public.assessments(id) on delete set null;
create index if not exists grade_items_assessment on public.grade_items(assessment_id) where assessment_id is not null;
