-- 준비물(학습지)을 자료함 자료 또는 L자파일에 연결: QR을 찍어 챙기면 위치가 '가방'으로 바뀐다.
alter table public.supplies add column if not exists material_id uuid references public.materials(id) on delete set null;
alter table public.supplies add column if not exists folder_id uuid references public.material_folders(id) on delete set null;
