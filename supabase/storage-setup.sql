-- INFOtype private file bucket. Safe to re-run.
insert into storage.buckets (id, name, public, file_size_limit)
values ('infotype-files', 'infotype-files', false, 104857600)
on conflict (id) do update set public = false, file_size_limit = 104857600;

-- Do not create anon/authenticated policies. The Node API uses SUPABASE_SERVICE_ROLE_KEY
-- and checks the signed-in user's ownership before reading/writing object metadata.
