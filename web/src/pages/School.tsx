import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, ChevronLeft, ChevronRight, School as SchoolIcon, Search, Utensils } from 'lucide-react';
import { get, post } from '../lib/api';
import { useSession } from '../lib/session';
import { addDays, dday, longDate, viewWeekOf, shortDate, todayKST, WEEKDAYS, weekdayOf } from '../lib/format';
import { Dialog, Empty, Field, Segmented, Skeleton, useAction } from '../components/ui';
import { NeisNotice } from '../components/neis';
import { useInvalidateTime } from '../components/tasks';

type SchoolHit = { officeCode: string; officeName: string; schoolCode: string; name: string; kind: string; level: 'els' | 'mis' | 'his'; address: string };
type Event = { date: string; title: string; detail: string; holiday: boolean; grades: number[] };
type Meal = { date: string; meal: string; menu: string[]; calories: string };

/** NEIS academic events must not be mislabeled as competitions just because they are important. */
export function academicEventCategory(title: string) {
  const t = title.replace(/\\s+/g, '');
  if (/대학수학능력시험|수능|모의평가|전국연합학력평가/.test(t)) return '국가시험';
  if (/중간고사|기말고사|지필평가|지필고사|고사기간/.test(t)) return '지필고사';
  if (/수행평가/.test(t)) return '수행평가';
  if (/경시대회|경진대회|대회|올림피아드|공모전/.test(t)) return '대회';
  return '학사일정';
}
type Week = { days: { date: string; weekday: number; lessons: { period: number; subject: string }[] }[]; hasKey: boolean };

export default function School() {
  const { settings } = useSession();
  const [tab, setTab] = useState<'calendar' | 'meals' | 'timetable'>('calendar');
  const [changing, setChanging] = useState(false);
  const configured = Boolean(settings.schoolCode && settings.schoolOfficeCode);
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>학교 정보</h1>
          <p>{configured ? `${settings.schoolName ?? '연결된 학교'} · 나이스(NEIS) 공개 데이터` : '학사일정, 급식, 우리 반 시간표를 가져와요.'}</p>
        </div>
        {configured && <button className="btn" onClick={() => setChanging(true)}>학교 바꾸기</button>}
      </div>
      {!configured ? (
        <div className="panel panel-pad"><SchoolConnect /></div>
      ) : (
        <>
          <Segmented label="학교 정보" value={tab} onChange={setTab} options={[{ value: 'calendar', label: '학사일정' }, { value: 'meals', label: '급식' }, { value: 'timetable', label: '반 시간표' }]} />
          {tab === 'calendar' && <AcademicCalendar />}
          {tab === 'meals' && <Meals />}
          {tab === 'timetable' && <ClassTimetable />}
        </>
      )}
      {changing && <Dialog title="학교 바꾸기" size="wide" onClose={() => setChanging(false)}><SchoolConnect onDone={() => setChanging(false)} /></Dialog>}
    </div>
  );
}

