import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, NotebookPen, ScanLine, Camera, CalendarDays, CheckCircle2, ExternalLink, ListFilter, Plus, Printer, Trash2 } from 'lucide-react';
import { del, get, post, patch } from '../lib/api';
import { todayKST, addDays } from '../lib/format';
import { mockLimit } from '../lib/mockLimits';
import { OmrSheet, type OmrLabel } from '../components/OmrSheet';
import { OmrCamera } from '../components/OmrCamera';
import { QuestionView } from '../components/QuestionView';
import { measureLayout, readCard, toAnswers } from '../lib/omrScan';
import { scanAnswerPhoto } from '../lib/suneungScan';
import { Dialog, Empty, Field, LoadError, Skeleton, useAction, useToast } from '../components/ui';
import { DateInput } from '../components/DateTimeInput';
import { publishAnimation } from '../lib/animations';

type Paper = { id:string; title:string; subject:string; grade:number; exam_year:number; exam_month:number; source_url:string; answer_url?:string; paper_object?:string; omr_object?:string; key_object?:string; key_table?:{type:string;columns:{x:number;map:Record<string,number>}[]}[]|null; key_type?:string; key_elective?:number; material_id?:string|null; material_code?:string|null; answer_key:number[]; answers:number[]; score:number|null; scheduled_date:string|null; completed_at:string|null; started_at?:string|null; updated_at:string };
const SUBJECTS = ['국어','수학','영어','한국사','통합사회','통합과학','물리학','화학','생명과학','지구과학','사회·문화','생활과 윤리','윤리와 사상','한국지리','세계지리','정치와 법','경제'];
const YEARS = Array.from({length:21},(_,i)=>2026-i);

/** "3 2 5 1", "3,2,5,1" or just "3251" → [3,2,5,1]. */
/**
 * Answers written any way: "35124 21534", "3,5,1,2", "①③②", "1. ③ 2. ⑤" or "1번 3". Runs of 1-5 are split digit by digit;
 * numbered pairs are placed by their number, so a skipped question stays empty (0).
 */
const parseKey=(t:string)=>{
  const raw=t.replace(/[①-⑤]/g,c=>` ${'①②③④⑤'.indexOf(c)+1} `).trim();
  if(!raw)return [] as number[];
  const pairs=[...raw.matchAll(/(\d{1,3})\s*[.)번:]\s*(\d{1,3})/g)];
  if(pairs.length>=5){const out:number[]=[];for(const m of pairs){const n=Number(m[1]);if(n>=1&&n<=100)out[n-1]=Number(m[2]);}return Array.from(out,v=>v??0);}
  return raw.split(/[\s,/|]+/).filter(Boolean).flatMap(w=>/^[1-5]+$/.test(w)?w.split('').map(Number):/^\d{1,3}$/.test(w)?[Number(w)]:[]);
};
const CIRC=['','①','②','③','④','⑤'];
/** Questions on a 수능형 answer sheet by subject (when no key says otherwise). */
const sheetCount=(subject:string)=>/탐구|사회|과학|한국사|물리|화학|생명|지구|윤리|지리|역사|경제|정치|사회문화/.test(subject)?20:/수학/.test(subject)?30:45;
/** Answers as "1.3 2.5 …" so a blank question keeps its place. */
const answersText=(a:number[])=>a.map((v,i)=>v>0?`${i+1}.${v}`:'').filter(Boolean).join(' ');

const isStandalone=()=>{try{return (navigator as any).standalone===true||window.matchMedia('(display-mode: standalone)').matches;}catch{return false;}};
/** From the home-screen app, printing goes through Safari (the app itself can't print). */
function openOutside(url:string,win?:Window|null){const abs=new URL(url,window.location.origin).href;if(isStandalone()){window.location.href=abs.replace(/^https:/,'x-safari-https:');return;}if(win)win.location.href=abs;else window.open(abs,'_blank');}
const ELECTIVES:Record<string,string[]>={국어:['화법과 작문','언어와 매체'],수학:['확률과 통계','미적분','기하']};
const electiveCount=(t:Paper['key_table'])=>{const cols=t?.[0]?.columns??[];const first=cols.map(c=>Math.min(...Object.keys(c.map).map(Number)));return first.filter((f,i)=>first.some((g,j)=>j!==i&&g===f)).length;};

