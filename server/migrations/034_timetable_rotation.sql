-- Add optional alternating-week lessons while preserving all existing weekly timetable rows.
alter table public.timetable add column if not exists week_pattern text not null default 'every';
alter table public.timetable drop constraint if exists timetable_user_id_weekday_period_key;
drop index if exists public.timetable_user_weekday_period_key;
create unique index if not exists timetable_user_weekday_period_pattern_key
  on public.timetable(user_id, weekday, period, week_pattern);
