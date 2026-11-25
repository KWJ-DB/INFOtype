import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useNav } from '../components/Shell';
import { CORE_NAV, setHiddenNav, setShownNav, useHiddenNav, useShownNav } from '../lib/navPrefs';
import { isTouch } from '../lib/device';
import { Link, NavLink, Route, Routes, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AtSign, CalendarDays, CalendarSync, Copy, Download, HardDrive, KeyRound, Lamp, LogOut, Mail, MessageCircle, Pencil, RefreshCw, ScanFace, Trash2, Upload } from 'lucide-react';
import { api, del, get, patch, post } from '../lib/api';
import { useSession } from '../lib/session';
import { relativeTime } from '../lib/format';
import type { IntegrationKey, Passkey } from '../lib/types';
import { CATEGORY_COLORS } from '../components/timeline';
import { Dialog, Field, Skeleton, useAction, useConfirm, useToast, SwitchRow } from '../components/ui';
import { createPasskey, passkeyError } from './Auth';
import { FaceEnroll } from '../components/FaceEnroll';
import { PoseTrain } from '../components/PoseTrain';
import { WatchDiag } from '../components/WatchDiag';
import { readPoses, savePoses } from '../lib/studyWatch';
import { faceTest, setFaceEnrolled } from '../lib/faceCheck';
import { SchoolConnect } from './School';
import { padTimerOn, setPadTimer } from '../components/PadTimer';
import { chime, customSound, setCustomSound, syncCustomSound } from '../components/ScanBurst';
import { TimeInput } from '../components/DateTimeInput';

export default function SettingsPage() {
  const links = [
    { to: '/settings', label: '내 정보', end: true },
    { to: '/settings/preferences', label: '공부 설정' },
    { to: '/settings/connections', label: '앱 연결' },
    { to: '/settings/notifications', label: '알림' },
    { to: '/settings/school', label: '학교' },
    { to: '/settings/tools', label: '기기·소리' },
    { to: '/settings/mock-exams', label: '실전 모의고사' },
    { to: '/settings/import', label: '가져오기' },
    { to: '/settings/camera', label: '카메라' },
    { to: '/settings/security', label: '로그인·보안' },
  ];
  return (
    <div className="page">
      <div className="page-head"><div><h1>설정</h1></div></div>
      <div className="layout-side">
        <nav className="settings-nav" aria-label="설정 메뉴">
          {links.map((l) => <NavLink key={l.to} to={l.to} end={l.end}>{l.label}</NavLink>)}
        </nav>
        <div className="stack-lg">
          <Routes>
            <Route index element={<Profile />} />
            <Route path="preferences" element={<><Preferences /><MenuPrefs /></>} />
            <Route path="connections" element={<Connections />} />
            <Route path="notifications" element={<Notifications />} />
            <Route path="school" element={<section className="panel panel-pad stack"><h2>학교 연결</h2><SchoolConnect /></section>} />
            <Route path="tools" element={<Tools />} />
            <Route path="mock-exams" element={<MockExamSettings />} />
            <Route path="import" element={<ImportData />} />
            <Route path="camera" element={<CameraSettings />} />
            <Route path="security" element={<Security />} />
          </Routes>
        </div>
      </div>
    </div>
  );
}

function MockExamSettings() {
  const { settings } = useSession();
  const run = useAction();
  const enabled = (settings as any).mockExamsEnabled !== false;
  return <Section title="실전 모의고사">
    <div className="between">
      <div><b>실전 모의고사 사용</b><p className="small muted">끄더라도 등록한 시험과 채점 기록은 삭제되지 않아요.</p></div>
      <button className={enabled ? "btn btn-primary" : "btn"} onClick={async () => {
        if (await run(() => patch("/api/settings", { mockExamsEnabled: !enabled }), enabled ? "모의고사를 껐어요." : "모의고사를 켰어요.")) window.location.reload();
      }}>{enabled ? "사용 중" : "사용 안 함"}</button>
    </div>
    {enabled && <Link className="btn" to="/mock-exams">실전 모의고사 열기</Link>}
  </Section>;
}

type Moved = { items: { source: 'entry' | 'task' | 'apple'; title: string; date: string; kind: 'exam' | 'performance'; subject: string; exists: boolean }[]; created: number; apple?: { linked: boolean; events: number; error: string } };

