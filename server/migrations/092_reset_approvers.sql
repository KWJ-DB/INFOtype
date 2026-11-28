-- The approving device was kept only as a cookie, which some phones dropped on reload; the page now keeps it too.
-- Devices claimed before that are let go once, so the parent can claim again on their phone.
UPDATE public.parent_links SET approvers = '{}', move_code = NULL, move_code_until = NULL;
