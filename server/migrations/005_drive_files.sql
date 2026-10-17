-- Files now live in the user's Google Drive. The row keeps the name, size and Drive link;
-- file bytes are no longer stored on our side. google_drive_file_id already exists.
alter table public.files add column if not exists drive_link text not null default '';
-- true = INFOtype uploaded it (deleting the entry trashes it in Drive); false = only linked.
alter table public.files add column if not exists drive_owned boolean not null default false;
alter table public.files alter column stored_name drop not null;
create index if not exists files_user_drive on public.files(user_id, google_drive_file_id);
