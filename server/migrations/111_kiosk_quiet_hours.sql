-- the kiosk's face check from 00:30 to 04:00 (KST) counts for nothing: what it recorded then is taken out
DELETE FROM kiosk_seat WHERE (at AT TIME ZONE 'Asia/Seoul')::time >= '00:30' AND (at AT TIME ZONE 'Asia/Seoul')::time < '04:00';
DELETE FROM kiosk_seen WHERE (started_at AT TIME ZONE 'Asia/Seoul')::time >= '00:30' AND (started_at AT TIME ZONE 'Asia/Seoul')::time < '04:00';
UPDATE kiosk_seen SET last_at = (date_trunc('day', last_at AT TIME ZONE 'Asia/Seoul') + interval '30 minutes') AT TIME ZONE 'Asia/Seoul'
  WHERE (last_at AT TIME ZONE 'Asia/Seoul')::time >= '00:30' AND (last_at AT TIME ZONE 'Asia/Seoul')::time < '04:00'
    AND last_at - started_at < interval '6 hours';
