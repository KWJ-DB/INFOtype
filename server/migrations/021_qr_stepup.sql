-- A QR code can also confirm a save (passkey check) on a computer that was signed in by QR.
alter table public.qr_logins add column if not exists purpose text not null default 'login';
alter table public.qr_logins add column if not exists for_user uuid;
