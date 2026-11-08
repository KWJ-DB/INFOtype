ALTER TABLE public.animation_events DROP CONSTRAINT IF EXISTS animation_events_kind_check;
ALTER TABLE public.animation_events ADD CONSTRAINT animation_events_kind_check CHECK (kind IN ('start','done','pack','homework','submit','assign','pause'));
