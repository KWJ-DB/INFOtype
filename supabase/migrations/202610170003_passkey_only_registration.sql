-- Store only a keyed one-way digest of date of birth for first-time registration.
-- Never store the raw date of birth.
alter table public.users add column if not exists dob_hash text;