export function SchoolConnect({ onDone }: { onDone?: () => void }) {
  const { settings, refresh } = useSession();
  const run = useAction();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<SchoolHit[] | null>(null);
  const [picked, setPicked] = useState<SchoolHit | null>(null);
  const [grade, setGrade] = useState(settings.schoolGrade || String(settings.defaultSchoolYear || ''));
  const [klass, setKlass] = useState(settings.schoolClass ?? '');
  const [apiKey, setApiKey] = useState('');
  async function search(e: FormEvent) {
    e.preventDefault();
    const r = await run(() => get<SchoolHit[]>(`/api/school/search?q=${encodeURIComponent(q)}`));
    if (r) setHits(r);
  }
  async function save() {
    if (!picked) return;
    const ok = await run(() => post('/api/school/settings', { schoolName: picked.name, schoolOfficeName: picked.officeName, schoolOfficeCode: picked.officeCode, schoolCode: picked.schoolCode, schoolLevel: picked.level, schoolGrade: grade, schoolClass: klass, ...(apiKey ? { apiKey } : {}) }), `${picked.name}을(를) 연결했어요.`);
    if (ok) {
      await refresh();
      await qc.invalidateQueries();
      onDone?.();
    }
  }
  return (
    <div className="stack">
      <form className="row" onSubmit={search}>
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="학교 이름 (예: 한빛고등학교)" aria-label="학교 이름" />
        <button className="btn btn-primary"><Search /> 찾기</button>
      </form>
      {hits && !hits.length && <p className="muted small">검색 결과가 없어요. 학교 이름을 다시 확인해 주세요.</p>}
      {hits && hits.length > 0 && !picked && (
        <div className="panel panel-flush list">
          {hits.map((h) => (
            <button key={`${h.officeCode}-${h.schoolCode}`} className="list-row" onClick={() => setPicked(h)}>
              <SchoolIcon size={18} />
              <div className="grow"><div className="title">{h.name}</div><div className="meta">{h.officeName} · {h.address}</div></div>
            </button>
          ))}
        </div>
      )}
      {picked && (
        <div className="stack">
          <div className="notice"><SchoolIcon /><span><b>{picked.name}</b> · {picked.officeName}</span></div>
          <div className="grid-3">
            <Field label="학년 (반 시간표용)"><input className="input" value={grade} onChange={(e) => setGrade(e.target.value)} placeholder="2" maxLength={2} /></Field>
            <Field label="반"><input className="input" value={klass} onChange={(e) => setKlass(e.target.value)} placeholder="3" maxLength={10} /></Field>
            <Field label="NEIS 인증키 (선택)" hint="없으면 하루 사용량이 적은 체험 모드로 동작해요."><input className="input" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="open.neis.go.kr에서 발급" /></Field>
          </div>
          <div className="row"><button className="btn btn-primary" onClick={save}>이 학교로 연결</button><button className="btn" onClick={() => setPicked(null)}>다시 고르기</button></div>
        </div>
      )}
    </div>
  );
}

