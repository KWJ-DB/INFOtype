-- 그린램프 (the 독서실) is presence, not study: its day rows leave the study totals
DELETE FROM study_sessions WHERE subject = '그린램프' AND mode = 'manual';