/** Bring in data from elsewhere (a file made from Notion) and tidy exams out of the calendar. */
function ImportData() {
  const run = useAction();
  const toast = useToast();
  const qc = useQueryClient();
  const { settings } = useSession();
  const [year, setYear] = useState(settings.defaultSchoolYear ?? 1);
  const [file, setFile] = useState<{ name: string; data: Record<string, unknown>; counts: string } | null>(null);
  const [plan, setPlan] = useState<Moved | null>(null);

  async function pick(f: File | undefined) {
    if (!f) return;
    try {
      const data = JSON.parse(await f.text()) as { assessments?: unknown[]; projects?: unknown[]; gradebooks?: unknown[]; study_sessions?: unknown[] };
      if (!Array.isArray(data.assessments) && !Array.isArray(data.projects) && !Array.isArray(data.gradebooks) && !Array.isArray(data.study_sessions)) throw new Error('x');
      setFile({ name: f.name, data, counts: `수행평가·시험 ${data.assessments?.length ?? 0}개, 프로젝트 ${data.projects?.length ?? 0}개, 성적표 ${data.gradebooks?.length ?? 0}개, 공부 기록 ${data.study_sessions?.length ?? 0}개` });
    } catch {
      setFile(null);
      toast('가져올 수 있는 파일이 아니에요.', 'error');
    }
  }
  async function bringIn() {
    if (!file) return;
    const r = await run(() => post<{ assessments: number; projects: number; gradebooks?: number; study_sessions?: number; skipped: number }>('/api/import', { ...file.data, school_year: year }), '');
    if (r) {
      qc.invalidateQueries();
      toast(`수행평가·시험 ${r.assessments}개, 프로젝트 ${r.projects}개${r.gradebooks ? `, 성적표 ${r.gradebooks}개` : ''}${r.study_sessions ? `, 공부 기록 ${r.study_sessions}개` : ''}를 가져왔어요.${r.skipped ? ` 이미 있는 ${r.skipped}개는 건너뛰었어요.` : ''}`);
      setFile(null);
    }
  }
  const [includeSubjects, setIncludeSubjects] = useState(false);
  async function scan(apply: boolean) {
    const r = await run(() => post<Moved>('/api/import/from-calendar', { apply, includeSubjects }), '');
    if (!r) return;
    setPlan(apply ? null : r);
    if (apply) {
      qc.invalidateQueries();
      toast(`수행평가·시험 탭에 ${r.created}개를 옮겼어요. 캘린더의 일정은 그대로 남아 있어요.`);
    }
  }

  return (
    <>
      <Section title="파일 가져오기">
        <div className="stack">
          <label className="btn btn-sm">파일 고르기<input type="file" hidden accept="application/json,.json" onChange={(e) => pick(e.target.files?.[0])} aria-label="가져올 파일" /></label>
          {file && (
            <>
              <p className="small">{file.name} — {file.counts}</p>
              <label className="small row">학년이 적혀 있지 않은 평가는 <input className="input" type="number" min={1} max={12} style={{ width: 70 }} value={year} onChange={(e) => setYear(Number(e.target.value) || 1)} /> 학년으로 넣어요.</label>
              <div><button type="button" className="btn btn-primary" onClick={bringIn}><Upload /> 가져오기</button></div>
            </>
          )}
        </div>
      </Section>
      <AppleMove />
      <Section title="캘린더에서 시험 찾기">
        <div className="stack">
          <SwitchRow checked={includeSubjects} onChange={(v) => setIncludeSubjects(v)}>과목 이름이 들어간 Apple 캘린더 일정도 수행평가로 포함</SwitchRow>
          <div><button type="button" className="btn" onClick={() => scan(false)}>옮길 항목 찾기</button></div>
          {plan?.apple && (
            <p className="small muted">{!plan.apple.linked ? 'Apple 캘린더가 연결돼 있지 않아요. 설정에서 먼저 연결해 주세요.' : plan.apple.error ? `Apple 캘린더를 불러오지 못했어요: ${plan.apple.error}` : `Apple 캘린더 일정 ${plan.apple.events}개를 확인했어요.`}</p>
          )}
          {plan && (plan.items.length ? (
            <>
              <div className="list" style={{ margin: '0 -16px' }}>
                {plan.items.map((i, n) => (
                  <div key={n} className="list-row">
                    <div className="grow"><div className="title">{i.title}</div><div className="meta">{i.date} · {i.kind === 'exam' ? '시험' : '수행평가'}{i.subject ? ` · ${i.subject}` : ''}{i.source === 'task' ? ' · 할 일' : i.source === 'apple' ? ' · Apple 캘린더' : ' · 일정'}{i.exists ? ' · 이미 있어요' : ''}</div></div>
                  </div>
                ))}
              </div>
              <div><button type="button" className="btn btn-primary" onClick={() => scan(true)}>{plan.items.length}개 옮기기</button></div>
            </>
          ) : <p className="small muted">옮길 항목이 없어요.</p>)}
        </div>
      </Section>
    </>
  );
}

/** Apple Calendar is retired: everything in it moves into the site's own schedule, sorted into 학교/학원/집/대회. */
function AppleMove() {
  const { me, refresh } = useSession();
  const run = useAction();
  const toast = useToast();
  const qc = useQueryClient();
  const [plan, setPlan] = useState<{ total: number; read: number; counts: Record<string, number>; error: string; items: { date: string; title: string; start_time: string; category: string }[] } | null>(null);
  const linked = me.integrations.apple_calendar?.connected || me.integrations.apple_caldav?.connected;
  if (!linked && !plan) return null;
  return (
    <Section title="Apple 캘린더 일정 옮기기">
      <div className="stack">
        <div className="row-wrap">
          <button className="btn" onClick={async () => { const r = await run(() => post<NonNullable<typeof plan>>('/api/import/from-apple', {})); if (r) setPlan(r); }}>옮길 일정 보기</button>
          {plan && plan.total > 0 && (
            <button className="btn btn-primary" onClick={async () => {
              const r = await run(() => post<{ created: number; disconnected: boolean }>('/api/import/from-apple', { apply: true, disconnect: true }));
              if (r) { toast(`일정 ${r.created}개를 옮겼어요.${r.disconnected ? ' Apple 캘린더 연결을 끊었어요.' : ''}`); setPlan(null); qc.invalidateQueries(); refresh(); }
            }}>{plan.total}개 옮기고 Apple 캘린더 끊기</button>
          )}
        </div>
        {plan && (
          <>
            <p className="small muted">{plan.error ? `불러오지 못한 부분이 있어요: ${plan.error}` : `Apple 캘린더에서 ${plan.read}개를 읽었어요. 새로 옮길 일정 ${plan.total}개`} · {Object.entries(plan.counts).map(([k, n]) => `${k} ${n}`).join(' · ')}</p>
            <div className="list" style={{ margin: '0 -16px', maxHeight: 320, overflow: 'auto' }}>
              {plan.items.slice(0, 100).map((i, n) => (
                <div key={n} className="list-row"><i className="dot" style={{ background: CATEGORY_COLORS[i.category] }} /><div className="grow"><div className="title">{i.title}</div><div className="meta">{i.date}{i.start_time ? ` ${i.start_time}` : ''} · {i.category}</div></div></div>
              ))}
            </div>
          </>
        )}
      </div>
    </Section>
  );
}

function SoundPicker() {
  const toast = useToast();
  const [has, setHas] = useState(() => Boolean(customSound()));
  useEffect(() => { void syncCustomSound().then(() => setHas(Boolean(customSound()))); }, []);
  async function pick(file?: File) {
    if (!file) return;
    if (file.size > 1_000_000) { toast('1MB 이하의 소리 파일을 골라 주세요.', 'error'); return; }
    let url = await new Promise<string>((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => bad(r.error); r.readAsDataURL(file); });
    // Some phones give no type for .m4a/.caf files: name it from the extension.
    if (!url.startsWith('data:audio/')) url = `data:audio/${(file.name.split('.').pop() || 'mpeg').toLowerCase()};base64,${url.slice(url.indexOf(',') + 1)}`;
    try { await setCustomSound(url); setHas(true); chime(0); toast('효과음을 바꿨어요. 모든 기기에 적용돼요.'); } catch (e) { toast((e as Error).message, 'error'); }
  }
  return (
    <div className="row-wrap">
      <label className="btn btn-sm">소리 파일 고르기<input type="file" hidden accept="audio/*,.mp3,.m4a,.wav,.caf,.aac" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} /></label>
      <button type="button" className="btn btn-sm" onClick={() => chime(0)}>들어 보기</button>
      {has && <button type="button" className="btn btn-sm btn-ghost" onClick={() => { void setCustomSound(null).then(() => { setHas(false); toast('기본 소리로 돌렸어요.'); }).catch((e) => toast((e as Error).message, 'error')); }}>기본 소리로</button>}
    </div>
  );
}

