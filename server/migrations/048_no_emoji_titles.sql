-- Task titles without pictographs: the daily 자료함 share is told apart by its description instead of a book-symbol prefix.
-- U&'\+01F4D6' is the old book prefix, U&'\+01F4DD' the old memo prefix.
update public.tasks set description = '자료함 오늘 분량 · ' || description
  where title like U&'\+01F4D6 %' and description not like '자료함 오늘 분량%';
update public.tasks set title = substr(title, 3) where title like U&'\+01F4D6 %' or title like U&'\+01F4DD %';
