-- Ways to find a printout without its own label: codes already printed on it (a publisher's QR or barcode)
-- and the text read from a photo of its first page.
alter table public.materials add column if not exists alt_codes text[] not null default '{}';
alter table public.materials add column if not exists page_text text not null default '';
-- A photo of the cover taken in the app (small JPEG), served from /api/materials/<id>/cover.
alter table public.materials add column if not exists cover_image bytea;
-- Some books are done by 회차 (모의고사 1회, 2회 …) rather than by page.
alter table public.materials add column if not exists progress_unit text not null default 'page' check (progress_unit in ('page', 'round'));
