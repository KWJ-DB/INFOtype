-- 겨루기: what is bet (몬스터 by default) and a change of it waiting for the other's 동의
alter table public.duels add column if not exists bet text not null default '몬스터';
alter table public.duels add column if not exists bet_pending text;
alter table public.duels add column if not exists bet_by uuid;