/** Set-once tools moved out of the everyday pages. */
function Tools() {
  const [pad, setPad] = useState(padTimerOn);
  const row = (to: string, label: string) => <Link className="btn tool-link" to={to}>{label}</Link>;
  return (
    <>
      <Section title="시간표">
        <div className="tool-grid">{row('/schedule/timetable', '고정 시간표')}{row('/schedule/recurring', '반복 일정')}</div>
      </Section>
      <Section title="L자파일 도구">
        <div className="tool-grid">
          {row('/materials?open=labels', '등록된 라벨 인쇄')}
          {row('/materials?open=pool', '빈 바코드 미리 출력')}
          
          {row('/materials?open=csv', 'CSV 내보내기')}
        </div>
      </Section>
      <Section title="이 기기">
        <SwitchRow checked={pad} onChange={(v) => { setPadTimer(v); setPad(v); }}>패드로 쓰기 (폰으로 라벨을 찍으면 여기 타이머가 떠요)</SwitchRow>
      </Section>
      <Section title="완료 소리">
        <SoundPicker />
      </Section>
    </>
  );
}

function Section({ title, desc, children, action }: { title: string; desc?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="panel">
      <div className="panel-head"><div><h2>{title}</h2>{desc && <p className="tiny muted">{desc}</p>}</div>{action}</div>
      <div className="panel-body">{children}</div>
    </section>
  );
}

function Profile() {
  const { me, refresh } = useSession();
  const run = useAction();
  const [name, setName] = useState(me.name);
  const [avatarData, setAvatarData] = useState(me.avatarData || '');
  const [avatarError, setAvatarError] = useState('');
  async function chooseAvatar(file?: File) {
    setAvatarError('');
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { setAvatarError('PNG, JPG 또는 WebP 사진만 사용할 수 있어요.'); return; }
    if (file.size > 900 * 1024) { setAvatarError('사진은 900KB 이하로 선택해 주세요.'); return; }
    const reader = new FileReader();
    reader.onload = () => setAvatarData(String(reader.result || ''));
    reader.onerror = () => setAvatarError('사진을 읽지 못했어요. 다시 선택해 주세요.');
    reader.readAsDataURL(file);
  }
  return (
    <Section title="내 정보">
      <form className="stack" onSubmit={async (e) => { e.preventDefault(); if (await run(() => patch('/api/me', { name, avatarData: avatarData || null }), '프로필을 저장했어요.')) refresh(); }}>
        <Field label="프로필 사진">
          <div className="profile-photo-row">
            {avatarData ? <img className="profile-photo-preview" src={avatarData} alt="프로필 미리보기" /> : <div className="profile-photo-preview profile-photo-empty" aria-label="프로필 사진 없음">{(name || 'IT').slice(0, 1)}</div>}
            <div className="stack-sm"><label className="btn btn-sm" style={{ alignSelf: 'flex-start' }}>사진 고르기<input type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(e) => { void chooseAvatar(e.target.files?.[0]); e.target.value = ''; }} /></label><p className="tiny muted">PNG, JPG, WebP · 900KB 이하</p>{avatarData && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAvatarData('')}>사진 제거</button>}</div>
          </div>
          {avatarError && <p className="danger-text small" role="alert">{avatarError}</p>}
        </Field>
        <Field label="이름"><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} required /></Field>
        <Field label="휴대전화"><input className="input" value={me.phone} disabled /></Field>
        <p className="tiny muted">가입 {relativeTime(me.createdAt)}</p>
        <div><button className="btn btn-primary">저장</button></div>
      </form>
    </Section>
  );
}

