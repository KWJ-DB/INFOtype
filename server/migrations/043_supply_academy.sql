-- 준비물을 학원에도: 그 학원 가는 날 전에 챙길 것으로 뜬다.
alter table public.supplies add column if not exists academy text not null default '';
alter table public.supplies add column if not exists weekdays integer[] not null default '{}';
