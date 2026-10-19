-- Every Tuesday 5th period is 스포츠 (the school lists it as 동아리).
insert into public.timetable(id, user_id, weekday, period, subject)
select gen_random_uuid(), u.id, 2, 5, '스포츠' from public.users u
on conflict (user_id, weekday, period) do update set subject = excluded.subject;