const AREAS:Record<string,string[]>={'사회탐구':['생활과 윤리','윤리와 사상','한국지리','세계지리','동아시아사','세계사','경제','정치와 법','사회·문화'],'과학탐구':['물리학Ⅰ','화학Ⅰ','생명과학Ⅰ','지구과학Ⅰ','물리학Ⅱ','화학Ⅱ','생명과학Ⅱ','지구과학Ⅱ'],'직업탐구':['성공적인 직업생활','농업 기초 기술','공업 일반','상업 경제','수산·해운 산업 기초','인간 발달'],'제2외국어':['독일어Ⅰ','프랑스어Ⅰ','스페인어Ⅰ','중국어Ⅰ','일본어Ⅰ','러시아어Ⅰ','아랍어Ⅰ','베트남어Ⅰ','한문Ⅰ']};
const AREA_LIST=['국어','수학','영어','한국사',...Object.keys(AREAS),'기타'];
const areaOf=(s:string)=>AREA_LIST.includes(s)&&s!=='기타'?s:Object.keys(AREAS).find(k=>AREAS[k].includes(s))??'기타';
const kindOf=(t:string)=>t.startsWith('오답 노트')?'오답 노트':t.includes('수능')?'수능':t.includes('모의평가')?'모의평가':'학력평가';
const STATES:[string,string][]=[['planned','풀 예정'],['done','푼 시험'],['wrong','오답 있음']];
export default function MockExams() {
  const qc=useQueryClient(), run=useAction(), toast=useToast();
  const {data,isLoading,error,refetch}=useQuery({queryKey:['mock-exams'],queryFn:()=>get<Paper[]>('/api/mock-exams')});
  const [adding,setAdding]=useState(false), [active,setActive]=useState<Paper|null>(null);
  const [fOpen,setFOpen]=useState(false),[fState,setFState]=useState<string[]>([]),[fKind,setFKind]=useState<string[]>([]),[fArea,setFArea]=useState<string[]>([]),[fYear,setFYear]=useState<number[]>([]),[fGrade,setFGrade]=useState<number[]>([]),[wipe,setWipe]=useState(false);
  const [note,setNote]=useState(false),[nSubj,setNSubj]=useState<string[]>([]),[nGrade,setNGrade]=useState<number[]>([]),[nShow,setNShow]=useState(10),[revealed,setRevealed]=useState<Record<string,boolean>>({}),[noteOut,setNoteOut]=useState<{url?:string;count?:number;error?:string;busy?:boolean}|null>(null);
  const {data:wrong}=useQuery({queryKey:['mock-wrong'],queryFn:()=>get<{id:string;title:string;subject:string;grade:number;q:number;answer:number;mine:number;hasPaper:boolean}[]>('/api/mock-exams/wrong'),enabled:note});
  async function makeNoteExam(){setNoteOut({busy:true});try{const r=await post<{made:number}>('/api/mock-exams/wrong-note/exam',{subjects:nSubj,grades:nGrade});setNoteOut(null);setNote(false);setFKind(['오답 노트']);setFState([]);setFArea([]);setFYear([]);setFGrade([]);await qc.invalidateQueries({queryKey:['mock-exams']});toast(`오답 노트 시험지 ${r.made}개를 만들었어요. 출력을 누르면 시험지와 OMR이 같이 나와요.`);}catch(e){setNoteOut({error:(e as Error).message});}}
  async function makeNote(){setNoteOut({busy:true});try{const r=await post<{url:string;count:number}>('/api/mock-exams/wrong-note',{subjects:nSubj,grades:nGrade});setNoteOut({url:r.url,count:r.count});}catch(e){setNoteOut({error:(e as Error).message});}}
  const [limit,setLimit]=useState<number|''>(''),[mine,setMine]=useState(''),[keyBusy,setKeyBusy]=useState(false),[more,setMore]=useState(false),[sheetBusy,setSheetBusy]=useState(false),[sheetNote,setSheetNote]=useState('');
  const [title,setTitle]=useState(''),[subject,setSubject]=useState('수학'),[grade,setGrade]=useState(3),[year,setYear]=useState(2026),[month,setMonth]=useState(0),[url,setUrl]=useState(''),[date,setDate]=useState(todayKST()),[key,setKey]=useState('');
  const [answers,setAnswers]=useState<number[]>([]),[examDeadline,setExamDeadline]=useState<number|null>(null),[examRemaining,setExamRemaining]=useState<number|null>(null);
  const [kYears,setKYears]=useState<number[]>([2026,2025,2024]),[kBusy,setKBusy]=useState(false);
  async function importKice(){setKBusy(true);const r=await run(()=>post<{added:number;total:number;done:number;running:boolean}>('/api/mock-exams/import-kice',{years:kYears}));setKBusy(false);if(r){setBulk(false);qc.invalidateQueries({queryKey:['mock-exams']});setJob({total:r.total,done:r.done,running:r.running});toast(`${r.added}개 등록했어요. 시험지와 정답표를 저장하는 중이에요.`);}}
  
  const [job,setJob]=useState<{total:number;done:number;running:boolean}|null>(null);
  const [photo,setPhoto]=useState<{src:string;note:string}|null>(null);
  useEffect(()=>{if(!job?.running)return;const t=setInterval(async()=>{const s=await get<{total:number;done:number;running:boolean}>('/api/mock-exams/import-kice/status').catch(()=>null);if(s){setJob(s);qc.invalidateQueries({queryKey:['mock-exams']});}},2500);return()=>clearInterval(t);},[job?.running,qc]);
  useEffect(()=>{void (async()=>{await new Promise(r=>setTimeout(r,1200));const s=await get<{total:number;done:number;running:boolean}>('/api/mock-exams/import-kice/status').catch(()=>null);if(s?.running)setJob(s);})();},[]);
  const [prep,setPrep]=useState<{p:Paper;url?:string;code?:string;hasPaper?:boolean;error?:string}|null>(null);
  const [render,setRender]=useState<{p:Paper;qr:OmrLabel}|null>(null);
  /** 출력: the browser draws the answer card, the server joins paper + QR + card into one PDF and files the paper in 자료함. */
  async function printPaper(p:Paper){
    setPrep({p});
    try{
      const r=await post<{url:string;code:string;label:string;startUrl:string;hasPaper:boolean}>(`/api/mock-exams/${p.id}/print`,{});
      setRender({p,qr:{url:r.startUrl,code:r.code,title:p.title}});
      await new Promise(res=>setTimeout(res,800));
      const node=document.querySelector<HTMLElement>('.omr-render .omr-sheet');
      if(!node)throw new Error('답안지를 그리지 못했어요.');
      const {toPng}=await import('html-to-image');
      const png=await toPng(node,{pixelRatio:2.1,backgroundColor:'#ffffff',style:{boxShadow:'none',margin:'0'}});
      setRender(null);
      await post(`/api/mock-exams/${p.id}/omr-image`,{png});
      qc.invalidateQueries({queryKey:['mock-exams']});qc.invalidateQueries({queryKey:['materials']});
      setPrep({p,url:r.url,code:r.code,hasPaper:r.hasPaper});
    }catch(e){setRender(null);setPrep({p,error:(e as Error)?.message||'출력 파일을 만들지 못했어요.'});}
  }
  const printSheet=(p:Paper)=>{void printPaper(p);};
  const [bulk,setBulk]=useState(false),[bGrades,setBGrades]=useState<number[]>([3]),[bYears,setBYears]=useState<number[]>([2025,2024,2023]),[bMonths,setBMonths]=useState<number[]>([3,6,9]),[bSubjects,setBSubjects]=useState<string[]>(['국어','수학','영어']),[editKey,setEditKey]=useState('');
  const toggle=<T,>(set:(f:(o:T[])=>T[])=>void,v:T)=>set(o=>o.includes(v)?o.filter(x=>x!==v):[...o,v]);
  async function createBulk(e:FormEvent){e.preventDefault();const r=await run(()=>post<{added:number;skipped:number}>('/api/mock-exams/bulk',{grades:bGrades,years:bYears,months:bMonths,subjects:bSubjects}));if(r){setBulk(false);qc.invalidateQueries({queryKey:['mock-exams']});toast(`${r.added}개 등록했어요${r.skipped?` (이미 있는 ${r.skipped}개는 건너뜀)`:''}.`);}}
  const [weekdays,setWeekdays]=useState<number[]>([1,2,3,4,5]);
  const [perDay,setPerDay]=useState(1);
  const [rangeEnd,setRangeEnd]=useState(addDays(todayKST(),30));
  const papers=data??[];
  useEffect(()=>{const id=new URLSearchParams(window.location.search).get('grade');if(!id||!data)return;const p=data.find(x=>x.id===id);if(!p)return;window.history.replaceState(null,'',window.location.pathname);void (async()=>{try{const sitting=await post<Paper & {duration_minutes:number}>('/api/mock-exams/'+p.id+'/start',{});setActive(sitting);setAnswers(sitting.answers?.length?sitting.answers:Array(sitting.answer_key?.length||30).fill(0));setCam(true);if(sitting.started_at&&sitting.duration_minutes>0)setExamDeadline(new Date(sitting.started_at).getTime()+sitting.duration_minutes*60_000);else setExamDeadline(null);}catch(e){toast((e as Error).message,'error');}})();},[data]); // eslint-disable-line react-hooks/exhaustive-deps
  const isWrong=(p:Paper)=>!!p.completed_at&&p.score!==null&&p.score<100;
  const pickYears=useMemo(()=>[...new Set(papers.map(p=>p.exam_year))].sort((a,b)=>b-a),[papers]);
  const pickGrades=useMemo(()=>[...new Set(papers.map(p=>p.grade))].sort((a,b)=>a-b),[papers]);
  const filtered=useMemo(()=>papers.filter(p=>(!fState.length||fState.some(k=>k==='planned'?!p.completed_at:k==='done'?!!p.completed_at:isWrong(p)))&&(!fKind.length||fKind.includes(kindOf(p.title)))&&(!fArea.length||fArea.includes(areaOf(p.subject)))&&(!fYear.length||fYear.includes(p.exam_year))&&(!fGrade.length||fGrade.includes(p.grade))),[papers,fState,fKind,fArea,fYear,fGrade]);
  const fCount=fState.length+fKind.length+fArea.length+fYear.length+fGrade.length;
  async function wipeAll(){await run(()=>del('/api/mock-exams'));setWipe(false);qc.invalidateQueries({queryKey:['mock-exams']});toast('시험지를 모두 지웠어요.');}
  const stats={total:papers.length,done:papers.filter(p=>p.completed_at).length,wrong:papers.filter(p=>p.completed_at&&p.score!==null&&p.score<100).length};
  async function autoSchedule(){const pending=papers.filter(p=>!p.scheduled_date&&!p.completed_at);if(!pending.length){toast('자동 배정할 시험이 없어요.');return;}let day=todayKST(),slot=0;const assignments:{id:string;scheduled_date:string}[]=[];while(day<=rangeEnd&&assignments.length<pending.length){const weekday=new Date(day+'T12:00:00+09:00').getDay();if(weekdays.includes(weekday)){for(let n=0;n<perDay&&assignments.length<pending.length;n++){assignments.push({id:pending[assignments.length].id,scheduled_date:day});}}day=addDays(day,1);slot++;if(slot>400)break;}if(!assignments.length){toast('선택한 기간과 요일을 확인해 주세요.','error');return;}for(const item of assignments){await run(()=>patch('/api/mock-exams/'+item.id,{scheduled_date:item.scheduled_date}));}await qc.invalidateQueries({queryKey:['mock-exams']});toast(assignments.length+'개 시험을 날짜에 자동 배정했어요.');}
  async function create(e:FormEvent){
    e.preventDefault();
    const answer_key=parseKey(key), answers=parseKey(mine).slice(0,answer_key.length||100);
    const r=await run(()=>post<Paper>('/api/mock-exams',{title,subject,grade,exam_year:year,exam_month:month,source_url:url,answer_key,answers,scheduled_date:date,time_limit_minutes:limit||null}));
    if(!r)return;
    // Answers already marked on paper: graded at once, like handing the sheet in.
    if(answer_key.length&&answers.some(a=>a)){
      const keyed=answer_key.filter(a=>a).length;
      const score=keyed?Math.round(answer_key.reduce((n,a,i)=>n+(a&&answers[i]===a?1:0),0)/keyed*100):null;
      const g=await run(()=>patch<Paper>(`/api/mock-exams/${r.id}`,{answers,score,completed_at:new Date().toISOString()}),score!==null?`${score}점이에요.`:undefined);
      if(g)setActive(g);
    }
    setAdding(false);setTitle('');setUrl('');setKey('');setMine('');setLimit('');
    qc.invalidateQueries({queryKey:['mock-exams']});
  }
  async function mineFromPhoto(f:File){
    setSheetBusy(true);setSheetNote('');
    try{
      const total=parseKey(key).length||sheetCount(subject);
      const r=await scanAnswerPhoto(f,total);
      if('error' in r){setSheetNote(r.error);return;}
      setMine(answersText(r.answers));
      const blank=r.answers.map((a,i)=>a===0?i+1:0).filter(Boolean),two=r.answers.map((a,i)=>a<0?i+1:0).filter(Boolean);
      setSheetNote(`${r.found}/${total}문항${blank.length?` · 빈 문항 ${blank.join(', ')}`:''}${two.length?` · 두 곳 ${two.join(', ')}`:''}`);
    }catch{setSheetNote('사진을 읽지 못했어요');}finally{setSheetBusy(false);}
  }
  async function keyFromPdf(f:File){
    if(f.size>8*1024*1024){toast('PDF는 8MB까지 올릴 수 있어요.');return;}
    setKeyBusy(true);
    try{const buf=new Uint8Array(await f.arrayBuffer());let bin='';for(let i=0;i<buf.length;i+=0x8000)bin+=String.fromCharCode(...buf.subarray(i,i+0x8000));
      const r=await post<{answers:number[]}>('/api/mock-exams/key-from-pdf',{data:btoa(bin)});setKey(r.answers.join(''));}
    catch(err){toast((err as Error).message);}finally{setKeyBusy(false);}
  }
  const [cam,setCam]=useState(false);
  const layoutRef=useRef<ReturnType<typeof measureLayout>|null>(null);
  const getLayout=()=>{if(layoutRef.current)return layoutRef.current;const holder=document.querySelector<HTMLElement>('.omr-sheet.measure');if(!holder)return null;layoutRef.current=measureLayout(holder);return layoutRef.current;};
  function openCam(){layoutRef.current=null;setCam(true);}
  function applyScan(res:Extract<Awaited<ReturnType<typeof readCard>>,{ok:true}>){
    if(!active)return;
    const {answers:got,doubled}=toAnswers(res.marks);
    const n=active.answer_key.length||Math.max(0,...Object.keys(got).map(Number));
    setAnswers(Array.from({length:n},(_,i)=>got[i+1]??0));
    const blank=Array.from({length:n},(_,i)=>i+1).filter(q=>!got[q]);
    setPhoto({src:res.preview,note:`${n-blank.length}문항을 읽었어요.${blank.length?` 비어 있는 문항: ${blank.join(', ')}번.`:''}${doubled.length?` 두 곳에 칠한 문항: ${doubled.join(', ')}번.`:''} 틀리게 읽힌 건 아래에서 고쳐 주세요.`});
  }
  async function scanPhoto(file:File){
    if(!active)return;setPhoto({src:'',note:'읽는 중…'});
    const holder=document.querySelector<HTMLElement>('.omr-sheet.measure');
    if(!holder){setPhoto({src:'',note:'답안지 모양을 불러오지 못했어요.'});return;}
    const res=await readCard(file,measureLayout(holder)).catch(()=>null);
    if(res&&res.ok){applyScan(res);return;}
    // not this site's sheet: read it as a 수능형 answer sheet
    const total=active.answer_key.length||sheetCount(active.subject);
    const s2=await scanAnswerPhoto(file,total).catch(()=>({error:'사진을 읽지 못했어요. 다시 찍어 주세요.'}));
    if('error' in s2){setPhoto({src:'',note:res&&!res.ok?res.reason:s2.error});return;}
    setAnswers(s2.answers.map(a=>a>0?a:0));
    const blank=s2.answers.map((a,i)=>a===0?i+1:0).filter(Boolean),two=s2.answers.map((a,i)=>a<0?i+1:0).filter(Boolean);
    setPhoto({src:URL.createObjectURL(file),note:`${s2.found}문항을 읽었어요.${blank.length?` 비어 있는 문항: ${blank.join(', ')}번.`:''}${two.length?` 두 곳에 칠한 문항: ${two.join(', ')}번.`:''} 틀리게 읽힌 건 아래에서 고쳐 주세요.`});
  }
  async function pickKey(type:string,elective:number){if(!active)return;const r=await run(()=>post<Paper>(`/api/mock-exams/${active.id}/key`,{key_type:type,key_elective:elective}));if(r){setActive(r);qc.invalidateQueries({queryKey:['mock-exams']});}}
  async function gradePaper(){if(!active)return;const keyed=active.answer_key.filter(a=>a).length;const score=keyed?Math.round(active.answer_key.reduce((n,a,i)=>n+(a&&answers[i]===a?1:0),0)/keyed*100):null;const r=await run(()=>patch<Paper>(`/api/mock-exams/${active.id}`,{answers,score,completed_at:new Date().toISOString()} as any),'채점 결과를 저장했어요.');if(r){publishAnimation(active.title,'submit');if(active.material_id){try{const act=await get<{id:string;material_id:string}|null>('/api/materials/active');if(act&&act.material_id===active.material_id)await post(`/api/materials/sessions/${act.id}/finish`,{done:true});}catch{/* the sitting may already be finished */}}await qc.invalidateQueries({queryKey:['mock-exams']});setActive(null);setPhoto(null);setExamDeadline(null);setExamRemaining(null);}}
  const expiryHandled=useRef(false);
  useEffect(()=>{if(!examDeadline||!active||active.completed_at)return;expiryHandled.current=false;const tick=()=>{const left=Math.max(0,Math.ceil((examDeadline-Date.now())/1000));setExamRemaining(left);if(left===0&&!expiryHandled.current){expiryHandled.current=true;setCam(true);}};tick();const t=setInterval(tick,250);return()=>clearInterval(t);},[examDeadline,active?.id]); 
  return <div className="page mock-page">
    <div className="page-head"><div><h1>실전 모의고사</h1></div><div className="row-wrap"><button className="btn" onClick={()=>setBulk(true)}><CalendarDays/> 기출 한 번에 등록</button><button className="btn btn-primary" onClick={()=>setAdding(true)}><Plus/> 시험 추가</button></div></div>
    <section className="panel panel-pad stack mock-archive">
      <h2>기출문제 아카이브</h2>
      <div className="mock-archive-links">
        <a className="btn" href="https://www.ebsi.co.kr/ebs/xip/xipc/previousPaperList.ebs?targetCd=D100" target="_blank" rel="noreferrer">고1 기출 전체 보기 <ExternalLink size={15}/></a>
        <a className="btn" href="https://www.ebsi.co.kr/ebs/xip/xipc/previousPaperList.ebs?targetCd=D200" target="_blank" rel="noreferrer">고2 기출 전체 보기 <ExternalLink size={15}/></a>
        <a className="btn" href="https://www.ebsi.co.kr/ebs/xip/xipc/previousPaperList.ebs?targetCd=D300" target="_blank" rel="noreferrer">고3 기출 전체 보기 <ExternalLink size={15}/></a>
      </div>
      
    </section>
    <section className="panel panel-pad stack mock-planner"><div><h2>풀이 일정 자동 배정</h2></div><div className="row-wrap mock-weekdays">{[1,2,3,4,5,6,0].map(d=><button type="button" key={d} className={weekdays.includes(d)?"btn btn-sm btn-primary":"btn btn-sm"} onClick={()=>setWeekdays(old=>old.includes(d)?old.filter(x=>x!==d):[...old,d])}>{["일","월","화","수","목","금","토"][d]}</button>)}</div><div className="row-wrap"><Field label="하루 시험 수"><select className="select" value={perDay} onChange={e=>setPerDay(Number(e.target.value))}><option value={1}>1개</option><option value={2}>2개</option><option value={3}>3개</option></select></Field><Field label="배정 종료일"><DateInput className="input" value={rangeEnd} min={todayKST()} onChange={e=>setRangeEnd(e.target.value)}/></Field><button className="btn btn-primary" disabled={!weekdays.length||!papers.some(p=>!p.scheduled_date&&!p.completed_at)} onClick={autoSchedule}><CalendarDays/> 자동 배정</button></div></section><div className="mock-stats"><div><b>{stats.total}</b><span>등록 시험</span></div><div><b>{stats.done}</b><span>풀이 완료</span></div><div><b>{stats.wrong}</b><span>오답 발생</span></div></div>
    <div className="mock-actions"><button className={fCount?'on':''} onClick={()=>setFOpen(true)}><ListFilter size={15}/> 분류{fCount?` ${fCount}`:''}</button>{fCount>0&&<button onClick={()=>{setFState([]);setFKind([]);setFArea([]);setFYear([]);setFGrade([]);}}>모두 보기</button>}<button onClick={()=>{setNote(true);setNoteOut(null);}}><NotebookPen size={15}/> 오답 노트</button><span className="muted small">{filtered.length}개</span>{papers.length>0&&<button className="danger-text" onClick={()=>setWipe(true)}><Trash2 size={15}/> 전체 삭제</button>}</div>
    {note&&<Dialog title="오답 노트" size="wide" onClose={()=>setNote(false)}><div className="stack">{(()=>{const w=(wrong??[]).filter(x=>x.hasPaper);const subj=[...new Set(w.map(x=>x.subject))];const pick=w.filter(x=>(!nSubj.length||nSubj.includes(x.subject))&&(!nGrade.length||nGrade.includes(x.grade)));return !wrong?<Skeleton h={80}/>:!w.length?<p className="small muted">오답이 없어요.</p>:<>
      <div className="note-filters"><div className="chips">{[1,2,3].filter(g=>w.some(x=>x.grade===g)).map(g=><button type="button" key={g} className={nGrade.includes(g)?'chip on':'chip'} onClick={()=>toggle(setNGrade,g)}>고{g} <small>{w.filter(x=>x.grade===g).length}</small></button>)}</div><div className="chips">{subj.map(k=><button type="button" key={k} className={nSubj.includes(k)?'chip on':'chip'} onClick={()=>toggle(setNSubj,k)}>{k} <small>{w.filter(x=>x.subject===k).length}</small></button>)}</div></div>
      <div className="note-list">{pick.slice(0,nShow).map(x=><article className="note-card" key={`${x.id}-${x.q}`}><header><span className="mock-tag">{x.subject}</span><b>{x.title.replace(` ${x.subject}`,'')} {x.q}번</b><button type="button" className="note-reveal" onClick={()=>setRevealed(o=>({...o,[`${x.id}-${x.q}`]:!o[`${x.id}-${x.q}`]}))}>{revealed[`${x.id}-${x.q}`]?<>정답 <em>{x.answer}</em> · 내 답 {x.mine||'-'}</>:'정답 보기'}</button></header><QuestionView src={`/api/mock-exams/${x.id}/question/${x.q}`}/></article>)}</div>
      {pick.length>nShow&&<button type="button" className="btn" onClick={()=>setNShow(n=>n+10)}>{pick.length-nShow}문항 더 보기</button>}
      <div className="note-foot">{noteOut?.error&&<p className="danger-text small">{noteOut.error}</p>}<button type="button" className="btn btn-primary" disabled={!pick.length||noteOut?.busy} onClick={()=>void makeNoteExam()}><Printer/> {noteOut?.busy?'만드는 중…':`${pick.length}문항을 OMR 시험지로 만들기`}</button>{noteOut?.url?<a className="btn" href={isStandalone()?new URL(noteOut.url,window.location.origin).href.replace(/^https:/,'x-safari-https:'):noteOut.url} target={isStandalone()?undefined:'_blank'} rel="noreferrer">정답 포함 PDF 열기</a>:<button type="button" className="btn" disabled={!pick.length||noteOut?.busy} onClick={()=>void makeNote()}>정답 포함 PDF</button>}</div>
    </>;})()}</div></Dialog>}
    {fOpen&&<Dialog title="분류" onClose={()=>setFOpen(false)}><div className="stack"><Field label="상태"><div className="chips">{STATES.map(([k,l])=><button type="button" key={k} className={fState.includes(k)?'chip on':'chip'} onClick={()=>toggle(setFState,k)}>{l}</button>)}</div></Field><Field label="시험"><div className="chips">{['수능','모의평가','학력평가','오답 노트'].map(k=><button type="button" key={k} className={fKind.includes(k)?'chip on':'chip'} onClick={()=>toggle(setFKind,k)}>{k}</button>)}</div></Field><Field label="영역"><div className="chips">{AREA_LIST.map(k=><button type="button" key={k} className={fArea.includes(k)?'chip on':'chip'} onClick={()=>toggle(setFArea,k)}>{k}</button>)}</div></Field>{pickGrades.length>0&&<Field label="학년"><div className="chips">{pickGrades.map(g=><button type="button" key={g} className={fGrade.includes(g)?'chip on':'chip'} onClick={()=>toggle(setFGrade,g)}>고{g}</button>)}</div></Field>}{pickYears.length>0&&<Field label="연도"><div className="chips">{pickYears.map(y=><button type="button" key={y} className={fYear.includes(y)?'chip on':'chip'} onClick={()=>toggle(setFYear,y)}>{y}</button>)}</div></Field>}<button type="button" className="btn btn-primary" onClick={()=>setFOpen(false)}>{filtered.length}개 보기</button></div></Dialog>}
    {wipe&&<Dialog title="전체 삭제" onClose={()=>setWipe(false)}><div className="stack"><p>등록한 시험지 {papers.length}개와 저장된 파일, 채점 기록이 모두 사라져요.</p><div className="row-wrap"><button type="button" className="btn" onClick={()=>setWipe(false)}>취소</button><button type="button" className="btn btn-danger" onClick={()=>void wipeAll()}>모두 삭제</button></div></div></Dialog>}
    {isLoading?<Skeleton h={180}/>:error?<LoadError error={error} onRetry={()=>void refetch()}/>:filtered.length===0?<Empty icon={<BookOpen/>} title={papers.length?"조건에 맞는 시험지가 없어요":"등록된 모의고사가 없어요"}>{papers.length?"분류를 바꿔 보세요.":"기출 한 번에 등록으로 시작해 보세요."}</Empty>:<div className="mock-list">{filtered.map(p=><article className="mock-paper" key={p.id}><div className="grow"><div className="mock-meta"><span className="mock-tag">{p.subject||'과목 미지정'}</span><span className="mock-tag mock-time">{mockLimit(p.subject,p)}분</span> 고{p.grade} · {p.exam_year}년 {p.exam_month?`${p.exam_month}월`:''}{p.scheduled_date? ` · ${p.scheduled_date}`:''}</div><h3>{p.title}</h3><div className="mock-meta">{p.completed_at?<b className={`mock-score ${(p.score??0)>=90?'hi':''}`}>{p.score==null?'미채점':`${p.score}점`}</b>:'아직 풀지 않음'}</div></div><div className="row-wrap"><button className="btn btn-sm" onClick={()=>printSheet(p)}><Printer/> 출력</button>{p.answer_url&&<button className="btn btn-sm" onClick={async()=>{if(p.key_object){const l=await run(()=>post<{url:string}>(`/api/mock-exams/${p.id}/link/key`,{}));if(l)openOutside(l.url);}else window.open(p.answer_url,'_blank');}}><ExternalLink/> 정답표</button>}<button className="btn btn-sm btn-primary" onClick={()=>{setActive(p);setPhoto(null);setAnswers(p.answers?.length?p.answers:Array(p.answer_key?.length||30).fill(0));openCam();}}>OMR 채점</button><button className="icon-btn sm" aria-label="삭제" onClick={async()=>{if(await run(()=>del(`/api/mock-exams/${p.id}`),'삭제했어요.'))qc.invalidateQueries({queryKey:['mock-exams']});}}><Trash2/></button></div></article>)}</div>}
    {bulk&&<Dialog title="기출 한 번에 등록" onClose={()=>setBulk(false)}><div className="stack"><Field label="수능·모의평가 (평가원 원본 링크 자동 연결)"><div className="chips">{YEARS.slice(0,10).map(y=><button type="button" key={y} className={kYears.includes(y)?'chip on':'chip'} onClick={()=>toggle(setKYears,y)}>{y+1}학년도</button>)}</div></Field><button type="button" className="btn btn-primary" disabled={!kYears.length||kBusy} onClick={importKice}>{kBusy?'평가원에서 읽는 중…':'수능·모평 한 번에 등록'}</button></div><hr className="om-hr"/><form className="stack" onSubmit={createBulk}>
      <Field label="학년"><div className="chips">{[1,2,3].map(g=><button type="button" key={g} className={bGrades.includes(g)?'chip on':'chip'} onClick={()=>{toggle(setBGrades,g);}}>고{g}</button>)}</div></Field>
      <Field label="연도"><div className="chips">{YEARS.slice(0,12).map(y=><button type="button" key={y} className={bYears.includes(y)?'chip on':'chip'} onClick={()=>toggle(setBYears,y)}>{y}</button>)}</div></Field>
      <Field label="월"><div className="chips">{[3,4,6,7,9,10,11].map(m=><button type="button" key={m} className={bMonths.includes(m)?'chip on':'chip'} onClick={()=>toggle(setBMonths,m)}>{m}월</button>)}</div></Field>
      <Field label="과목"><div className="chips">{SUBJECTS.slice(0,8).map(x=><button type="button" key={x} className={bSubjects.includes(x)?'chip on':'chip'} onClick={()=>toggle(setBSubjects,x)}>{x}</button>)}</div></Field>
      <button className="btn btn-primary" disabled={!bGrades.length||!bYears.length||!bMonths.length||!bSubjects.length}><Plus/> 등록</button>
    </form></Dialog>}
    {adding&&<Dialog title="모의고사 추가" onClose={()=>setAdding(false)}><form className="stack" onSubmit={create}>
      <Field label="시험 이름"><input className="input" value={title} onChange={e=>setTitle(e.target.value)} placeholder="이감 국어 예비평가 1차" required/></Field>
      <div className="grid-2"><Field label="과목"><select className="select" value={subject} onChange={e=>setSubject(e.target.value)}>{SUBJECTS.map(s=><option key={s}>{s}</option>)}</select></Field>
        <Field label="시험 시간(분)"><input className="input" type="number" inputMode="numeric" min={1} max={600} value={limit} placeholder={String(mockLimit(subject))} onChange={e=>setLimit(e.target.value?Math.max(1,Math.min(600,Number(e.target.value))):'')}/></Field></div>
      <Field label="정답"><textarea className="input mock-key" rows={3} value={key} onChange={e=>setKey(e.target.value)} placeholder="35124 21534 …" spellCheck={false}/></Field>
      {(()=>{const k=parseKey(key);return k.length?<p className="mock-key__seen"><b>{k.length}문항</b> {k.slice(0,10).map(n=>CIRC[n]??n).join(' ')}{k.length>10?' …':''}</p>:null;})()}
      <label className={`btn btn-sm mock-key__pdf${keyBusy?' is-busy':''}`}><input type="file" accept="application/pdf,.pdf" hidden onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void keyFromPdf(f);}}/>정답 PDF 올리기</label>
      <Field label="내가 마킹한 답 (종이에 풀었으면)"><textarea className="input mock-key" rows={2} value={mine} onChange={e=>setMine(e.target.value)} placeholder="비워 두면 사이트 OMR로 풀어요" spellCheck={false}/></Field>
      <div className="mock-sheet"><label className={`btn btn-sm${sheetBusy?' is-busy':''}`}><input type="file" accept="image/*" hidden onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void mineFromPhoto(f);}}/><Camera/> {sheetBusy?'읽는 중':'답안지 사진으로 읽기'}</label>{sheetNote&&<span className="mock-sheet__note">{sheetNote}</span>}</div>
      <Field label="풀이 예정일"><DateInput className="input" value={date} onChange={e=>setDate(e.target.value)}/></Field>
      <button type="button" className="link-btn" onClick={()=>setMore(!more)}>{more?'기출 정보 접기':'기출 정보 (학년·연도·월·링크)'}</button>
      {more&&<>
        <div className="grid-2"><Field label="학년"><select className="select" value={grade} onChange={e=>setGrade(Number(e.target.value))}>{[1,2,3].map(n=><option value={n} key={n}>고{n}</option>)}</select></Field><Field label="시험 연도"><select className="select" value={year} onChange={e=>setYear(Number(e.target.value))}>{YEARS.map(y=><option key={y}>{y}</option>)}</select></Field></div>
        <div className="grid-2"><Field label="월"><select className="select" value={month} onChange={e=>setMonth(Number(e.target.value))}><option value={0}>기타</option>{[3,4,6,7,9,10,11].map(m=><option key={m} value={m}>{m}월</option>)}</select></Field><Field label="시험지 링크"><input className="input" type="url" value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://…"/></Field></div>
      </>}
      <button className="btn btn-primary"><Plus/> {parseKey(key).length&&parseKey(mine).some(a=>a)?'등록하고 채점':'등록'}</button>
    </form></Dialog>}
    {active&&<Dialog title={active.title} size="wide" onClose={()=>setActive(null)}><div className="stack">{examRemaining!==null&&<div className={`mock-countdown${examRemaining<=300?' urgent':''}`} role="timer"><span>남은 시험 시간</span><strong>{String(Math.floor(examRemaining/3600)).padStart(2,'0')}:{String(Math.floor(examRemaining%3600/60)).padStart(2,'0')}:{String(examRemaining%60).padStart(2,'0')}</strong><small>다른 기기에서도 같은 시작 시각으로 계산돼요. 시간이 끝나면 OMR 답안지를 스캔해 제출해요.</small></div>}<div className="grade-top"><button type="button" className="btn btn-primary grade-cam" onClick={openCam}><ScanLine/> 카메라로 OMR 스캔</button><label className="btn"><Camera/> 사진<input type="file" accept="image/*" capture="environment" hidden onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void scanPhoto(f);}}/></label></div>{photo&&<div className="omr-photo">{photo.src&&<img src={photo.src} alt="읽은 답안지"/>}<p className="small">{photo.note}</p></div>}{active.key_table&&<div className="row-wrap grade-opts"><select className="select" value={active.key_type||'홀수'} onChange={e=>void pickKey(e.target.value,active.key_elective||0)}><option>홀수</option><option>짝수</option></select>{electiveCount(active.key_table)>1&&<select className="select" value={active.key_elective||0} onChange={e=>void pickKey(active.key_type||'홀수',Number(e.target.value))}>{Array.from({length:electiveCount(active.key_table)},(_,i)=><option key={i} value={i}>{ELECTIVES[active.subject]?.[i]??`선택 ${i+1}`}</option>)}</select>}</div>}{(()=>{const key=active.answer_key;const right=answers.filter((v,i)=>key[i]&&v===key[i]).length;const keyed=key.filter(a=>a).length;return <>{keyed>0&&answers.some(v=>v)&&<div className="gs-sum"><span>맞음 <b>{right}</b> / {keyed}</span><span>예상 <b>{Math.round(right/keyed*100)}</b>점</span><span className="muted small">배점 없이 맞은 비율</span></div>}{answers.some(v=>v)?<div className="gres">{answers.map((v,i)=>{const st=key[i]?(v===key[i]?'right':'wrong'):'';return <span className={`gres-c ${st}`} key={i}><b>{i+1}</b><i>{v||'·'}</i>{st==='wrong'&&<em>{key[i]}</em>}</span>;})}</div>:<div className="gres-empty"><ScanLine/><p>답안지를 카메라로 비추면 바로 채점돼요.</p></div>}</>;})()}<OmrSheet measure subject={active.subject} year={active.exam_year} month={active.exam_month} grade={active.grade} qr={{url:'x',code:'x',title:''}}/><details className="grade-key"><summary>정답 직접 입력</summary><div className="row-wrap omr-key"><input className="input" value={editKey} onChange={e=>setEditKey(e.target.value)} placeholder={active.answer_key.length?`정답 ${active.answer_key.join(' ')}`:'정답을 붙여넣기'}/><button className="btn" disabled={!parseKey(editKey).length} onClick={async()=>{const k=parseKey(editKey);const r=await run(()=>patch<Paper>(`/api/mock-exams/${active.id}`,{answer_key:k} as any),'정답을 저장했어요.');if(r){setActive(r);setAnswers(old=>Array.from({length:k.length},(_,i)=>old[i]??0));setEditKey('');qc.invalidateQueries({queryKey:['mock-exams']});}}}>정답 저장</button></div></details><div className="row-wrap grade-foot"><button className="btn" onClick={()=>printSheet(active)}><Printer/> OMR 출력</button><button className="btn btn-primary" onClick={gradePaper}><CheckCircle2/> 채점 결과 저장</button></div></div></Dialog>}
{cam&&active&&<OmrCamera getLayout={getLayout} onClose={()=>setCam(false)} onResult={(r)=>{setCam(false);applyScan(r);}}/>}{render&&<div className="omr-render"><OmrSheet show subject={render.p.subject} year={render.p.exam_year} month={render.p.exam_month} grade={render.p.grade} qr={render.qr}/></div>}{prep&&<Dialog title="출력" onClose={()=>setPrep(null)}><div className="stack"><p className="small"><b>{prep.p.title}</b></p>{prep.error?<p className="danger-text small">{prep.error}</p>:!prep.url?<p className="small muted">시험지와 답안지를 한 파일로 만드는 중이에요…</p>:<><p className="small">{prep.hasPaper?'시험지(첫 장 오른쪽 위 바코드) → 마지막 장 OMR 답안지(QR 포함) 순서예요.':'이 시험은 시험지 파일이 없어서 OMR 답안지와 QR만 들어 있어요.'} 자료함에도 넣었어요 ({prep.code}).</p><a className="btn btn-primary" href={isStandalone()?new URL(prep.url,window.location.origin).href.replace(/^https:/,'x-safari-https:'):prep.url} target={isStandalone()?undefined:'_blank'} rel="noreferrer"><Printer/> 열어서 인쇄하기</a></>}</div></Dialog>}{job&&job.running&&<div className="mock-job" role="status">시험지·정답표 저장 중 {job.done}/{job.total}</div>}
  </div>;
}
