-- 경쟁: each side's timetable can follow a 그린램프 개별 학습 시간표 link (의무 교시), re-read every ten minutes
alter table public.duels add column if not exists a_url text not null default '';
alter table public.duels add column if not exists b_url text not null default '';
alter table public.duel_plans add column if not exists source text not null default 'manual';
