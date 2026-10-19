-- A recurring event can start and stop on given dates (e.g. the academy changes its timetable from a certain day).
alter table public.recurring_events add column if not exists valid_from date;
alter table public.recurring_events add column if not exists valid_until date;
