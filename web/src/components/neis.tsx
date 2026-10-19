import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Info, Shuffle } from 'lucide-react';
import { get, post } from '../lib/api';
import { useAction } from './ui';
import { useInvalidateTime } from './tasks';
import { changeText, type TimetableChange } from '../lib/types';
import { longDate } from '../lib/format';

export type SchoolStatus = { configured: boolean; comcigan: boolean; hasKey: boolean; grade: string; class: string; schoolName: string };

export function useSchoolStatus() {
  return useQuery({ queryKey: ['school-status'], queryFn: () => get<SchoolStatus>('/api/school/status'), staleTime: 5 * 60_000 });
}

/** Explains what is missing for the NEIS class timetable to load, with a link to fix it. */
export function NeisNotice() {
  const { data, refetch } = useSchoolStatus();
  const run = useAction();
  const invalidate = useInvalidateTime();
  if (!data) return null;
  if (data.configured && data.class && !data.comcigan) {
    return (
      <div className="notice notice-warn">
        <Info />
        <span style={{ flex: 1 }}>컴시간에서 시간표를 불러오면 영어A·기가B 같은 분반과 바뀐 시간표까지 그대로 들어와요.</span>
        <button className="btn btn-sm" onClick={async () => { if (await run(() => post('/api/school/comcigan/link'), '컴시간 시간표를 연결했어요.')) { await refetch(); await invalidate(); } }}>컴시간에서 불러오기</button>
      </div>
    );
  }
  if (data.comcigan) return null;
  let text = '';
  let to = '/settings/school';
  if (!data.configured) text = '학교를 연결하면 우리 반 시간표가 자동으로 들어와요.';
  else if (!data.class) {
    text = '설정에서 내 반을 정하면 우리 반 시간표를 불러와요.';
    to = '/settings/preferences';
  } else if (!data.hasKey) text = '시간표를 일부만 받아오고 있어요. 학교 설정에서 나이스 인증키(open.neis.go.kr, 무료)를 넣으면 전체가 들어와요.';
  if (!text) return null;
  return (
    <Link to={to} className="notice notice-warn">
      <Info />
      <span>{text}</span>
    </Link>
  );
}

export type ChangedDay = { date: string; weekday: number; items: TimetableChange[] };

/** Days in the next two weeks where the school timetable differs from my usual one. */
export function TimetableChanges({ limit = 4 }: { limit?: number }) {
  const { data } = useQuery({ queryKey: ['timetable-changes'], queryFn: () => get<ChangedDay[]>('/api/schedule/changes'), staleTime: 5 * 60_000 });
  if (!data?.length) return null;
  return (
    <section className="notice notice-change" aria-label="바뀐 시간표">
      <Shuffle />
      <div className="stack-sm">
        <strong>바뀐 시간표</strong>
        {data.slice(0, limit).map((d) => (
          <div key={d.date} className="change-day small">
            <b>{longDate(d.date)}</b>
            <ul className="change-lines">
              {d.items.map((c) => (
                <li key={`${c.period}-${c.type}`}>
                  {c.period > 0 && `${c.period}교시 `}{changeText(c)}
                </li>
              ))}
            </ul>
          </div>
        ))}
        {data.length > limit && <span className="small muted">외 {data.length - limit}일</span>}
      </div>
    </section>
  );
}
