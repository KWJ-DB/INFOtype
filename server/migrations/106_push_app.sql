-- which app a device's notifications belong to: the site, the 학생 앱, or the kiosk (the student's own notices go to the apps)
ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS app text NOT NULL DEFAULT 'site';
ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS home text;
