-- Databases created by an earlier version of INFOtype can still carry foreign keys on
-- user_id that point at an old table instead of public.users. Saving then fails with
-- "연결하려는 항목을 찾을 수 없습니다". Drop those and enforce the correct key for new rows.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT con.conname AS name, rel.relname AS tbl
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace ns ON ns.oid = rel.relnamespace
    JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = ANY (con.conkey)
    WHERE con.contype = 'f'
      AND ns.nspname = 'public'
      AND att.attname = 'user_id'
      AND con.confrelid <> 'public.users'::regclass
  LOOP
    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', r.tbl, r.name);
    BEGIN
      -- NOT VALID: new rows are checked, old rows are never blocking a start-up.
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE NOT VALID',
        r.tbl, r.tbl || '_user_id_users_fkey');
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END LOOP;
END $$;
