-- School bell schedule is now 45-minute classes; drop the old built-in default that was
-- saved into settings so the new default applies. Customised schedules are left alone.
update public.users
set settings_json = settings_json - 'periods'
where settings_json->'periods' = '[{"period":1,"start":"08:40","end":"09:30"},{"period":2,"start":"09:40","end":"10:30"},{"period":3,"start":"10:40","end":"11:30"},{"period":4,"start":"11:40","end":"12:30"},{"period":5,"start":"13:30","end":"14:20"},{"period":6,"start":"14:30","end":"15:20"},{"period":7,"start":"15:30","end":"16:20"}]'::jsonb;

-- A performance assessment can be spread over several class sessions (차시).
create table if not exists public.assessment_sessions (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  assessment_id uuid not null references public.assessments(id) on delete cascade,
  session_no integer not null default 1,
  date date not null,
  period integer,
  memo text not null default '',
  done boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists assessment_sessions_user_date on public.assessment_sessions(user_id, date);
create index if not exists assessment_sessions_assessment on public.assessment_sessions(assessment_id, session_no);
