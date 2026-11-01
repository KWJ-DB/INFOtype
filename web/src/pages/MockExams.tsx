import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, CalendarDays, CheckCircle2, ExternalLink, Plus, Printer, Trash2 } from 'lucide-react';
import { del, get, post, patch } from '../lib/api';
import { todayKST, addDays } from '../lib/format';
import { Dialog, Empty, Field, LoadError, Skeleton, useAction, useToast } from '../components/ui';

type Paper = { id:string; title:string; subject:string; grade:number; exam_year:number; exam_month:number; source_url:string; answer_key:number[]; answers:number[]; score:number|null; scheduled_date:string|null; completed_at:string|null; updated_at:string };
const SUBJECTS = ['국어','수학','영어','한국사','통합사회','통합과학','물리학','화학','생명과학','지구과학','사회·문화','생활과 윤리','윤리와 사상','한국지리','세계지리','정치와 법','경제'];
const YEARS = Array.from({length:21},(_,i)=>2026-i);

export default function MockExams() {
  const qc=useQueryClient(), run=useAction(), toast=useToast();
  const {data,isLoading,error,refetch}=useQuery({queryKey:['mock-exams'],queryFn:()=>get<Paper[]>('/api/mock-exams')});
  const [adding,setAdding]=useState(false), [active,setActive]=useState<Paper|null>(null), [tab,setTab]=useState<'planned'|'all'|'wrong'>('planned');
  const [title,setTitle]=useState(''),[subject,setSubject]=useState('수학'),[grade,setGrade]=useState(3),[year,setYear]=useState(2026),[month,setMonth]=useState(0),[url,setUrl]=useState(''),[date,setDate]=useState(todayKST()),[key,setKey]=useState('');
  const [answers,setAnswers]=useState<number[]>([]);
  const papers=data??[];
  const filtered=useMemo(()=>papers.filter(p=>tab==='planned'?!p.completed_at:tab==='wrong'?p.completed_at&&p.score!==null&&p.score<100:true),[papers,tab]);
  const stats={total:papers.length,done:papers.filter(p=>p.completed_at).length,wrong:papers.filter(p=>p.completed_at&&p.score!==null&&p.score<100).length};
  async function create(e:React.FormEvent){e.preventDefault(); const answer_key=key.split(/[ ,.-]+/).filter(Boolean).map(Number).filter(n=>n>=1&&n<=5); const r=await run(()=>post<Paper>('/api/mock-exams',{title,subject,grade,exam_year:year,exam_month:month,source_url:url,answer_key,scheduled_date:date})); if(r){setAdding(false);setTitle('');setUrl('');setKey('');qc.invalidateQueries({queryKey:['mock-exams']});}}
  async function gradePaper(){if(!active)return;const score=active.answer_key.length?Math.round(active.answer_key.reduce((n,a,i)=>n+(answers[i]===a?1:0),0)/active.answer_key.length*100):null;const r=await run(()=>patch<Paper>(`/api/mock-exams/${active.id}`,{answers,score,completed_at:new Date().toISOString()} as any),'채점 결과를 저장했어요.');if(r){await qc.invalidateQueries({queryKey:['mock-exams']});setActive(null);}}
  return <div className="page mock-page">
    <div className="page-head"><div><h1>실전 모의고사</h1><p>기출을 풀고, OMR 답안을 기록해 채점과 오답을 관리해요.</p></div><button className="btn btn-primary" onClick={()=>setAdding(true)}><Plus/> 시험 추가</button></div>
    <div className="mock-stats"><div><b>{stats.total}</b><span>등록 시험</span></div><div><b>{stats.done}</b><span>풀이 완료</span></div><div><b>{stats.wrong}</b><span>오답 발생</span></div></div>
    <div className="mock-actions"><button className={tab==='planned'?'on':''} onClick={()=>setTab('planned')}>풀 예정</button><button className={tab==='all'?'on':''} onClick={()=>setTab('all')}>전체</button><button className={tab==='wrong'?'on':''} onClick={()=>setTab('wrong')}>오답 복습</button></div>
    {isLoading?<Skeleton h={180}/>:error?<LoadError error={error} onRetry={()=>void refetch()}/>:filtered.length===0?<Empty icon={<BookOpen/>} title="등록된 모의고사가 없어요">기출 시험지 링크를 등록하거나 직접 시험을 추가해 시작해 보세요.</Empty>:<div className="mock-list">{filtered.map(p=><article className="mock-paper" key={p.id}><div className="grow"><div className="mock-meta">{p.grade}학년 · {p.exam_year}년 {p.exam_month||'연도별'} · {p.subject||'과목 미지정'}{p.scheduled_date? ` · ${p.scheduled_date}`:''}</div><h3>{p.title}</h3><div className="mock-meta">{p.completed_at?`채점 ${p.score??'미채점'}점 · ${p.answers?.length??0}문항 답안`:'아직 풀지 않음'}</div></div><div className="row-wrap">{p.source_url&&<a className="btn btn-sm" href={p.source_url} target="_blank" rel="noreferrer"><ExternalLink/> 시험지</a>}<button className="btn btn-sm btn-primary" onClick={()=>{setActive(p);setAnswers(p.answers?.length?p.answers:Array(p.answer_key?.length||30).fill(0));}}>OMR 채점</button><button className="icon-btn sm" aria-label="삭제" onClick={async()=>{if(await run(()=>del(`/api/mock-exams/${p.id}`),'삭제했어요.'))qc.invalidateQueries({queryKey:['mock-exams']});}}><Trash2/></button></div></article>)}</div>}
    {adding&&<Dialog title="모의고사 추가" onClose={()=>setAdding(false)}><form className="stack" onSubmit={create}>
      <Field label="시험 이름"><input className="input" value={title} onChange={e=>setTitle(e.target.value)} placeholder="2026년 6월 고3 전국연합학력평가" required/></Field>
      <div className="grid-2"><Field label="학년"><select className="select" value={grade} onChange={e=>setGrade(Number(e.target.value))}>{[1,2,3].map(n=><option value={n} key={n}>고{n}</option>)}</select></Field><Field label="과목"><select className="select" value={subject} onChange={e=>setSubject(e.target.value)}>{SUBJECTS.map(s=><option key={s}>{s}</option>)}</select></Field></div>
      <div className="grid-2"><Field label="시험 연도"><select className="select" value={year} onChange={e=>setYear(Number(e.target.value))}>{YEARS.map(y=><option key={y}>{y}</option>)}</select></Field><Field label="월"><select className="select" value={month} onChange={e=>setMonth(Number(e.target.value))}><option value={0}>기타</option>{[3,4,6,7,9,10,11].map(m=><option key={m} value={m}>{m}월</option>)}</select></Field></div>
      <Field label="시험지 링크 (선택)"><input className="input" type="url" value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://…"/></Field>
      <Field label="정답 키 (선택 · 쉼표로 구분)"><input className="input" value={key} onChange={e=>setKey(e.target.value)} placeholder="3, 2, 5, 1, 4…"/></Field>
      <Field label="풀이 예정일"><input className="input" type="date" value={date} onChange={e=>setDate(e.target.value)}/></Field>
      <button className="btn btn-primary"><Plus/> 등록</button>
      <p className="tiny muted">기출 PDF는 공식 제공처에서 열어 주세요. 저작권이 있는 시험지 파일을 무단 복제해 저장하지 않아요.</p>
    </form></Dialog>}
    {active&&<Dialog title={active.title} size="wide" onClose={()=>setActive(null)}><div className="stack"><div className="between"><p className="muted small">{active.subject} · 정답을 선택하고 채점하세요.</p>{active.source_url&&<a className="btn btn-sm" href={active.source_url} target="_blank" rel="noreferrer"><ExternalLink/> 시험지 열기</a>}</div><div className="omr-grid">{answers.map((v,i)=><div className="omr-row" key={i}><b>{i+1}</b>{[1,2,3,4,5].map(n=><button key={n} className={v===n?'chosen':''} onClick={()=>setAnswers(old=>old.map((x,j)=>j===i?n:x))}>{n}</button>)}</div>)}</div>{active.answer_key.length===0&&<p className="small muted">정답 키가 등록되지 않아 자동 점수 계산은 할 수 없어요. 추가 시 정답 키를 입력해 주세요.</p>}<div className="row-wrap"><button className="btn" onClick={()=>window.print()}><Printer/> 인쇄</button><button className="btn btn-primary" onClick={gradePaper}><CheckCircle2/> 채점 결과 저장</button></div></div></Dialog>}
  </div>;
}
