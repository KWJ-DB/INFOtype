-- when a task was ticked off, so the kiosk can leave out what was done before its time came
alter table public.tasks add column if not exists completed_at timestamptz;
create or replace function public.tasks_completed_at() returns trigger language plpgsql as $$
begin
  if new.completed and (tg_op = 'INSERT' or not old.completed) then new.completed_at := now();
  elsif not new.completed then new.completed_at := null;
  end if;
  return new;
end $$;
drop trigger if exists tasks_completed_at on public.tasks;
create trigger tasks_completed_at before insert or update of completed on public.tasks for each row execute function public.tasks_completed_at();
