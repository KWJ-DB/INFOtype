import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { get } from '../lib/api';

export type SchoolStatus = { configured: boolean; hasKey: boolean; grade: string; class: string; schoolName: string };

export function useSchoolStatus() {
  return useQuery({ queryKey: ['school-status'], queryFn: () => get<SchoolStatus>('/api/school/status'), staleTime: 5 * 60_000 });
}

/** Explains what is missing for the NEIS class timetable to load, with a link to fix it. */
export function NeisNotice() {
  const { data } = useSchoolStatus();
  if (!data) return null;
  let text = '';
  let to = '/settings/school';
  if (!data.configured) text = '학교를 연결하면 우리 반 시간표가 나이스에서 자동으로 들어와요.';
  else if (!data.class) {
    text = '설정에서 내 반을 정하면 우리 반 시간표를 나이스에서 불러와요.';
    to = '/settings/preferences';
  } else if (!data.hasKey) text = '나이스 인증키가 없어서 시간표를 일부(최대 5교시)만 받아요. open.neis.go.kr에서 무료로 발급받아 학교 설정에 넣어 주세요.';
  if (!text) return null;
  return (
    <Link to={to} className="notice notice-warn">
      <Info />
      <span>{text}</span>
    </Link>
  );
}
