-- The kiosk page put away for another app on the iPad (Flipedu, …): the student is still at the desk.
CREATE TABLE IF NOT EXISTS public.kiosk_hold (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  since timestamptz NOT NULL DEFAULT now()
);
