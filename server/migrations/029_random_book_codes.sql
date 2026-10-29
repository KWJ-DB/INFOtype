-- Book codes become random (B-7K3QX) instead of counting up. Old codes stay as extra codes,
-- so labels already stuck on books still scan.
do $$
declare
  r record;
  alphabet text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  c text;
begin
  for r in select id, user_id, code from public.materials where kind = 'book' and code ~ '^B-[0-9]+$' loop
    loop
      c := 'B-';
      for i in 1..5 loop
        c := c || substr(alphabet, 1 + floor(random() * 32)::int, 1);
      end loop;
      exit when not exists (select 1 from public.materials where user_id = r.user_id and code = c);
    end loop;
    update public.materials set alt_codes = array_append(alt_codes, r.code), code = c where id = r.id;
  end loop;
end $$;
