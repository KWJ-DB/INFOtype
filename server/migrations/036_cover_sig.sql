-- A small picture fingerprint of a book's cover (colours + layout), to find the book by holding its cover to the camera.
alter table public.materials add column if not exists cover_sig text not null default '';
