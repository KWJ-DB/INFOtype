-- Two KakaoTalk messages a day about that day's schedule: 02:00 and 06:30, on unless switched off.
update public.users u
set settings_json = (settings_json - 'dailyKakaoSentDate' - 'morningKakaoSentDate')
  || jsonb_build_object('dailyKakao', true, 'dailyKakaoTime', '02:00', 'morningKakaoTime', '06:30')
where exists (select 1 from public.integrations i where i.user_id = u.id and i.provider = 'kakao');
