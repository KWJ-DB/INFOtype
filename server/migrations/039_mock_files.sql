alter table public.mock_exam_records
  add column if not exists paper_object text not null default '',
  add column if not exists paper_name text not null default '',
  add column if not exists key_object text not null default '',
  add column if not exists key_table jsonb,
  add column if not exists key_type text not null default '홀수',
  add column if not exists key_elective integer not null default 0,
  add column if not exists material_id uuid;
