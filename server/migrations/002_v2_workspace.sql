-- INFOtype v2: profile consent, project categories, gradebooks with rubrics,
-- idea memos with drawings, backward-planned task plans, timetable colours.

-- Profile ---------------------------------------------------------------------
alter table public.users add column if not exists display_name text not null default '';
alter table public.users add column if not exists notice_consent boolean not null default false;
alter table public.users add column if not exists consent_at timestamptz;
alter table public.passkeys add column if not exists name text not null default '';

-- Projects --------------------------------------------------------------------
alter table public.projects add column if not exists category text not null default '학교';
alter table public.projects add column if not exists color text not null default '';
alter table public.projects add column if not exists pinned boolean not null default false;

alter table public.project_logs add column if not exists kind text not null default 'note';
alter table public.project_logs add column if not exists language text not null default '';
alter table public.project_logs add column if not exists title text not null default '';
alter table public.project_logs add column if not exists updated_at timestamptz not null default now();

-- Assessments (수행평가 / 지필평가 / 기타 평가 일정) -------------------------------
alter table public.assessments add column if not exists kind text not null default 'performance';
alter table public.assessments add column if not exists description text not null default '';
alter table public.assessments add column if not exists class_label text not null default '';
alter table public.assessments add column if not exists start_date date;

-- Files -----------------------------------------------------------------------
alter table public.files add column if not exists kind text not null default 'general';
alter table public.files add column if not exists folder text not null default '';

-- Timetable: who/where the lesson is for, and an optional custom colour -------
alter table public.timetable add column if not exists grade_level integer;
alter table public.timetable add column if not exists class_name text not null default '';
alter table public.timetable add column if not exists color text not null default '';
alter table public.recurring_events add column if not exists color text not null default '';

-- Backward plans (마감일 역산 계획) ---------------------------------------------
create table if not exists public.plans (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  template text not null default 'custom',
  target_date date not null,
  assessment_id uuid references public.assessments(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists plans_user_target on public.plans(user_id, target_date);

alter table public.tasks add column if not exists plan_id uuid references public.plans(id) on delete cascade;
alter table public.tasks add column if not exists kind text not null default 'task';
-- When auto-placement moves a task to an earlier day, its original due date is kept here.
alter table public.tasks add column if not exists deadline date;

-- Gradebooks ------------------------------------------------------------------
create table if not exists public.gradebooks (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  subject text not null default '',
  school_year integer not null default 1,
  semester integer not null default 1,
  class_label text not null default '',
  scale text not null default 'A-E',
  cutoffs jsonb not null default '{"A":90,"B":80,"C":70,"D":60}'::jsonb,
  round_digits integer not null default 1,
  legacy_grade_id uuid unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists gradebooks_user_term on public.gradebooks(user_id, school_year desc, semester desc);

create table if not exists public.grade_items (
  id uuid primary key,
  gradebook_id uuid not null references public.gradebooks(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  name text not null,
  kind text not null default 'performance',
  weight numeric not null default 0,
  max_score numeric not null default 100,
  rubric jsonb not null default '[]'::jsonb,
  sort integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists grade_items_book on public.grade_items(gradebook_id, sort);

create table if not exists public.grade_students (
  id uuid primary key,
  gradebook_id uuid not null references public.gradebooks(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  number integer,
  name text not null,
  note text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists grade_students_book on public.grade_students(gradebook_id, number, name);

create table if not exists public.grade_scores (
  student_id uuid not null references public.grade_students(id) on delete cascade,
  item_id uuid not null references public.grade_items(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  score numeric,
  rubric_levels jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (student_id, item_id)
);

-- Carry v1 personal grades (written/performance split) into gradebooks once.
insert into public.gradebooks(id, user_id, title, subject, school_year, semester, legacy_grade_id, created_at, updated_at)
select gen_random_uuid(), g.user_id, g.subject, g.subject, g.school_year, g.semester, g.id, g.created_at, g.updated_at
from public.grades g
where not exists (select 1 from public.gradebooks b where b.legacy_grade_id = g.id);

insert into public.grade_items(id, gradebook_id, user_id, name, kind, weight, max_score, sort)
select gen_random_uuid(), b.id, b.user_id, x.name, x.kind, x.weight, 100, x.sort
from public.gradebooks b
join public.grades g on g.id = b.legacy_grade_id
cross join lateral (values ('지필평가', 'written', g.written_weight, 0), ('수행평가', 'performance', g.performance_weight, 1)) as x(name, kind, weight, sort)
where not exists (select 1 from public.grade_items i where i.gradebook_id = b.id);

insert into public.grade_students(id, gradebook_id, user_id, number, name)
select gen_random_uuid(), b.id, b.user_id, 1, '나'
from public.gradebooks b
where b.legacy_grade_id is not null and not exists (select 1 from public.grade_students s where s.gradebook_id = b.id);

insert into public.grade_scores(student_id, item_id, user_id, score)
select s.id, i.id, b.user_id, case i.kind when 'written' then g.written_score else g.performance_score end
from public.gradebooks b
join public.grades g on g.id = b.legacy_grade_id
join public.grade_students s on s.gradebook_id = b.id
join public.grade_items i on i.gradebook_id = b.id
on conflict do nothing;

-- Idea memos ------------------------------------------------------------------
create table if not exists public.memos (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null default '',
  body text not null default '',
  color text not null default 'plain',
  pinned boolean not null default false,
  drawing jsonb,
  project_id uuid references public.projects(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists memos_user_updated on public.memos(user_id, pinned desc, updated_at desc);

do $$ declare t text; begin
  foreach t in array array['plans','gradebooks','grade_items','grade_students','grade_scores','memos'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;