function Preferences() {
  const { settings, refresh } = useSession();
  const run = useAction();
  const qc = useQueryClient();
  const [f, setF] = useState({ defaultSchoolYear: settings.defaultSchoolYear, defaultSemester: settings.defaultSemester, dayStart: settings.dayStart, dayEnd: settings.dayEnd, projectCategories: settings.projectCategories.join(', '), dailyStudyGoal: settings.dailyStudyGoal, subjects: settings.subjects.join(', '), aliases: Object.entries(settings.subjectAliases ?? {}).map(([k, v]) => `${k}=${v}`).join(', '), dayResetHour: settings.dayResetHour, schoolClass: settings.schoolClass ?? '', travelBufferMinutes: settings.travelBufferMinutes ?? 15, autoDinner: settings.autoDinner ?? true, autoPlaceNextDay: settings.autoPlaceNextDay ?? true, materialTasks: settings.materialTasks ?? true, homeTripAt: settings.homeTripAt ?? '01:00', homeTripMinutes: settings.homeTripMinutes ?? 30 });
  async function save(e: FormEvent) {
    e.preventDefault();
    const projectCategories = f.projectCategories.split(',').map((x) => x.trim()).filter(Boolean);
    const subjects = f.subjects.split(',').map((x) => x.trim()).filter(Boolean);
    const subjectAliases = Object.fromEntries(f.aliases.split(',').map((x) => x.split('=').map((y) => y.trim())).filter(([k, v]) => k && v));
    if (await run(() => patch('/api/settings', { ...f, aliases: undefined, subjectAliases, projectCategories, subjects, dailyStudyGoal: Number(f.dailyStudyGoal), schoolGrade: String(f.defaultSchoolYear) }), '저장했어요.')) {
      await refresh();
      qc.invalidateQueries({ queryKey: ['week'] });
      qc.invalidateQueries({ queryKey: ['school-status'] });
      qc.invalidateQueries({ queryKey: ['neis-tt'] });
    }
  }
  return (
    <Section title="공부 설정">
      <form className="stack" onSubmit={save}>
        <div className="grid-2">
          <Field label="내 학년"><select className="select" value={f.defaultSchoolYear} onChange={(e) => setF({ ...f, defaultSchoolYear: Number(e.target.value) })}>{[1, 2, 3, 4, 5, 6].map((y) => <option key={y} value={y}>{y}학년</option>)}</select></Field>
          <Field label="내 반"><input className="input" value={f.schoolClass} onChange={(e) => setF({ ...f, schoolClass: e.target.value })} placeholder="3" maxLength={10} /></Field>
          <Field label="지금 학기"><select className="select" value={f.defaultSemester} onChange={(e) => setF({ ...f, defaultSemester: Number(e.target.value) })}><option value={1}>1학기</option><option value={2}>2학기</option></select></Field>
          <Field label="하루가 바뀌는 시각">
            <select className="select" value={f.dayResetHour} onChange={(e) => setF({ ...f, dayResetHour: Number(e.target.value) })}>
              {[0, 1, 2, 3, 4, 5, 6].map((h) => <option key={h} value={h}>{h === 0 ? '자정 (00:00)' : `새벽 ${h}시`}</option>)}
            </select>
          </Field>
          <Field label="하루 시작 (빈 시간 계산)"><TimeInput className="input" value={f.dayStart} onChange={(e) => setF({ ...f, dayStart: e.target.value })} /></Field>
          <Field label="하루 끝"><TimeInput className="input" value={f.dayEnd} onChange={(e) => setF({ ...f, dayEnd: e.target.value })} /></Field>
          <Field label="일정 사이 이동 시간">
            <select className="select" value={f.travelBufferMinutes} onChange={(e) => setF({ ...f, travelBufferMinutes: Number(e.target.value) })}>
              {[0, 5, 10, 15, 20, 30, 45, 60].map((m) => <option key={m} value={m}>{m ? `${m}분` : '없음'}</option>)}
            </select>
          </Field>
          <Field label="밤에 집 가는 시간">
            <div className="row">
              <TimeInput className="input" value={f.homeTripAt} onChange={(e) => setF({ ...f, homeTripAt: e.target.value })} style={{ width: 130 }} />
              <select className="select" value={f.homeTripMinutes} onChange={(e) => setF({ ...f, homeTripMinutes: Number(e.target.value) })} style={{ width: 110 }}>
                {[10, 15, 20, 30, 40, 50, 60].map((m) => <option key={m} value={m}>{m}분</option>)}
              </select>
            </div>
          </Field>
          <Field label="저녁 시간">
            <SwitchRow checked={f.autoPlaceNextDay} onChange={(v) => setF({ ...f, autoPlaceNextDay: v })}>할 일 자동 배치는 내일부터 (오늘 마감인 건 오늘)</SwitchRow>
            <SwitchRow checked={f.materialTasks} onChange={(v) => setF({ ...f, materialTasks: v })}>자료함 오늘 분량을 할 일로 자동 추가</SwitchRow>
            <SwitchRow checked={f.autoDinner} onChange={(v) => setF({ ...f, autoDinner: v })}>매일 저녁 30분 자동으로 넣기</SwitchRow>
          </Field>
        </div>
        <div className="grid-2">
          <Field label="하루 공부 목표">
            <select className="select" value={f.dailyStudyGoal} onChange={(e) => setF({ ...f, dailyStudyGoal: Number(e.target.value) })}>
              {[60, 90, 120, 180, 240, 300, 360, 480, 600].map((m) => <option key={m} value={m}>{m / 60}시간</option>)}
            </select>
          </Field>
          <Field label="내 분반 이름"><input className="input" value={f.aliases} placeholder="기가=기가A, 영어=영어B" onChange={(e) => setF({ ...f, aliases: e.target.value })} /></Field>
          <Field label="과목" hint="쉼표로 구분."><input className="input" value={f.subjects} onChange={(e) => setF({ ...f, subjects: e.target.value })} /></Field>
        </div>
        <Field label="프로젝트 분류"><input className="input" value={f.projectCategories} onChange={(e) => setF({ ...f, projectCategories: e.target.value })} /></Field>
        <div><button className="btn btn-primary">저장</button></div>
      </form>
    </Section>
  );
}

