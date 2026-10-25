-- Moving the automatic blocks of one day (점심·저녁·귀가) by dragging or "미루기": the new start, in minutes of that day.
create table if not exists public.day_adjustments (
  user_id uuid not null references public.users(id) on delete cascade,
  date date not null,
  key text not null check (key in ('lunch', 'dinner', 'home')),
  start_minute integer not null check (start_minute between 0 and 2880),
  primary key (user_id, date, key)
);
