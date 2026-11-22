import { useEffect, useState } from 'react';
import { TimetableWeek, type SharedWeek } from '../components/TimetableWeek';

/** Each week is asked once; the weeks either side are fetched ahead so moving shows at once. */
const weeks = new Map<string, Promise<SharedWeek>>();
function load(token: string, w: number) {
  const k = `${token}|${w}`;
  let p = weeks.get(k);
  if (!p) {
    p = fetch(`/api/tt/${encodeURIComponent(token)}?w=${w}`).then((r) => (r.ok ? (r.json() as Promise<SharedWeek>) : Promise.reject(new Error('gone'))));
    p.catch(() => weeks.delete(k));
    weeks.set(k, p);
  }
  return p;
}

/** A class timetable shared by link: read only, no sign-in, any week. */
export default function SharedTimetable() {
  const token = window.location.pathname.split('/')[2] ?? '';
  const [w, setW] = useState(0);
  const [state, setState] = useState<'loading' | 'gone' | SharedWeek>('loading');
  useEffect(() => {
    let alive = true;
    load(token, w)
      .then((d) => { if (!alive) return; document.title = `${d.name || '친구'} 시간표`; setState(d); for (const k of [w - 1, w + 1]) void load(token, k).catch(() => undefined); })
      .catch(() => alive && setState('gone'));
    return () => { alive = false; };
  }, [token, w]);
  useEffect(() => {
    const robots = document.createElement('meta');
    robots.name = 'robots'; robots.content = 'noindex, nofollow';
    document.head.appendChild(robots);
    return () => robots.remove();
  }, []);
  if (state === 'loading') return <div className="shared-page tt-shared"><p className="muted">불러오는 중</p></div>;
  if (state === 'gone') return <div className="shared-page tt-shared"><h1>시간표를 볼 수 없어요</h1><p className="muted">공유가 끝났거나 없는 링크예요.</p></div>;
  return (
    <div className="shared-page tt-shared">
      <h1>{state.name ? `${state.name}의 주간 일정` : '주간 일정'}</h1>
      <TimetableWeek data={state} w={w} onWeek={setW} />
      <a className="btn btn-primary btn-block tt-add" href={`/schedule/friends?friend=${encodeURIComponent(token)}`}>내 INFOtype에 추가</a>
    </div>
  );
}