function Notifications() {
  const { me, settings, refresh } = useSession();
  const run = useAction();
  const [daily, setDaily] = useState(settings.dailyKakao);
  const [time, setTime] = useState(settings.dailyKakaoTime);
  const [morning, setMorning] = useState(settings.morningKakaoTime ?? '06:30');
  const [deadline, setDeadline] = useState(settings.deadlineKakaoTime ?? '20:00');
  const [weekly, setWeekly] = useState(settings.weeklyKakao !== false);
  const kakao = me.integrations.kakao?.connected;
  return (
    <>
      <Section title="카카오톡 알림">
        {!kakao ? <p className="muted small">먼저 계정 연결에서 카카오톡을 연결해 주세요.</p> : (
          <div className="stack">
            <SwitchRow checked={daily} onChange={(v) => setDaily(v)}>매일 알림 받기</SwitchRow>
            <div className="row-wrap">
              <Field label="새벽 (그날 일정)"><TimeInput className="input" value={time} onChange={(e) => setTime(e.target.value)} style={{ maxWidth: 160 }} /></Field>
              <Field label="아침 (그날 일정)"><TimeInput className="input" value={morning} onChange={(e) => setMorning(e.target.value)} style={{ maxWidth: 160 }} /></Field>
            </div>
            <div className="row-wrap">
              <Field label="저녁 (내일 마감 알림)"><TimeInput className="input" value={deadline} onChange={(e) => setDeadline(e.target.value)} style={{ maxWidth: 160 }} /></Field>
            </div>
            <SwitchRow checked={weekly} onChange={(v) => setWeekly(v)}>일요일 밤 주간 정리 받기 (공부 시간, 끝낸 할 일, 다음 주 마감)</SwitchRow>
            {settings.kakaoLast && (
              <p className={`small ${settings.kakaoLast.ok ? 'muted' : 'danger-text'}`}>
                마지막 자동 발송 {new Date(settings.kakaoLast.at).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · {settings.kakaoLast.ok ? '성공' : `실패 (${settings.kakaoLast.error})`}
              </p>
            )}
            <div className="row">
              <button className="btn btn-primary" onClick={async () => { if (await run(() => patch('/api/settings', { dailyKakao: daily, dailyKakaoTime: time, morningKakaoTime: morning, deadlineKakaoTime: deadline, weeklyKakao: weekly }), '알림 설정을 저장했어요.')) refresh(); }}>저장</button>
              <button className="btn" onClick={() => run(() => post('/api/integrations/kakao/test'), '지금 한 번 보냈어요. 카카오톡을 확인해 주세요.')}>지금 보내 보기</button>
            </div>
          </div>
        )}
      </Section>
      <Section title="공지 받기">
        <SwitchRow checked={me.noticeConsent} onChange={async (v) => { if (await run(() => patch('/api/me', { noticeConsent: v }), '저장했어요.')) refresh(); }}>일정 알림·공지 수신에 동의해요</SwitchRow>
      </Section>
    </>
  );
}

/* Connections --------------------------------------------------------------------------- */
function Connections() {
  const { me, refresh } = useSession();
  const [params, setParams] = useSearchParams();
  const toast = useToast();
  const run = useAction();
  const confirm = useConfirm();
  const [form, setForm] = useState<'icloud_mail' | 'apple_caldav' | 'apple_calendar' | 'greenlamp' | null>(null);
  const c = (k: IntegrationKey) => Boolean(me.integrations[k]?.connected);

  useEffect(() => {
    const ok = params.get('connected');
    const err = params.get('error');
    if (ok) toast(`${NAMES[ok] ?? ok} 연결을 마쳤어요.`);
    if (err) toast(`${NAMES[err] ?? err} 연결에 실패했어요. 다시 시도해 주세요.`, 'error');
    if (ok || err) {
      setParams({}, { replace: true });
      refresh();
    }
  }, [params, setParams, toast, refresh]);

  const oauth = (provider: 'google' | 'gmail' | 'kakao') => run(async () => {
    const { url } = await get<{ url: string }>(`/api/integrations/${provider}/start`);
    window.location.href = url;
  });
  const disconnect = async (label: string, path: string) => {
    if (!(await confirm({ title: `${label} 연결을 끊을까요?`, body: '저장된 인증 정보가 삭제돼요. 이미 가져온 데이터는 남아요.', confirm: '연결 끊기', danger: true }))) return;
    if (await run(() => del(path), '연결을 끊었어요.')) refresh();
  };

  const rows: { key: IntegrationKey; icon: ReactNode; title: string; desc: string; connect: () => void; disconnect: string; extra?: ReactNode }[] = [
    { key: 'google', icon: <HardDrive size={18} />, title: 'Google Drive', desc: '파일 저장소. 파일을 브라우저에서 내 드라이브(INFOtype 폴더)로 바로 올리고, 드라이브 앱에서 열어요', connect: () => oauth('google'), disconnect: '/api/integrations/google' },
    { key: 'gmail', icon: <Mail size={18} />, title: 'Gmail', desc: '받은 메일 읽기 및 Gmail 보내기 (Google OAuth 승인 필요)', connect: () => oauth('gmail'), disconnect: '/api/integrations/gmail' },
    { key: 'icloud_mail', icon: <AtSign size={18} />, title: 'iCloud 메일', desc: 'Apple 앱 전용 암호로 받은 메일 읽기 (현재 발신은 미지원)', connect: () => setForm('icloud_mail'), disconnect: '/api/integrations/icloud-mail' },
    { key: 'apple_caldav', icon: <CalendarDays size={18} />, title: 'iCloud 캘린더', desc: '비공개 캘린더를 시간표에 겹쳐 보고, 할 일을 캘린더로 보내기', connect: () => setForm('apple_caldav'), disconnect: '/api/calendar/icloud', extra: c('apple_caldav') ? <IcloudCalendarPanel /> : null },
    { key: 'apple_calendar', icon: <CalendarSync size={18} />, title: 'Apple 공개 캘린더', desc: '공개로 공유한 iCloud 캘린더 링크 구독', connect: () => setForm('apple_calendar'), disconnect: '/api/calendar/apple-source' },
    { key: 'greenlamp', icon: <Lamp size={18} />, title: '그린램프', desc: '독서실 공부시간을 매일 공부 기록에 넣기 (어제 학습시간)', connect: () => setForm('greenlamp'), disconnect: '/api/integrations/greenlamp', extra: c('greenlamp') ? <GreenlampPanel /> : null },
    { key: 'kakao', icon: <MessageCircle size={18} />, title: '카카오톡', desc: '연결한 카카오 계정의 "나와의 채팅"으로 매일 알림 보내기 (그 계정에 연결된 전화번호의 카카오톡으로 와요)', connect: () => oauth('kakao'), disconnect: '/api/integrations/kakao' },
  ];

  return (
    <>
      <section className="panel panel-flush">
        <div className="panel-head"><div><h2>계정 연결</h2></div></div>
        {rows.map((r) => (
          <div key={r.key}>
            <div className="connection">
              <span className="connection-icon">{r.icon}</span>
              <div className="grow">
                <div className="strong">{r.title}</div>
                <div className="tiny muted">{c(r.key) ? `연결됨 · ${relativeTime(me.integrations[r.key]?.updatedAt ?? new Date().toISOString())} 갱신` : r.desc}</div>
              </div>
              {c(r.key) ? <button className="btn btn-sm" onClick={() => disconnect(r.title, r.disconnect)}>연결 끊기</button> : <button className="btn btn-sm btn-primary" onClick={r.connect}>연결</button>}
            </div>
            {r.extra && <div style={{ padding: '0 16px 16px' }}>{r.extra}</div>}
          </div>
        ))}
      </section>
      <CalendarFeed />
      {form && <CredentialForm kind={form} onClose={() => setForm(null)} />}
    </>
  );
}

const NAMES: Record<string, string> = { google: 'Google Drive', gmail: 'Gmail', kakao: '카카오톡' };

function CredentialForm({ kind, onClose }: { kind: 'icloud_mail' | 'apple_caldav' | 'apple_calendar' | 'greenlamp'; onClose: () => void }) {
  const { refresh } = useSession();
  const run = useAction();
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const path = kind === 'greenlamp' ? '/api/integrations/greenlamp' : kind === 'icloud_mail' ? '/api/integrations/icloud-mail' : kind === 'apple_caldav' ? '/api/calendar/icloud' : '/api/calendar/apple-source';
    const body = kind === 'greenlamp' ? { id: email, pw } : kind === 'apple_calendar' ? { url } : { email, appPassword: pw };
    const ok = await run(() => post(path, body), '연결했어요.');
    setBusy(false);
    if (ok) { await refresh(); onClose(); }
  }
  return (
    <Dialog title={kind === 'greenlamp' ? '그린램프 연결' : kind === 'icloud_mail' ? 'iCloud 메일 연결' : kind === 'apple_caldav' ? 'iCloud 캘린더 연결' : 'Apple 공개 캘린더 구독'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>취소</button><button className="btn btn-primary" form="cred-form" disabled={busy}>{busy ? '확인하는 중…' : '연결'}</button></>}>
      <form id="cred-form" className="stack" onSubmit={submit}>
        {kind === 'greenlamp' ? (
          <>
            <Field label="그린램프 아이디"><input className="input" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" /></Field>
            <Field label="비밀번호"><input className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} required autoComplete="current-password" /></Field>
          </>
        ) : kind === 'apple_calendar' ? (
          <Field label="공개 캘린더 링크"><input className="input" value={url} onChange={(e) => setUrl(e.target.value)} required placeholder="webcal://p00-caldav.icloud.com/published/2/…" /></Field>
        ) : (
          <>
            <Field label="Apple ID 이메일"><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" /></Field>
            <Field label="앱 전용 암호"><input className="input" value={pw} onChange={(e) => setPw(e.target.value)} required autoComplete="off" placeholder="xxxx-xxxx-xxxx-xxxx" /></Field>
          </>
        )}
      </form>
    </Dialog>
  );
}