function AcademicCalendar() {
  const today = todayKST();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const to = addDays(addDays(`${from.slice(0, 7)}-01`, 62).slice(0, 7) + '-01', -1);
  const run = useAction();
  const invalidate = useInvalidateTime();
  const { settings } = useSession();
  const myGrade = Number(settings.schoolGrade || settings.defaultSchoolYear) || 0;
  const query = useQuery({ queryKey: ['neis-calendar', from], queryFn: () => get<Event[]>(`/api/school/calendar?from=${from}&to=${to}`) });
  const { isLoading, error } = query;
  // Only events for my grade (or the whole school).
  const data = query.data?.filter((e) => !myGrade || !e.grades.length || e.grades.length >= 6 || e.grades.includes(myGrade));
  const shiftMonth = (n: number) => {
    const [y, m] = from.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + n, 1));
    setFrom(d.toISOString().slice(0, 10));
  };
  return (
    <div className="stack">
      <div className="row">
        <button className="icon-btn" onClick={() => shiftMonth(-1)} aria-label="이전 달"><ChevronLeft /></button>
        <h2 className="num">{Number(from.slice(5, 7))}월 – {Number(to.slice(5, 7))}월</h2>
        <button className="icon-btn" onClick={() => shiftMonth(1)} aria-label="다음 달"><ChevronRight /></button>
      </div>
      <div className="panel panel-flush">
        {isLoading ? <div className="panel-pad"><Skeleton h={200} /></div> : error ? <Empty title="학사일정을 불러오지 못했어요">{(error as Error).message}</Empty> : !data?.length ? <Empty title="이 기간에 학사일정이 없어요" /> : (
          <div className="list">
            {data.map((e, i) => (
              <div key={`${e.date}-${i}`} className="list-row" style={{ opacity: e.date < today ? 0.55 : 1 }}>
                <div style={{ width: 70 }} className="num small">
                  <div className="strong">{shortDate(e.date)} ({WEEKDAYS[weekdayOf(e.date)]})</div>
                  <div className="tiny muted">{dday(e.date)}</div>
                </div>
                <div className="grow">
                  <div className="title">{e.title}</div>
                  <div className="meta">{[e.holiday ? '휴업일' : '', e.detail].filter(Boolean).join(' · ')}</div>
                </div>
                {e.date >= today && (
                  <button className="btn btn-sm btn-ghost" title="이 날 일정 변동으로 추가" onClick={async () => { if (await run(() => post('/api/weekly-schedule', { date: e.date, title: e.title, category: academicEventCategory(e.title) }), '일정에 추가했어요.')) invalidate(); }}>
                    <CalendarPlus /> 일정에
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Meals() {
  const [from, setFrom] = useState(() => viewWeekOf(todayKST()));
  const { data, isLoading, error } = useQuery({ queryKey: ['neis-meals', from], queryFn: () => get<Meal[]>(`/api/school/meals?from=${from}&to=${addDays(from, 4)}`) });
  const today = todayKST();
  return (
    <div className="stack">
      <div className="row">
        <button className="icon-btn" onClick={() => setFrom(addDays(from, -7))} aria-label="이전 주"><ChevronLeft /></button>
        <h2 className="num">{shortDate(from)} – {shortDate(addDays(from, 4))}</h2>
        <button className="icon-btn" onClick={() => setFrom(addDays(from, 7))} aria-label="다음 주"><ChevronRight /></button>
      </div>
      {isLoading ? <Skeleton h={200} /> : error ? <div className="panel"><Empty title="급식 정보를 불러오지 못했어요">{(error as Error).message}</Empty></div> : !data?.length ? <div className="panel"><Empty icon={<Utensils />} title="이번 주 급식 정보가 없어요" /></div> : (
        <div className="cards">
          {data.map((m, i) => (
            <div key={`${m.date}-${i}`} className="card" style={m.date === today ? { borderColor: 'var(--ink)' } : undefined}>
              <div className="between"><h3>{longDate(m.date)}</h3><span className="badge">{m.meal}</span></div>
              <ul style={{ margin: 0, paddingLeft: 18 }}>{m.menu.map((x) => <li key={x}>{x}</li>)}</ul>
              <span className="tiny muted">{m.calories}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ClassTimetable() {
  const { settings } = useSession();
  const grade = settings.schoolGrade || String(settings.defaultSchoolYear || '');
  const klass = settings.schoolClass || '';
  const [from, setFrom] = useState(() => viewWeekOf(todayKST()));
  const { data, isLoading, error } = useQuery({ queryKey: ['neis-tt', grade, klass, from], queryFn: () => get<Week>(`/api/school/timetable?from=${from}`), enabled: Boolean(grade && klass) });
  const maxPeriod = Math.max(6, ...(data?.days.flatMap((d) => d.lessons.map((l) => l.period)) ?? []));
  if (!klass) return <NeisNotice />;
  return (
    <div className="stack">
      <div className="row-wrap">
        <div className="row">
          <button className="icon-btn" onClick={() => setFrom(addDays(from, -7))} aria-label="이전 주"><ChevronLeft /></button>
          <span className="strong num">{shortDate(from)} 주</span>
          <button className="icon-btn" onClick={() => setFrom(addDays(from, 7))} aria-label="다음 주"><ChevronRight /></button>
        </div>
        <span className="badge">{grade}학년 {klass}반</span>
        <Link to="/settings/preferences" className="tiny muted">학년·반 바꾸기</Link>
      </div>
      {data && !data.hasKey && <NeisNotice />}
      {data && data.days.every((d) => !d.lessons.length) && <div className="notice"><span>이 주에는 나이스에 올라온 시간표가 없어요. 방학·시험 기간이거나 학교가 아직 올리지 않았을 수 있어요.</span></div>}
      {isLoading ? <Skeleton h={300} /> : error ? <div className="panel"><Empty title="시간표를 불러오지 못했어요">{(error as Error).message}</Empty></div> : data && (
        <div className="week-scroll">
          <div className="tt" style={{ minWidth: 560 }}>
            <div className="tt-h" />
            {data.days.map((d) => <div key={d.date} className="tt-h">{WEEKDAYS[d.weekday]} {shortDate(d.date)}</div>)}
            {Array.from({ length: maxPeriod }, (_, i) => i + 1).map((p) => (
              <Row key={p} p={p} days={data.days} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ p, days }: { p: number; days: Week['days'] }) {
  return (
    <>
      <div className="tt-p"><b>{p}교시</b></div>
      {days.map((d) => {
        const l = d.lessons.find((x) => x.period === p);
        return <div key={d.date}><div className="tt-cell" style={{ cursor: 'default' }}>{l ? <strong>{l.subject}</strong> : null}</div></div>;
      })}
    </>
  );
}
