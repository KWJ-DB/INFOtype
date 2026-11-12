import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { syncComcigan, syncComciganIfStale } from '../lib/comcigan';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Info, Shuffle } from 'lucide-react';
import { get } from '../lib/api';
import { useAction } from './ui';
import { useInvalidateTime } from './tasks';
import { changeText, type TimetableChange } from '../lib/types';
import { shortDate, WEEKDAYS } from '../lib/format';

export type SchoolStatus = { configured: boolean; comcigan: boolean; comciganLoaded?: boolean; comciganCode?: string; schoolOffice?: string; hasKey: boolean; grade: string; class: string; schoolName: string };

export function useSchoolStatus() {
  return useQuery({ queryKey: ['school-status'], queryFn: () => get<SchoolStatus>('/api/school/status'), staleTime: 5 * 60_000 });
}

/** Keeps the 컴시간 timetable fresh in the background once the school and class are set. */
export function useComciganSync() {
  const { data, refetch } = useSchoolStatus();
  const invalidate = useInvalidateTime();
  useEffect(() => {
    if (!data?.configured || !data.class) return;
    void syncComciganIfStale(data, data.comciganLoaded ? 3 * 3600e3 : 20 * 60e3).then(async (done) => { if (done) { await refetch(); await invalidate(); } });
  }, [data?.configured, data?.class, data?.comciganLoaded]); // eslint-disable-line react-hooks/exhaustive-deps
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
        <button className="btn btn-sm" onClick={async () => { if (await run(async () => { await syncComcigan(data); return true; }, '컴시간 시간표를 연결했어요.')) { await refetch(); await invalidate(); } }}>컴시간에서 불러오기</button>
      </div>
    );
  }
  if (data.comcigan && data.comciganLoaded === false) {
    return (
      <div className="notice notice-warn">
        <Info />
        <span style={{ flex: 1 }}>컴시간에서 이번 주 시간표를 받지 못했어요.</span>
        <button className="btn btn-sm" onClick={async () => { if (await run(async () => { await syncComcigan(data); return true; }, '컴시간 시간표를 다시 받아왔어요.')) { await refetch(); await invalidate(); } }}>다시 연결</button>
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
  const days = data.slice(0, limit);
  const totalChanges = days.reduce((sum, day) => sum + day.items.length, 0);
  return (
    <section className="timetable-changes" aria-label="바뀐 시간표">
      <div className="timetable-changes-head">
        <span className="timetable-changes-icon"><Shuffle size={15} /></span>
        <strong>시간표 변경</strong>
        <span className="timetable-changes-count">{totalChanges}건</span>
        <Link to="/schedule" className="timetable-changes-link">주간 시간표 <ChevronRight size={14} /></Link>
      </div>
      <div className="timetable-changes-list">
        {days.map((d) => (
          <div key={d.date} className="timetable-change-row">
            <b className="timetable-change-date">{shortDate(d.date)} <span>{WEEKDAYS[d.weekday]}</span></b>
            <span className="timetable-change-detail">
              {d.items.map((c) => `${c.period > 0 ? `${c.period}교시 ` : ''}${changeText(c)}`).join(' · ')}
            </span>
          </div>
        ))}
        {data.length > limit && <span className="timetable-change-more">+{data.length - limit}일</span>}
      </div>
    </section>
  );
}