function GreenlampPanel() {
  const run = useAction();
  const qc = useQueryClient();
  return (
    <div className="row-wrap">
      <span className="tiny muted">30분마다 새로 가져와요. 사이트에 들어올 때도 하루 한 번 확인해요.</span>
      <button className="btn btn-sm" onClick={async () => {
        const r = await run(() => post<{ yesterday: number; total: number; days: number } | null>('/api/integrations/greenlamp/sync'));
        if (r) { qc.invalidateQueries(); run(async () => r, `어제 ${Math.floor(r.yesterday / 60)}시간 ${r.yesterday % 60}분 · 이번 이용기간 총 ${Math.floor(r.total / 60)}시간 ${r.total % 60}분`); }
      }}><RefreshCw /> 지금 가져오기</button>
    </div>
  );
}

function IcloudCalendarPanel() {
  const run = useAction();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['icloud-cal'], queryFn: () => get<{ calendars: { url: string; name: string; color: string }[]; selected: string[]; writeCalendarUrl: string | null; lastSyncAt: string | null; autoSync: boolean }>('/api/calendar/icloud') });
  if (isLoading) return <Skeleton h={60} />;
  if (error || !data) return <p className="small danger-text">{(error as Error)?.message}</p>;
  const toggle = async (url: string) => {
    const selected = data.selected.includes(url) ? data.selected.filter((u) => u !== url) : [...data.selected, url];
    if (await run(() => patch('/api/calendar/icloud', { selected }))) { refetch(); qc.invalidateQueries({ queryKey: ['week'] }); }
  };
  return (
    <div className="panel panel-pad stack" style={{ background: 'var(--surface-2)' }}>
      <div className="stack-sm">
        <span className="label">시간표에 겹쳐 볼 캘린더</span>
        <div className="row-wrap">
          {data.calendars.map((c) => (
            <label key={c.url} className="check small" style={{ alignItems: 'center' }}>
              <input type="checkbox" checked={data.selected.includes(c.url)} onChange={() => toggle(c.url)} />
              <i className="dot" style={{ background: c.color }} /> {c.name}
            </label>
          ))}
        </div>
      </div>
      <div className="stack-sm">
        <div><button className="btn btn-sm" onClick={async () => {
          if (!(await confirm({ title: '예전에 보낸 일정을 지울까요?', body: 'INFOtype가 예전에 iCloud 캘린더에 직접 써 둔 일정만 지워요. 내가 Apple 캘린더에서 만든 일정은 그대로예요.', confirm: '지우기', danger: true }))) return;
          const r = await run(() => post<{ message: string }>('/api/calendar/icloud/cleanup'));
          if (r) { run(async () => r, r.message); refetch(); }
        }}><Trash2 /> 예전에 보낸 INFOtype 일정 지우기</button></div>
      </div>
    </div>
  );
}

