import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, CalendarDays, CheckCircle2, ExternalLink, Plus, Printer, Trash2 } from 'lucide-react';
import { del, get, post, patch } from '../lib/api';
import { todayKST, addDays } from '../lib/format';
import { Dialog, Empty, Field, LoadError, Skeleton, useAction, useToast } from '../components/ui';

type Paper = { id:string; title:string; subject:string; grade:number; exam_year:number; exam_month:number; source_url:string; answer_key:number[]; answers:number[]; score:number|null; scheduled_date:string|null; completed_at:string|null; updated_at:string };
const SUBJECTS = ['국어','수학','영어','한국사','통합사회','통합과학','물리학','화학','생명과학','지구과학','사회·문화','생활과 윤리','윤리와 사상','한국지리','세계지리','정치와 법','경제'];
const YEARS = Array.from({length:21},(_,i)=>2026-i);

/** "3 2 5 1", "3,2,5,1" or just "3251" → [3,2,5,1]. */
const parseKey=(t:string)=>{const raw=t.trim();const parts=/^[1-5]+$/.test(raw)?raw.split(''):raw.split(/[^0-9]+/);return parts.filter(Boolean).map(Number).filter(n=>n>=1&&n<=5);};

export default function MockExams() {
  const qc=useQueryClient(), run=useAction(), toast=useToast();
  const {data,isLoading,error,refetch}=useQuery({queryKey:['mock-exams'],queryFn:()=>get<Paper[]>('/api/mock-exams')});
  const [adding,setAdding]=useState(false), [active,setActive]=useState<Paper|null>(null), [tab,setTab]=useState<'planned'|'all'|'wrong'>('planned');
  const [title,setTitle]=useState(''),[subject,setSubject]=useState('수학'),[grade,setGrade]=useState(3),[year,setYear]=useState(2026),[month,setMonth]=useState(0),[url,setUrl]=useState(''),[date,setDate]=useState(todayKST()),[key,setKey]=useState('');
  const [answers,setAnswers]=useState<number[]>([]);
  const [sheet,setSheet]=useState<Paper|null>(null);
  const printSheet=(p:Paper)=>{setSheet(p);setTimeout(()=>{window.print();},150);};
  useEffect(()=>{const done=()=>setSheet(null);window.addEventListener('afterprint',done);return()=>window.removeEventListener('afterprint',done);},[]);
  const [bulk,setBulk]=useState(false),[bGrades,setBGrades]=useState<number[]>([3]),[bYears,setBYears]=useState<number[]>([2025,2024,2023]),[bMonths,setBMonths]=useState<number[]>([3,6,9]),[bSubjects,setBSubjects]=useState<string[]>(['국어','수학','영어']),[editKey,setEditKey]=useState('');
  const toggle=<T,>(set:(f:(o:T[])=>T[])=>void,v:T)=>set(o=>o.includes(v)?o.filter(x=>x!==v):[...o,v]);
  async function createBulk(e:FormEvent){e.preventDefault();const r=await run(()=>post<{added:number;skipped:number}>('/api/mock-exams/bulk',{grades:bGrades,years:bYears,months:bMonths,subjects:bSubjects}));if(r){setBulk(false);qc.invalidateQueries({queryKey:['mock-exams']});toast(`${r.added}개 등록했어요${r.skipped?` (이미 있는 ${r.skipped}개는 건너뜀)`:''}.`);}}
  const [weekdays,setWeekdays]=useState<number[]>([1,2,3,4,5]);
  const [perDay,setPerDay]=useState(1);
  const [rangeEnd,setRangeEnd]=useState(addDays(todayKST(),30));
  const papers=data??[];
  const filtered=useMemo(()=>papers.filter(p=>tab==='planned'?!p.completed_at:tab==='wrong'?p.completed_at&&p.score!==null&&p.score<100:true),[papers,tab]);
  const stats={total:papers.length,done:papers.filter(p=>p.completed_at).length,wrong:papers.filter(p=>p.completed_at&&p.score!==null&&p.score<100).length};
  async function autoSchedule(){const pending=papers.filter(p=>!p.scheduled_date&&!p.completed_at);if(!pending.length){toast('자동 배정할 시험이 없어요.');return;}let day=todayKST(),slot=0;const assignments:{id:string;scheduled_date:string}[]=[];while(day<=rangeEnd&&assignments.length<pending.length){const weekday=new Date(day+'T12:00:00+09:00').getDay();if(weekdays.includes(weekday)){for(let n=0;n<perDay&&assignments.length<pending.length;n++){assignments.push({id:pending[assignments.length].id,scheduled_date:day});}}day=addDays(day,1);slot++;if(slot>400)break;}if(!assignments.length){toast('선택한 기간과 요일을 확인해 주세요.','error');return;}for(const item of assignments){await run(()=>patch('/api/mock-exams/'+item.id,{scheduled_date:item.scheduled_date}));}await qc.invalidateQueries({queryKey:['mock-exams']});toast(assignments.length+'개 시험을 날짜에 자동 배정했어요.');}
  async function create(e:FormEvent){e.preventDefault(); const answer_key=parseKey(key); const r=await run(()=>post<Paper>('/api/mock-exams',{title,subject,grade,exam_year:year,exam_month:month,source_url:url,answer_key,scheduled_date:date})); if(r){setAdding(false);setTitle('');setUrl('');setKey('');qc.invalidateQueries({queryKey:['mock-exams']});}}
  async function gradePaper(){if(!active)return;const score=active.answer_key.length?Math.round(active.answer_key.reduce((n,a,i)=>n+(answers[i]===a?1:0),0)/active.answer_key.length*100):null;const r=await run(()=>patch<Paper>(`/api/mock-exams/${active.id}`,{answers,score,completed_at:new Date().toISOString()} as any),'채점 결과를 저장했어요.');if(r){await qc.invalidateQueries({queryKey:['mock-exams']});setActive(null);}}
  return <div className="page mock-page">
    <div className="page-head"><div><h1>실전 모의고사</h1><p>기출을 풀고, OMR 답안을 기록해 채점과 오답을 관리해요.</p></div><div className="row-wrap"><button className="btn" onClick={()=>setBulk(true)}><CalendarDays/> 기출 한 번에 등록</button><button className="btn btn-primary" onClick={()=>setAdding(true)}><Plus/> 시험 추가</button></div></div>
    <section className="panel panel-pad stack mock-archive">
      <div className="between">
        <div><h2>기출문제 전체 아카이브</h2><p className="small muted">2015~2026년 · 고1·고2·고3 · 전 과목 · 시행 월별 검색</p></div>
        <span className="small muted">공식 자료 연결</span>
      </div>
      <div className="mock-archive-links">
        <a className="btn" href="https://www.ebsi.co.kr/ebs/xip/xipc/previousPaperList.ebs?targetCd=D100" target="_blank" rel="noreferrer">고1 기출 전체 보기 <ExternalLink size={15}/></a>
        <a className="btn" href="https://www.ebsi.co.kr/ebs/xip/xipc/previousPaperList.ebs?targetCd=D200" target="_blank" rel="noreferrer">고2 기출 전체 보기 <ExternalLink size={15}/></a>
        <a className="btn" href="https://www.ebsi.co.kr/ebs/xip/xipc/previousPaperList.ebs?targetCd=D300" target="_blank" rel="noreferrer">고3 기출 전체 보기 <ExternalLink size={15}/></a>
      </div>
      
    </section>
    <section className="panel panel-pad stack mock-planner"><div><h2>풀이 일정 자동 배정</h2></div><div className="row-wrap mock-weekdays">{[1,2,3,4,5,6,0].map(d=><button type="button" key={d} className={weekdays.includes(d)?"btn btn-sm btn-primary":"btn btn-sm"} onClick={()=>setWeekdays(old=>old.includes(d)?old.filter(x=>x!==d):[...old,d])}>{["일","월","화","수","목","금","토"][d]}</button>)}</div><div className="row-wrap"><Field label="하루 시험 수"><select className="select" value={perDay} onChange={e=>setPerDay(Number(e.target.value))}><option value={1}>1개</option><option value={2}>2개</option><option value={3}>3개</option></select></Field><Field label="배정 종료일"><input className="input" type="date" value={rangeEnd} min={todayKST()} onChange={e=>setRangeEnd(e.target.value)}/></Field><button className="btn btn-primary" disabled={!weekdays.length||!papers.some(p=>!p.scheduled_date&&!p.completed_at)} onClick={autoSchedule}><CalendarDays/> 자동 배정</button></div></section><div className="mock-stats"><div><b>{stats.total}</b><span>등록 시험</span></div><div><b>{stats.done}</b><span>풀이 완료</span></div><div><b>{stats.wrong}</b><span>오답 발생</span></div></div>
    <div className="mock-actions"><button className={tab==='planned'?'on':''} onClick={()=>setTab('planned')}>풀 예정</button><button className={tab==='all'?'on':''} onClick={()=>setTab('all')}>전체</button><button className={tab==='wrong'?'on':''} onClick={()=>setTab('wrong')}>오답 복습</button></div>
    {isLoading?<Skeleton h={180}/>:error?<LoadError error={error} onRetry={()=>void refetch()}/>:filtered.length===0?<Empty icon={<BookOpen/>} title="등록된 모의고사가 없어요">기출 시험지 링크를 등록하거나 직접 시험을 추가해 시작해 보세요.</Empty>:<div className="mock-list">{filtered.map(p=><article className="mock-paper" key={p.id}><div className="grow"><div className="mock-meta"><span className="mock-tag">{p.subject||'과목 미지정'}</span> 고{p.grade} · {p.exam_year}년 {p.exam_month?`${p.exam_month}월`:''}{p.scheduled_date? ` · ${p.scheduled_date}`:''}</div><h3>{p.title}</h3><div className="mock-meta">{p.completed_at?<b className={`mock-score ${(p.score??0)>=90?'hi':''}`}>{p.score==null?'미채점':`${p.score}점`}</b>:'아직 풀지 않음'}</div></div><div className="row-wrap">{p.source_url&&<a className="btn btn-sm" href={p.source_url} target="_blank" rel="noreferrer"><ExternalLink/> 시험지</a>}<button className="btn btn-sm" onClick={()=>printSheet(p)}><Printer/> OMR 출력</button><button className="btn btn-sm btn-primary" onClick={()=>{setActive(p);setAnswers(p.answers?.length?p.answers:Array(p.answer_key?.length||30).fill(0));}}>OMR 채점</button><button className="icon-btn sm" aria-label="삭제" onClick={async()=>{if(await run(()=>del(`/api/mock-exams/${p.id}`),'삭제했어요.'))qc.invalidateQueries({queryKey:['mock-exams']});}}><Trash2/></button></div></article>)}</div>}
    {bulk&&<Dialog title="기출 한 번에 등록" onClose={()=>setBulk(false)}><form className="stack" onSubmit={createBulk}>
      <Field label="학년"><div className="chips">{[1,2,3].map(g=><button type="button" key={g} className={bGrades.includes(g)?'chip on':'chip'} onClick={()=>{toggle(setBGrades,g);}}>고{g}</button>)}</div></Field>
      <Field label="연도"><div className="chips">{YEARS.slice(0,12).map(y=><button type="button" key={y} className={bYears.includes(y)?'chip on':'chip'} onClick={()=>toggle(setBYears,y)}>{y}</button>)}</div></Field>
      <Field label="월"><div className="chips">{[3,4,6,7,9,10,11].map(m=><button type="button" key={m} className={bMonths.includes(m)?'chip on':'chip'} onClick={()=>toggle(setBMonths,m)}>{m}월</button>)}</div></Field>
      <Field label="과목"><div className="chips">{SUBJECTS.slice(0,8).map(x=><button type="button" key={x} className={bSubjects.includes(x)?'chip on':'chip'} onClick={()=>toggle(setBSubjects,x)}>{x}</button>)}</div></Field>
      <button className="btn btn-primary" disabled={!bGrades.length||!bYears.length||!bMonths.length||!bSubjects.length}><Plus/> 등록</button>
    </form></Dialog>}
    {adding&&<Dialog title="모의고사 추가" onClose={()=>setAdding(false)}><form className="stack" onSubmit={create}>
      <Field label="시험 이름"><input className="input" value={title} onChange={e=>setTitle(e.target.value)} placeholder="2026년 6월 고3 전국연합학력평가" required/></Field>
      <div className="grid-2"><Field label="학년"><select className="select" value={grade} onChange={e=>setGrade(Number(e.target.value))}>{[1,2,3].map(n=><option value={n} key={n}>고{n}</option>)}</select></Field><Field label="과목"><select className="select" value={subject} onChange={e=>setSubject(e.target.value)}>{SUBJECTS.map(s=><option key={s}>{s}</option>)}</select></Field></div>
      <div className="grid-2"><Field label="시험 연도"><select className="select" value={year} onChange={e=>setYear(Number(e.target.value))}>{YEARS.map(y=><option key={y}>{y}</option>)}</select></Field><Field label="월"><select className="select" value={month} onChange={e=>setMonth(Number(e.target.value))}><option value={0}>기타</option>{[3,4,6,7,9,10,11].map(m=><option key={m} value={m}>{m}월</option>)}</select></Field></div>
      <Field label="시험지 링크 (선택)"><input className="input" type="url" value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://…"/></Field>
      <Field label="정답 키 (선택 · 쉼표로 구분)"><input className="input" value={key} onChange={e=>setKey(e.target.value)} placeholder="3, 2, 5, 1, 4…"/></Field>
      <Field label="풀이 예정일"><input className="input" type="date" value={date} onChange={e=>setDate(e.target.value)}/></Field>
      <button className="btn btn-primary"><Plus/> 등록</button>
      
    </form></Dialog>}
    {active&&<Dialog title={active.title} size="wide" onClose={()=>setActive(null)}><div className="stack"><div className="between"><p className="muted small">{active.subject} · 정답을 선택하고 채점하세요.</p>{active.source_url&&<a className="btn btn-sm" href={active.source_url} target="_blank" rel="noreferrer"><ExternalLink/> 시험지 열기</a>}</div><div className="omr-grid">{answers.map((v,i)=><div className="omr-row" key={i}><b>{i+1}</b>{[1,2,3,4,5].map(n=><button key={n} className={v===n?'chosen':''} onClick={()=>setAnswers(old=>old.map((x,j)=>j===i?n:x))}>{n}</button>)}</div>)}</div><div className="row-wrap omr-key"><input className="input" value={editKey} onChange={e=>setEditKey(e.target.value)} placeholder={active.answer_key.length?`정답 ${active.answer_key.join(' ')}`:'정답을 붙여넣기 (예: 3 2 5 1 4 또는 32514)'}/><button className="btn" disabled={!parseKey(editKey).length} onClick={async()=>{const k=parseKey(editKey);const r=await run(()=>patch<Paper>(`/api/mock-exams/${active.id}`,{answer_key:k} as any),'정답을 저장했어요.');if(r){setActive(r);setAnswers(old=>Array.from({length:k.length},(_,i)=>old[i]??0));setEditKey('');qc.invalidateQueries({queryKey:['mock-exams']});}}}>정답 저장</button></div><div className="row-wrap"><button className="btn" onClick={()=>printSheet(active)}><Printer/> OMR 출력</button><button className="btn btn-primary" onClick={gradePaper}><CheckCircle2/> 채점 결과 저장</button></div></div></Dialog>}
{sheet&&(()=>{
    const math=sheet.subject==='수학';
    const n=sheet.answer_key?.length||({'국어':45,'영어':45,'수학':30,'한국사':20} as Record<string,number>)[sheet.subject]||20;
    const objN=math?Math.min(21,n):n;
    const cols=math?3:Math.ceil(objN/15);
    const per=Math.ceil(objN/cols);
    const digits=[0,1,2,3,4,5,6,7,8,9];
    const Bub=({v}:{v:number|string})=><i>{v}</i>;
    return <div className="omr-print">
      <div className="omr-mark tl"/><div className="omr-mark tr"/><div className="omr-mark bl"/><div className="omr-mark br"/>
      <div className="omr-title"><b>{sheet.exam_year}학년도 {sheet.exam_month?`${sheet.exam_month}월 `:''}{sheet.grade===3&&sheet.exam_month===11?'대학수학능력시험':'전국연합학력평가'}</b><span>답안지</span><em>{sheet.subject||'과목'} 영역</em></div>
      <div className="omr-top">
        <div className="omr-box omr-name"><span>성 명</span><div/></div>
        <div className="omr-box omr-no"><span>수 험 번 호</span><div className="omr-digits">{Array.from({length:8},(_,c)=><div key={c}>{digits.map(d=><Bub key={d} v={d}/>)}</div>)}</div></div>
        <div className="omr-box omr-birth"><span>생 년 월 일</span><div className="omr-digits">{Array.from({length:4},(_,c)=><div key={c}>{digits.slice(0,c%2===0?(c===0?2:4):10).map(d=><Bub key={d} v={d}/>)}</div>)}</div></div>
        <div className="omr-box omr-sel"><span>선 택 과 목</span><div className="omr-sel-list">{['화법과 작문','언어와 매체','확률과 통계','미적분','기하'].map(x=><p key={x}><i/>{x}</p>)}</div></div>
      </div>
      <div className="omr-ans"><div className="omr-ans-title">{math?'객 관 식':'답 안 란'}</div>
        <div className="omr-ans-cols" style={{gridTemplateColumns:`repeat(${cols},1fr)`}}>{Array.from({length:cols},(_,c)=><div key={c}>{Array.from({length:Math.min(per,objN-c*per)},(_,r)=>{const q=c*per+r+1;return <div className="omr-q" key={q}><b>{q}</b>{[1,2,3,4,5].map(v=><Bub key={v} v={v}/>)}</div>;})}</div>)}</div>
      </div>
      {math&&n>21&&<div className="omr-ans"><div className="omr-ans-title">단 답 형</div>
        <div className="omr-short">{Array.from({length:n-21},(_,k)=><div className="omr-sq" key={k}><b>{22+k}</b>{['백','십','일'].map(u=><div key={u}><span>{u}</span>{digits.map(d=><Bub key={d} v={d}/>)}</div>)}</div>)}</div>
      </div>}
      <p className="omr-note">① 답안지는 컴퓨터용 사인펜으로 보기와 같이 바르게 표기해야 합니다. 바른 표기 ● 틀린 표기 ◐ ◔ ✓</p>
    </div>;})()}
  </div>;
}
