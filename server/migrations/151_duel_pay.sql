-- 겨루기: the side owing says it bought N; the other confirms
alter table public.duels add column if not exists pay_pending int;
alter table public.duels add column if not exists pay_by uuid;