function CalendarFeed() {
  const run = useAction();
  const toast = useToast();
  const qc = useQueryClient();
  const { data, refetch } = useQuery({ queryKey: ['feed'], queryFn: () => get<{ url: string }>('/api/calendar/feed') });
  return (
    <Section title="내 캘린더에 띄우기">
      <div className="stack">
        <Field label="구독 주소">
          <div className="row">
            <input className="input" readOnly value={data?.url ?? ''} onFocus={(e) => e.target.select()} />
            <button className="icon-btn" aria-label="복사" onClick={async () => { if (data) { await navigator.clipboard.writeText(data.url); toast('복사했어요.'); } }}><Copy /></button>
          </div>
        </Field>
        <Field label="위젯·애플워치용 주소">
          <div className="row">
            <input className="input" readOnly value={data ? data.url.replace(/\.ics$/, '.png') : ''} onFocus={(e) => e.target.select()} />
            <button className="icon-btn" aria-label="복사" onClick={async () => { if (data) { await navigator.clipboard.writeText(data.url.replace(/\.ics$/, '.png')); toast('복사했어요.'); } }}><Copy /></button>
          </div>
        </Field>
        <Field label="빠른 시간표 (아이폰 홈 화면용)">
          <div className="row">
            <input className="input" readOnly value={data ? data.url.replace(/\.ics$/, '.week') : ''} onFocus={(e) => e.target.select()} />
            <button className="icon-btn" aria-label="복사" onClick={async () => { if (data) { await navigator.clipboard.writeText(data.url.replace(/\.ics$/, '.week')); toast('복사했어요.'); } }}><Copy /></button>
            {data && <a className="btn btn-sm" href={data.url.replace(/\.ics$/, '.week')} target="_blank" rel="noreferrer">열기</a>}
          </div>
        </Field>
        <div className="stack-sm">
          <span className="small muted">색을 나눠 보고 싶으면 따로 구독하세요. 캘린더 앱에서 각각 색을 고를 수 있어요.</span>
          <div className="row-wrap">
            {data && <a className="btn btn-sm" href={data.url.replace(/^https?:/, 'webcal:').replace(/\.ics$/, '.school.ics')}><i className="dot" style={{ background: '#2F7BE5' }} /> 학교 구독</a>}
            {data && <a className="btn btn-sm" href={data.url.replace(/^https?:/, 'webcal:').replace(/\.ics$/, '.academy.ics')}><i className="dot" style={{ background: '#F08C2E' }} /> 학원 구독</a>}
            {data && <a className="btn btn-sm" href={data.url.replace(/^https?:/, 'webcal:').replace(/\.ics$/, '.home.ics')}><i className="dot" style={{ background: '#34A867' }} /> 집·그외 구독</a>}
          </div>
          <span className="tiny muted">셋을 구독했다면 ‘전체’ 구독은 지워야 두 번 보이지 않아요.</span>
        </div>
        <div className="row-wrap">
          {data && <a className="btn btn-sm" href={data.url.replace(/^https?:/, 'webcal:')}><CalendarDays /> 전체를 하나로 구독</a>}
          <a className="btn btn-sm" href="/api/calendar/export.ics"><Download /> .ics 내려받기</a>
          <label className="btn btn-sm"><Upload /> .ics 가져오기
            <input type="file" accept=".ics,text/calendar" hidden onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const form = new FormData();
              form.append('calendar', file);
              const r = await run(() => api<{ imported: number; updated: number }>('/api/calendar/import', { method: 'POST', body: form }));
              if (r) { toast(`새로 ${r.imported}개, 갱신 ${r.updated}개를 가져왔어요.`); qc.invalidateQueries({ queryKey: ['tasks'] }); }
              e.target.value = '';
            }} />
          </label>
          <button className="btn btn-sm btn-ghost" onClick={async () => { if (await run(() => post('/api/calendar/feed/rotate'), '새 구독 주소를 만들었어요. 캘린더 앱에서 다시 구독해 주세요.')) refetch(); }}><RefreshCw /> 주소 바꾸기</button>
        </div>
      </div>
    </Section>
  );
}


/* Camera ----------------------------------------------------------------------------------- */
function CameraSettings() {
  const toast = useToast();
  const run = useAction();
  // My face, for the check before saving (instead of the keychain, after the passkey sign-in)
  const face = useQuery({ queryKey: ['face-enrolled'], queryFn: () => get<{ enrolled: boolean; looks?: number }>('/api/auth/face') });
  const [enrolling, setEnrolling] = useState(false);
  const [fresh, setFresh] = useState(false);
  return (
    <>
      <PoseSection />
      <Section title="얼굴 등록" action={
        <span className="row">
          {face.data?.enrolled && <button className="btn btn-sm" onClick={async () => {
            const r = await faceTest();
            if ('error' in r) toast(r.error, 'error');
            else toast(r.match ? `본인이에요 · 일치 ${r.score}%` : !r.live ? `살아 있는 얼굴로 확인되지 않았어요 · 일치 ${r.score}%` : `본인이 아니에요 · 일치 ${r.score}%`, r.match ? undefined : 'error');
          }}>본인 확인 테스트</button>}
          {face.data?.enrolled && <button className="btn btn-sm" onClick={async () => { if (await run(() => del('/api/auth/face'), '얼굴을 지웠어요.')) { setFaceEnrolled(false); void face.refetch(); } }}>지우기</button>}
          {face.data?.enrolled && <button className="btn btn-sm" onClick={() => { setFresh(true); setEnrolling(true); }}>처음부터</button>}
          <button className="btn btn-sm btn-primary" onClick={() => { setFresh(false); setEnrolling(true); }}><ScanFace /> {face.data?.enrolled ? '더 등록' : '얼굴 등록'}</button>
        </span>
      }>
        <p className="small muted num">{face.data?.enrolled ? `등록됨 · ${face.data.looks ?? 0}장` : '등록 안 됨'}</p>
      </Section>
      {enrolling && <FaceEnroll onClose={() => setEnrolling(false)} onDone={async (samples) => {
        setEnrolling(false);
        if (await run(() => api('/api/auth/face', { method: 'PUT', body: { samples, fresh } }), fresh ? '얼굴을 새로 등록했어요.' : '얼굴을 더 등록했어요.')) { setFaceEnrolled(true); void face.refetch(); }
      }} />}
    </>
  );
}

