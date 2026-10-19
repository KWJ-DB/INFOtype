-- Dates where the class timetable is replaced by a label (기말고사, 동아리 …), for the whole day or specific periods.
create table if not exists public.timetable_overrides (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  date date not null,
  periods integer[],            -- null = every period of that day
  label text not null,
  created_at timestamptz not null default now()
);
create index if not exists timetable_overrides_user_date on public.timetable_overrides(user_id, date);

-- This term's finals: 10/26–10/28 are 기말고사 all day; 10/29 periods 5–7 are 동아리 (the school has not published them in NEIS/컴시간).
insert into public.timetable_overrides(user_id, date, periods, label)
select u.id, d.date, d.periods, d.label
from public.users u
cross join (values
  (date '2026-10-26', null::integer[], '기말고사'),
  (date '2026-10-27', null::integer[], '기말고사'),
  (date '2026-10-28', null::integer[], '기말고사'),
  (date '2026-10-29', array[5,6,7], '동아리')
) as d(date, periods, label)
where not exists (select 1 from public.timetable_overrides o where o.user_id = u.id and o.date = d.date and o.label = d.label);
