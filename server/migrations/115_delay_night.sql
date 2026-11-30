-- 딜레이 해결 is Sunday from 22:00 until going home (23:50), not the afternoon.
UPDATE public.recurring_events SET start_time='22:00', end_time='23:50', updated_at=now()
 WHERE title='딜레이 해결' AND weekday=0 AND start_time='13:00' AND end_time='18:00';
