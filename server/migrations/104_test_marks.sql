-- 테스트 모드: what the test buttons make is marked, so one button clears it all.
ALTER TABLE public.cafe_visits ADD COLUMN IF NOT EXISTS test boolean NOT NULL DEFAULT false;
ALTER TABLE public.kiosk_seat ADD COLUMN IF NOT EXISTS test boolean NOT NULL DEFAULT false;
ALTER TABLE public.kiosk_seen ADD COLUMN IF NOT EXISTS test boolean NOT NULL DEFAULT false;
