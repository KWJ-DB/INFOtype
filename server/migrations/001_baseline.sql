-- INFOtype runtime schema for Supabase PostgreSQL.
-- Safe to re-run. Keeps UUID IDs used by the current project tables.
-- The Node API uses a server-only service-role key; never expose it to the browser.



create table if not exists public.users (
  id uuid primary key,
  phone_hash text not null unique,
  phone_enc text not null,
  settings_json jsonb not null default '{}'::jsonb,
  calendar_token text not null unique,
  created_at timestamptz not null default now()
);
alter table public.users add column if not exists phone_hash text;
alter table public.users add column if not exists phone_enc text;
alter table public.users add column if not exists settings_json jsonb not null default '{}'::jsonb;
alter table public.users add column if not exists calendar_token text;
alter table public.users add column if not exists created_at timestamptz not null default now();

create table if not exists public.otp_challenges (
  phone_hash text primary key,
  code_hash text not null,
  purpose text not null,
  expires_at bigint not null,
  attempts integer not null default 0,
  resend_after bigint not null,
  created_at bigint not null
);

create table if not exists public.passkeys (
  id text primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  credential_id text not null unique,
  public_key text not null,
  counter bigint not null default 0,
  transports_json jsonb not null default '[]'::jsonb,
  device_type text,
  backed_up boolean not null default false,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

-- Create core data tables for fresh projects; existing UUID tables are preserved by IF NOT EXISTS.
create table if not exists public.projects (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  description text not null default '',
  start_date date not null default current_date,
  due_date date,
  progress integer not null default 0,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.assessments (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  subject text not null,
  school_year integer not null default 3,
  semester integer not null default 1,
  deadline date,
  weight numeric not null default 0,
  progress integer not null default 0,
  status text not null default 'in_progress',
  score numeric,
  report_required boolean not null default false,
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.tasks (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  description text not null default '',
  due_date date not null,
  start_time text,
  duration_minutes integer not null default 30,
  category text not null default '개인',
  completed boolean not null default false,
  priority text not null default 'normal',
  project_id uuid references public.projects(id) on delete set null,
  assessment_id uuid references public.assessments(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.grades (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  subject text not null,
  school_year integer not null,
  semester integer not null default 1,
  written_score numeric not null default 0,
  performance_score numeric not null default 0,
  written_weight numeric not null default 50,
  performance_weight numeric not null default 50,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(user_id, subject, school_year, semester)
);
create table if not exists public.project_logs (
  id uuid primary key,
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  log_date date not null default current_date,
  note text not null default '',
  progress integer,
  created_at timestamptz not null default now()
);
create table if not exists public.timetable (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  weekday integer not null default 1,
  period integer not null default 1,
  subject text not null default '',
  start_time text,
  end_time text,
  room text not null default '',
  unique(user_id, weekday, period)
);

-- Ensure the current application's columns exist without dropping user data.
alter table public.tasks add column if not exists description text not null default '';
alter table public.tasks add column if not exists start_time text;
alter table public.tasks add column if not exists duration_minutes integer not null default 30;
alter table public.tasks add column if not exists category text not null default '개인';
alter table public.tasks add column if not exists completed boolean not null default false;
alter table public.tasks add column if not exists priority text not null default 'normal';
alter table public.tasks add column if not exists project_id uuid;
alter table public.tasks add column if not exists assessment_id uuid;
alter table public.tasks add column if not exists created_at timestamptz not null default now();
alter table public.tasks add column if not exists updated_at timestamptz not null default now();

alter table public.projects add column if not exists description text not null default '';
alter table public.projects add column if not exists start_date date not null default current_date;
alter table public.projects add column if not exists due_date date;
alter table public.projects add column if not exists progress integer not null default 0;
alter table public.projects add column if not exists status text not null default 'active';
alter table public.projects add column if not exists created_at timestamptz not null default now();
alter table public.projects add column if not exists updated_at timestamptz not null default now();

alter table public.assessments add column if not exists title text not null default '';
alter table public.assessments add column if not exists subject text not null default '';
alter table public.assessments add column if not exists school_year integer not null default 3;
alter table public.assessments add column if not exists semester integer not null default 1;
alter table public.assessments add column if not exists deadline date;
alter table public.assessments add column if not exists weight numeric not null default 0;
alter table public.assessments add column if not exists progress integer not null default 0;
alter table public.assessments add column if not exists status text not null default 'in_progress';
alter table public.assessments add column if not exists score numeric;
alter table public.assessments add column if not exists report_required boolean not null default false;
alter table public.assessments add column if not exists submitted_at timestamptz;
alter table public.assessments add column if not exists created_at timestamptz not null default now();
alter table public.assessments add column if not exists updated_at timestamptz not null default now();

alter table public.grades add column if not exists subject text not null default '';
alter table public.grades add column if not exists school_year integer not null default 3;
alter table public.grades add column if not exists semester integer not null default 1;
alter table public.grades add column if not exists written_score numeric not null default 0;
alter table public.grades add column if not exists performance_score numeric not null default 0;
alter table public.grades add column if not exists written_weight numeric not null default 50;
alter table public.grades add column if not exists performance_weight numeric not null default 50;
alter table public.grades add column if not exists created_at timestamptz not null default now();
alter table public.grades add column if not exists updated_at timestamptz not null default now();

alter table public.project_logs add column if not exists log_date date not null default current_date;
alter table public.project_logs add column if not exists note text not null default '';
alter table public.project_logs add column if not exists progress integer;
alter table public.project_logs add column if not exists created_at timestamptz not null default now();

alter table public.timetable add column if not exists weekday integer not null default 1;
alter table public.timetable add column if not exists period integer not null default 1;
alter table public.timetable add column if not exists subject text not null default '';
alter table public.timetable add column if not exists start_time text;
alter table public.timetable add column if not exists end_time text;
alter table public.timetable add column if not exists room text not null default '';

create table if not exists public.files (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  assessment_id uuid references public.assessments(id) on delete set null,
  original_name text not null,
  stored_name text not null,
  storage_path text,
  mime_type text not null default 'application/octet-stream',
  size bigint not null default 0,
  created_at timestamptz not null default now()
);
alter table public.files add column if not exists project_id uuid;
alter table public.files add column if not exists assessment_id uuid;
alter table public.files add column if not exists storage_path text;
alter table public.files add column if not exists stored_name text;
alter table public.files add column if not exists mime_type text not null default 'application/octet-stream';
alter table public.files add column if not exists size bigint not null default 0;
alter table public.files add column if not exists created_at timestamptz not null default now();

create table if not exists public.integrations (
  user_id uuid not null references public.users(id) on delete cascade,
  provider text not null,
  tokens_enc text not null,
  updated_at timestamptz not null default now(),
  primary key(user_id, provider)
);

-- Repair legacy TEXT relationship columns if an earlier partial migration created them.
-- Non-UUID text values are detached (set NULL) rather than deleting their file/task rows.
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='project_id' and data_type in ('text','character varying')) then
    alter table public.tasks drop constraint if exists tasks_project_id_fkey;
    alter table public.tasks alter column project_id type uuid using case when project_id::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then project_id::text::uuid else null end;
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='assessment_id' and data_type in ('text','character varying')) then
    alter table public.tasks drop constraint if exists tasks_assessment_id_fkey;
    alter table public.tasks alter column assessment_id type uuid using case when assessment_id::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then assessment_id::text::uuid else null end;
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='files' and column_name='project_id' and data_type in ('text','character varying')) then
    alter table public.files drop constraint if exists files_project_id_fkey;
    alter table public.files alter column project_id type uuid using case when project_id::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then project_id::text::uuid else null end;
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='files' and column_name='assessment_id' and data_type in ('text','character varying')) then
    alter table public.files drop constraint if exists files_assessment_id_fkey;
    alter table public.files alter column assessment_id type uuid using case when assessment_id::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then assessment_id::text::uuid else null end;
  end if;
end $$;

-- Add missing foreign keys only when not already present.
do $$ begin
  if not exists (select 1 from pg_constraint where conname='tasks_project_id_fkey' and conrelid='public.tasks'::regclass) then
    alter table public.tasks add constraint tasks_project_id_fkey foreign key(project_id) references public.projects(id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conname='tasks_assessment_id_fkey' and conrelid='public.tasks'::regclass) then
    alter table public.tasks add constraint tasks_assessment_id_fkey foreign key(assessment_id) references public.assessments(id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conname='files_project_id_fkey' and conrelid='public.files'::regclass) then
    alter table public.files add constraint files_project_id_fkey foreign key(project_id) references public.projects(id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conname='files_assessment_id_fkey' and conrelid='public.files'::regclass) then
    alter table public.files add constraint files_assessment_id_fkey foreign key(assessment_id) references public.assessments(id) on delete set null;
  end if;
end $$;

create unique index if not exists users_phone_hash_key on public.users(phone_hash);
create unique index if not exists users_calendar_token_key on public.users(calendar_token);
create unique index if not exists grades_user_subject_term_key on public.grades(user_id, subject, school_year, semester);
create unique index if not exists timetable_user_weekday_period_key on public.timetable(user_id, weekday, period);
create unique index if not exists integrations_user_provider_key on public.integrations(user_id, provider);

create index if not exists tasks_user_due on public.tasks(user_id, due_date, start_time);
create index if not exists projects_user_due on public.projects(user_id, due_date);
create index if not exists assessments_user_deadline on public.assessments(user_id, deadline);
create index if not exists project_logs_user_date on public.project_logs(user_id, log_date desc);
create index if not exists files_user_created on public.files(user_id, created_at desc);
create index if not exists timetable_user_weekday on public.timetable(user_id, weekday, period);
create index if not exists passkeys_user_created on public.passkeys(user_id, created_at);
create index if not exists integrations_user_provider on public.integrations(user_id, provider);

-- Private Storage bucket (Supabase only). The server uses service-role access only.
do $$ begin
  if exists (select 1 from information_schema.tables where table_schema='storage' and table_name='buckets') then
    insert into storage.buckets (id, name, public, file_size_limit)
    values ('infotype-files', 'infotype-files', false, 104857600)
    on conflict (id) do update set public=false, file_size_limit=104857600;
  end if;
end $$;

-- No anon/authenticated policies are created. The server uses the service-role key only.
do $$ declare t text; begin
  foreach t in array array['users','otp_challenges','passkeys','tasks','projects','project_logs','assessments','grades','files','integrations','timetable'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- From 202610170003 / 202610170004 and the v1 runtime schema bootstrap.
alter table public.users add column if not exists dob_hash text;
alter table public.files add column if not exists google_drive_file_id text;

create table if not exists public.recurring_events (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  category text not null default '학원',
  weekday integer not null check (weekday between 0 and 6),
  start_time text not null,
  end_time text not null,
  location text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.weekly_schedule_entries (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  date date not null,
  title text not null,
  category text not null default '개인',
  start_time text not null default '',
  end_time text not null default '',
  location text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- v1 sometimes created these two tables with TEXT ids at runtime. Convert them to UUID.
do $$
declare t text; c text;
begin
  foreach t in array array['recurring_events','weekly_schedule_entries'] loop
    foreach c in array array['id','user_id'] loop
      if exists (select 1 from information_schema.columns where table_schema='public' and table_name=t and column_name=c and data_type in ('text','character varying')) then
        execute format('delete from public.%I where %I !~* %L', t, c, '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
        execute format('alter table public.%I alter column %I type uuid using %I::uuid', t, c, c);
      end if;
    end loop;
  end loop;
  if not exists (select 1 from pg_constraint where conname='recurring_events_user_id_fkey') then
    delete from public.recurring_events r where not exists (select 1 from public.users u where u.id=r.user_id);
    alter table public.recurring_events add constraint recurring_events_user_id_fkey foreign key(user_id) references public.users(id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname='weekly_schedule_entries_user_id_fkey') then
    delete from public.weekly_schedule_entries r where not exists (select 1 from public.users u where u.id=r.user_id);
    alter table public.weekly_schedule_entries add constraint weekly_schedule_entries_user_id_fkey foreign key(user_id) references public.users(id) on delete cascade;
  end if;
end $$;
create index if not exists recurring_events_user_weekday_idx on public.recurring_events(user_id, weekday, start_time);
create index if not exists weekly_schedule_user_date_idx on public.weekly_schedule_entries(user_id, date, start_time);
alter table public.recurring_events enable row level security;
alter table public.weekly_schedule_entries enable row level security;
