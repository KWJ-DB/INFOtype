-- One academy can carry several repeating homeworks.
ALTER TABLE academy_homework_links DROP CONSTRAINT IF EXISTS academy_homework_links_pkey;
ALTER TABLE academy_homework_links ADD PRIMARY KEY (user_id, academy_event_id, routine_id);