/* Security -------------------------------------------------------------------------------- */
function Security() {
  const toast = useToast();
  const run = useAction();
  const confirm = useConfirm();
  const { data, isLoading, refetch } = useQuery({ queryKey: ['passkeys'], queryFn: () => get<Passkey[]>('/api/security/passkeys') });
  const [renaming, setRenaming] = useState<Passkey | null>(null);
  return (
    <>
      <Section title="패스키" action={
        <span className="row">
          <button className="btn btn-sm" onClick={async () => {
            if (!(await confirm({ title: '패스키를 다시 만들까요?', body: '키체인에 내 이름으로 새 패스키를 만들고, 예전 패스키는 모두 지워요. 다른 기기에서도 새 패스키(iCloud 키체인 동기화)로 로그인하게 돼요.', confirm: '다시 만들기' }))) return;
            try { await createPasskey(undefined, true); toast('패스키를 내 이름으로 다시 만들었어요.'); refetch(); } catch (e) { toast(passkeyError(e), 'error'); }
          }}><RefreshCw /> 다시 만들기</button>
          <button className="btn btn-sm btn-primary" onClick={async () => { try { await createPasskey(); toast('이 기기에 패스키를 추가했어요.'); refetch(); } catch (e) { toast(passkeyError(e), 'error'); } }}><KeyRound /> 이 기기에 추가</button>
        </span>
      }>
        {isLoading ? <Skeleton h={80} /> : (
          <div className="list" style={{ margin: '0 -16px' }}>
            {data?.map((p) => (
              <div key={p.id} className="list-row">
                <KeyRound size={18} />
                <div className="grow">
                  <div className="title">{p.name || '패스키'}</div>
                  <div className="meta">{p.backed_up ? '여러 기기에 동기화됨' : '이 기기에만 있음'} · 등록 {relativeTime(p.created_at)}{p.last_used_at ? ` · 최근 사용 ${relativeTime(p.last_used_at)}` : ''}</div>
                </div>
                <button className="icon-btn sm" onClick={() => setRenaming(p)} aria-label="이름 바꾸기"><Pencil /></button>
                <button className="icon-btn sm" disabled={(data?.length ?? 0) <= 1} aria-label="삭제" onClick={async () => {
                  if (!(await confirm({ title: '패스키를 삭제할까요?', body: '이 패스키로는 더 이상 로그인할 수 없어요.', confirm: '삭제', danger: true }))) return;
                  if (await run(() => del(`/api/security/passkeys/${p.id}`), '삭제했어요.')) refetch();
                }}><Trash2 /></button>
              </div>
            ))}
          </div>
        )}
      </Section>
      <Devices />
      <Section title="내 데이터 받기">
        <a className="btn" href="/api/export.json" download><Download /> 백업 파일 받기</a>
      </Section>
      <Section title="로그아웃">
        <button className="btn" onClick={async () => { await post('/api/auth/logout').catch(() => {}); window.location.href = '/'; }}><LogOut /> 이 기기에서 로그아웃</button>
      </Section>
      {renaming && (
        <Dialog title="패스키 이름" onClose={() => setRenaming(null)} footer={<><button className="btn" onClick={() => setRenaming(null)}>취소</button><button className="btn btn-primary" form="pk-form">저장</button></>}>
          <form id="pk-form" onSubmit={async (e) => { e.preventDefault(); const name = new FormData(e.currentTarget).get('name'); if (await run(() => patch(`/api/security/passkeys/${renaming.id}`, { name }), '저장했어요.')) { refetch(); setRenaming(null); } }}>
            <Field label="이름"><input className="input" name="name" defaultValue={renaming.name} maxLength={40} autoFocus={!isTouch} /></Field>
          </form>
        </Dialog>
      )}
    </>
  );
}

type SessionRow = { id: string; device: string; via: string; loginAt: number | null; current: boolean };

function Devices() {
  const run = useAction();
  const confirm = useConfirm();
  const { data, refetch } = useQuery({ queryKey: ['sessions'], queryFn: () => get<SessionRow[]>('/api/security/sessions') });
  const others = (data ?? []).filter((s) => !s.current).length;
  return (
    <Section title="로그인한 기기" action={
      others > 0 ? (
        <button className="btn btn-sm" onClick={async () => {
          if (!(await confirm({ title: '다른 기기를 모두 로그아웃할까요?', body: '지금 쓰는 기기만 남아요.', confirm: '모두 로그아웃', danger: true }))) return;
          if (await run(() => del('/api/security/sessions'), '다른 기기를 모두 로그아웃했어요.')) refetch();
        }}>다른 기기 모두 로그아웃</button>
      ) : undefined
    }>
      <div className="list" style={{ margin: '0 -16px' }}>
        {data?.map((s) => (
          <div key={s.id} className="list-row">
            <div className="grow">
              <div className="title">{s.device}{s.current ? ' (이 기기)' : ''}</div>
              <div className="meta">{s.via === 'qr' ? 'QR 로그인' : s.via === 'face' ? '얼굴 로그인' : '패스키 로그인'}{s.loginAt ? ` · ${relativeTime(new Date(s.loginAt).toISOString())}` : ''}</div>
            </div>
            {!s.current && (
              <button className="btn btn-sm" onClick={async () => { if (await run(() => del(`/api/security/sessions/${s.id}`), '로그아웃했어요.')) refetch(); }}>로그아웃</button>
            )}
          </div>
        ))}
      </div>
    </Section>
  );
}

/** Turn off menu entries that are not used; the page stays reachable by search. */
function MenuPrefs() {
  const nav = useNav();
  const hidden = useHiddenNav();
  const shown = useShownNav();
  const usage = useQuery({ queryKey: ['me', 'usage'], queryFn: () => get<Record<string, number>>('/api/me/usage'), staleTime: 5 * 60_000 });
  const isOn = (to: string) => !hidden.includes(to) && (!usage.data || CORE_NAV.includes(to) || shown.includes(to) || (usage.data[to] ?? 1) > 0);
  return (
    <section className="panel panel-pad stack" style={{ marginTop: 16 }}>
      <h2>메뉴</h2>
      {nav.map((g) => (
        <div key={g.group} className="menu-prefs">
          <span className="small muted">{g.group}</span>
          <div className="row-wrap">
            {g.items.map((i) => {
              const on = isOn(i.to);
              return (
                <button key={i.to} type="button" className={`chip${on ? ' on' : ''}`} aria-pressed={on} disabled={i.to === '/'}
                  onClick={() => {
                    if (on) { setHiddenNav([...hidden, i.to]); setShownNav(shown.filter((x) => x !== i.to)); }
                    else { setHiddenNav(hidden.filter((x) => x !== i.to)); setShownNav([...shown, i.to]); }
                  }}>
                  {i.label}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}

/** 자세 학습: record what studying and not studying look like from this device's camera. */
function PoseSection() {
  const [rec, setRec] = useState<'study' | 'away' | null>(null);
  const [diag, setDiag] = useState(false);
  const [counts, setCounts] = useState(() => { const p = readPoses(); return { study: p.study.length, away: p.away.length }; });
  const refresh = () => { const p = readPoses(); setCounts({ study: p.study.length, away: p.away.length }); };
  return (
    <>
      <Section title="자세 학습" action={
        <span className="row">
          {(counts.study > 0 || counts.away > 0) && <button className="btn btn-sm" onClick={() => { savePoses({ study: [], away: [] }); refresh(); }}>초기화</button>}
          <button className="btn btn-sm" onClick={() => setDiag(true)}>카메라 진단</button>
          <button className="btn btn-sm" onClick={() => setRec('away')}>딴짓 자세</button>
          <button className="btn btn-sm btn-primary" onClick={() => setRec('study')}>공부 자세</button>
        </span>
      }>
        <p className="small muted num">공부 {counts.study} · 딴짓 {counts.away}</p>
      </Section>
      {rec && <PoseTrain kind={rec} onClose={() => { setRec(null); refresh(); }} />}
      {diag && <WatchDiag onClose={() => setDiag(false)} />}
    </>
  );
}
