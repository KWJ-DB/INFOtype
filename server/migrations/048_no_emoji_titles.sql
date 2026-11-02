-- Task titles without emoji: the daily 자료함 share is told apart by its description instead of a 📖 prefix.
update public.tasks set description = '자료함 오늘 분량 · ' || description
  where title like '📖 %' and description not like '자료함 오늘 분량%';
update public.tasks set title = substr(title, 3) where title like '📖 %' or title like '📝 %';
