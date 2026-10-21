-- Sign in a computer by approving a QR code on a phone that is already signed in.
create table if not exists public.qr_logins (
  id uuid primary key,
  code_hash text not null,
  poll_hash text not null,
  pin text not null,
  device text not null default '',
  status text not null default 'pending',
  user_id uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists qr_logins_code_idx on public.qr_logins(code_hash);
