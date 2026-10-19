-- Study café (그린램프) time for 10/10–10/18, corrected from the café's entry/exit text messages.
-- Before this, days missed by the first sync had the total spread evenly across them.
-- Each day's figure is the last "퇴실 … 공부시간 총" of that study day; 10/17 is the remainder of the
-- weekly report (10/12–10/18: 30시간 28분). 10/05–10/11 matches its report (4시간 49분).
with fix(date, minutes, started) as (
  values
    (date '2026-10-10', 116, timestamptz '2026-10-10 08:37+09'),
    (date '2026-10-11', 173, timestamptz '2026-10-11 09:00+09'),
    (date '2026-10-12', 338, timestamptz '2026-10-12 15:03+09'),
    (date '2026-10-13', 215, timestamptz '2026-10-13 19:58+09'),
    (date '2026-10-14', 242, timestamptz '2026-10-14 14:58+09'),
    (date '2026-10-15', 353, timestamptz '2026-10-15 14:55+09'),
    (date '2026-10-16', 117, timestamptz '2026-10-16 14:56+09'),
    (date '2026-10-17', 326, timestamptz '2026-10-17 10:23+09'),
    (date '2026-10-18', 237, timestamptz '2026-10-18 09:00+09')
),
owners as (
  select user_id from public.integrations where provider = 'greenlamp'
),
cleared as (
  delete from public.study_sessions s
  using owners o
  where s.user_id = o.user_id and s.subject = '그린램프' and s.mode = 'manual'
    and s.date between date '2026-10-01' and date '2026-10-18'
  returning s.id
)
insert into public.study_sessions(id, user_id, subject, started_at, ended_at, minutes, date, mode)
select gen_random_uuid(), o.user_id, '그린램프', f.started, f.started + make_interval(mins => f.minutes), f.minutes, f.date, 'manual'
from owners o cross join fix f
where (select count(*) from cleared) >= 0;
