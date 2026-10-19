-- Tasks that take the whole day (e.g. 체험학습, 대회 준비): shown on the day, never placed into free time.
alter table public.tasks add column if not exists all_day boolean not null default false;
