-- The scan/submit sound the user picked, kept with the account so every device plays it.
alter table users add column if not exists scan_sound text;
