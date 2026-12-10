// @ts-check
import { fromMinutes } from './dates.js';

const DAY_START = 9 * 60;
const DAY_END = 24 * 60;
const FOCUS_MINUTES = 50;

/** Inclusive KST date window. */
/** @returns {{from:string,to:string,valid:boolean,reason:string}} */
export function homeworkWindow(inputDate, academyDate, explicitDueDate = '') {
  if (!inputDate) return { from: '', to: '', valid: false, reason: '숙제 입력 날짜 필요' };
  const from = shiftDate(inputDate, 1);
  const academyLimit = academyDate ? shiftDate(academyDate, -1) : '';
  const to = academyLimit && explicitDueDate
    ? (explicitDueDate < academyLimit ? explicitDueDate : academyLimit)
    : (academyLimit || explicitDueDate || '');
  if (!to) return { from, to: '', valid: false, reason: '연결된 학원 일정 또는 직접 지정한 마감일 필요' };
  return from <= to ? { from, to, valid: true, reason: '' } : { from, to, valid: false, reason: '숙제 등록일과 마감일 사이에 배정 가능한 날짜가 없음' };
}
function shiftDate(date, days) {
  const d = new Date(date + 'T12:00:00+09:00'); d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function minutes(time) { const [h,m]=time.split(':').map(Number); return h*60+m; }

/**
 * Greenlamp 집중관리반 entry policy.
 * Standard entry is allowed in the :50-:00 break; the 입실 예외 시간 (설정, default
 * 10:00-10:20 and 16:00-16:20) also let one in. Academy-to-campus travel allowance is 15 min.
 */
export function greenLampEntryPlan(date, academyEnd, travelMinutes = 15, exceptions = [['10:00', '10:20'], ['16:00', '16:20']]) {
  if (!date || !academyEnd) return null;
  const [hh, mm] = String(academyEnd).slice(0, 5).split(':').map(Number);
  if (!Number.isInteger(hh) || !Number.isInteger(mm)) return null;
  const end = hh * 60 + mm;
  const arrival = end + Math.max(0, Number(travelMinutes) || 15);
  const dayOffset = Math.floor(arrival / 1440);
  const at = arrival % 1440;
  const arrivalDate = dayOffset ? shiftDate(date, dayOffset) : date;
  const format = n => fromMinutes(n % 1440);
  const inBreak = at % 60 >= 50;
  // 입실 예외 시간 (설정, default 10:00–10:20 · 16:00–16:20)
  const inException = exceptions.some(([a, b]) => { const s = Number(a.slice(0, 2)) * 60 + Number(a.slice(3, 5)), e = Number(b.slice(0, 2)) * 60 + Number(b.slice(3, 5)); return at >= s && at <= e; });
  if (inBreak || inException) {
    return { date: arrivalDate, arrivalTime: format(at), entryTime: format(at), location: 'reading_room', prepDate: null,
      reason: inException ? '학원 종료 후 15분 이동 · 집중관리반 입실 예외시간' : '학원 종료 후 15분 이동 · 정규 쉬는 시간 입실' };
  }
  const nextBreak = Math.floor(at / 60) * 60 + 50;
  const wait = nextBreak > at ? nextBreak - at : 60 - (at % 60) + 50;
  if (wait <= 10) {
    return { date: arrivalDate, arrivalTime: format(at), entryTime: format(at), location: 'lounge', prepDate: null,
      reason: '정규 입실까지 10분 이내 · 기다리지 않고 라운지에서 배정된 공부 진행' };
  }
  return { date: arrivalDate, arrivalTime: format(at), entryTime: format(at), location: 'green_square',
    prepDate: shiftDate(arrivalDate, -1), reason: '입실 가능 시간과 맞지 않아 그린스퀘어 이용 · 사물함 책 전날 준비' };
}
/**
 * Decide whether a usable break before an academy is long enough for Green Square.
 * A break strictly longer than 15 minutes is used for Green Square; exactly
 * 15 minutes or less means leave for the academy immediately.
 */
export function academyBeforeClassPlan(date, academyStart, previousBusyEnd, travelMinutes = 0, squareThresholdMinutes = 15) {
  if (!date || !academyStart) return null;
  const start = minutes(String(academyStart).slice(0, 5));
  if (!Number.isFinite(start)) return null;
  const departure = Math.max(0, start - Math.max(0, Number(travelMinutes) || 0));
  const previousEndMinute = typeof previousBusyEnd === 'string'
    ? minutes(previousBusyEnd.slice(0, 5))
    : (Number(previousBusyEnd) || 0);
  const priorEnd = Math.max(0, Math.min(start, Number.isFinite(previousEndMinute) ? previousEndMinute : 0));
  const breakMinutes = Math.max(0, start - priorEnd);
  const location = breakMinutes > Math.max(0, Number(squareThresholdMinutes) || 15) ? 'green_square' : 'academy_travel';
  return {
    date, academyStart: fromMinutes(start),
    departureTime: fromMinutes(location === 'green_square' ? departure : start),
    breakStart: fromMinutes(priorEnd), breakMinutes, location,
    reason: location === 'green_square'
      ? `학원 이동 전 쉬는 시간 ${breakMinutes}분 · 15분 초과라 그린스퀘어 공부`
      : `학원 이동 전 쉬는 시간 ${breakMinutes}분 · 15분 이하라 바로 학원 이동`
  };
}
function dateRange(from,to) { const out=[]; for(let d=from;d<=to;d=shiftDate(d,1))out.push(d); return out; }
function overlap(a,b,c,d) { return a<d&&c<b; }
function normalizeKind(value, title = '') {
  const raw=(String(value??'normal')+' '+String(title??'')).toLowerCase().replace(/[\s_-]/g,'');
  if(/listening|listen|듣기/.test(raw))return 'listening';
  if(/mae3bi|매3비|매3/.test(raw))return 'mae3bi';
  if(/vocabulary|vocab|단어|어휘/.test(raw))return 'vocabulary';
  return 'normal';
}

/**
 * @param {Array<{id:string,title?:string,kind?:string,subject?:string,pairKey?:string,homework?:boolean,inputDate?:string,academyDate?:string,availableFrom?:string,dueDate?:string,durationMinutes?:number,estimatedMinutes?:number,explicitMinutes?:number,priority?:number,focusByDateHour?:Record<string,number>,focusByHour?:Record<number,number>,urgencyScore?:number,subjectPriority?:number,manualDate?:string,keepDate?:boolean}>} tasks
 * @param {{from:string,to:string,now?:{date:string,time:string},periodCount?:number,periods?:Array<{start:string,end?:string,focusEnd?:string,label?:string}>,allowBreakContinuation?:boolean,focusByDateHour?:Record<string,Record<number,number>>,focusByHour?:Record<number,number>,busy?:Record<string,{start:string,end:string,title?:string}[]>,dailyMaxMinutes?:number,studyMinutesByDate?:Record<string,number>,entryStarts?:Array<{date:string,time:string}>,afterByDate?:Record<string,number>,blockedForFlexible?:Record<string,Array<{start:string,end:string}> >}} options
 */
export function assignPlanningTasks(tasks, options) {
  const from=options.from,to=options.to;
  // The current planner contract has 15 numbered study periods. The actual
  // café clock intervals remain explicit and can be reconfigured separately.
  const defaultPeriodStarts=['09:00','10:00','11:00','12:00','13:00','14:00','15:00','16:00','17:00','18:00','19:00','20:00','21:00','22:00','23:00'];
  const periodCount=Math.max(1,Math.min(15,options.periodCount??15));
  const defaultPeriods=defaultPeriodStarts.slice(0,periodCount).map(start=>({start:minutes(start),end:minutes(start)+FOCUS_MINUTES,label:''}));
  const periods=(options.periods?.length?options.periods.map(p=>({start:minutes(p.start),end:minutes(p.focusEnd??p.end??fromMinutes(minutes(p.start)+FOCUS_MINUTES)),label:p.label??''})):defaultPeriods);
  const periodStarts=periods.map(p=>p.start);
  const candidatePeriods=[...periods,...(options.entryStarts??[]).map(x=>({start:minutes(x.time),end:minutes(x.time)+FOCUS_MINUTES,label:'입실 가능 시각'}))].filter((p,i,a)=>a.findIndex(x=>x.start===p.start)===i).sort((a,b)=>a.start-b.start);
  const candidateStarts=candidatePeriods.map(p=>p.start);
  const windows={},unplaced=[],placements=[],occupied={};
  const dailyMax=Math.max(180,Math.min(600,Number(options.dailyMaxMinutes)||480));
  const studyMinutes={...(options.studyMinutesByDate??{})};
  for(const d of dateRange(from,to))studyMinutes[d]=Math.max(0,Number(studyMinutes[d])||0);
  for(const d of dateRange(from,to))occupied[d]=(options.busy?.[d]??[]).map(x=>({s:minutes(x.start),e:minutes(x.end),title:x.title??'기존 일정',kind:'existing'}));
  // Never assign work to a period that has already elapsed today.
  if(options.now?.date&&options.now.time&&options.now.date>=from&&options.now.date<=to){
    const elapsed=minutes(options.now.time);
    if(elapsed>0)occupied[options.now.date].push({s:0,e:elapsed,title:'이미 지난 시간',kind:'elapsed'});
  }
  const valid=[];
  for(const t of tasks){
    const base=t.homework?homeworkWindow(t.inputDate??from,t.academyDate,t.dueDate):{from:t.availableFrom??from,to:t.dueDate??to,valid:true,reason:''};
    let w=base;
    if(base.valid&&base.from&&base.to){
      const earliest=t.availableFrom??base.from,latest=t.dueDate??base.to;
      w={...base,from:base.from>earliest?base.from:earliest,to:base.to<latest?base.to:latest};
    }
    if(w.valid&&w.from&&w.to&&w.from>w.to){w.valid=false;w.reason='숙제 입력일·학원 수업일·사용자 지정 마감일 사이에 배정 가능한 날짜가 없음';}
    windows[t.id]=w;
    if(!w.valid)unplaced.push({taskId:t.id,reason:w.reason});else valid.push(t);
  }
  const duration=t=>Math.max(1,Math.min(1440,Number(t.explicitMinutes)>0?Number(t.explicitMinutes):Number(t.estimatedMinutes)>0?Number(t.estimatedMinutes):Number(t.durationMinutes)>0?Number(t.durationMinutes):30));
  const reserve=(task,date,start,end,reason,forceDailyMax=false)=>{const list=occupied[date]??(occupied[date]=[]);if(list.some(x=>overlap(start,end,x.s,x.e)))return false;const mins=end-start;if(!forceDailyMax&&studyMinutes[date]+mins>dailyMax)return false;list.push({s:start,e:end,title:task.title??task.id,taskId:task.id,kind:normalizeKind(task.kind,task.title)});list.sort((a,b)=>a.s-b.s);studyMinutes[date]+=mins;placements.push({taskId:task.id,date,start:fromMinutes(start),end:fromMinutes(end),title:task.title??task.id,kind:task.kind??'normal',reason});return true;};
  // Deadline-day work overrides a stale later planned date: it must be considered today first.
  // Other tasks keep their existing date as an earliest-date boundary and can only move later.
  const isDueToday=t=>Boolean(options.now?.date&&windows[t.id]?.to===options.now.date);
  // Reassignment is time-only: never move a task to another calendar date.
  // A task without an existing planned date is left unplaced rather than silently dated.
  const dayFor=t=>{
    const eligible=dateRange(windows[t.id].from??from,windows[t.id].to??to).filter(d=>d>=from&&d<=to);
    if(t.keepDate)return t.manualDate?eligible.filter(d=>d===t.manualDate):[];
    return eligible.filter(d=>isDueToday(t)||!t.manualDate||d>=t.manualDate);
  };
  const deadlineGroup=t=>{
    const due=String(windows[t.id]?.to??to);
    const today=String(options.now?.date??from);
    return due<today?2:due===today?0:1;
  };
  const compareDeadline=(a,b)=>
    deadlineGroup(a)-deadlineGroup(b) ||
    String(windows[a.id]?.to??to).localeCompare(String(windows[b.id]?.to??to)) ||
    (Number(b.priority)||0)-(Number(a.priority)||0) ||
    (duration(a)===50?0:1)-(duration(b)===50?0:1) ||
    a.id.localeCompare(b.id);
  // Apply the same deadline-first order to fixed-slot work and flexible work.
  valid.sort(compareDeadline);
  const placeSingleFixed=(task,kind)=>{
    const ix=kind==='vocabulary'?periodStarts.length-1:periodStarts.length-2;
    if(kind!=='listening'&&ix<0){unplaced.push({taskId:task.id,reason:'고정 교시가 충분하지 않음'});return false;}
    const slot=kind==='listening'?{s:510,e:540,reason:'듣기는 매일 08:30–09:00 고정'}:
      kind==='vocabulary'?{s:periodStarts[ix],e:periodStarts[ix]+FOCUS_MINUTES,reason:'단어는 당일 마지막 교시 고정'}:
      {s:periodStarts[ix],e:periodStarts[ix]+FOCUS_MINUTES,reason:'매3비는 단어 직전 교시 고정'};
    for(const d of dayFor(task))if(reserve(task,d,slot.s,slot.e,slot.reason))return true;
    unplaced.push({taskId:task.id,reason:kind+' 고정 시간에 기존 일정 또는 다른 고정 과제가 있어 배정 불가'});
    return false;
  };
  for(const task of valid.filter(t=>normalizeKind(t.kind,t.title)==='listening'))placeSingleFixed(task,'listening');
  const maeTasks=valid.filter(t=>normalizeKind(t.kind,t.title)==='mae3bi');
  const vocabTasks=valid.filter(t=>normalizeKind(t.kind,t.title)==='vocabulary');
  const pairKey=t=>t.pairKey??t.subject??'__default__';
  const pairKeys=new Set([...maeTasks.map(pairKey),...vocabTasks.map(pairKey)]);
  for(const key of pairKeys){
    const maes=maeTasks.filter(t=>pairKey(t)===key),vocabs=vocabTasks.filter(t=>pairKey(t)===key);
    if(maes.length===1&&vocabs.length===1){
      const mae=maes[0],vocab=vocabs[0],mi=periodStarts.length-2,vi=periodStarts.length-1;
      let placed=false;
      if(mi>=0&&vi>=0){
        const ms=periodStarts[mi],vs=periodStarts[vi],md=new Set(dayFor(mae)),vd=new Set(dayFor(vocab));
        for(const d of dayFor(mae)){
          if(!md.has(d)||!vd.has(d))continue;
          const busy=occupied[d]??[];
          if(busy.some(x=>overlap(ms,ms+FOCUS_MINUTES,x.s,x.e))||busy.some(x=>overlap(vs,vs+FOCUS_MINUTES,x.s,x.e)))continue;
          reserve(mae,d,ms,ms+FOCUS_MINUTES,'매3비는 단어와 같은 날 바로 앞 교시');
          reserve(vocab,d,vs,vs+FOCUS_MINUTES,'단어는 매3비 바로 다음인 당일 마지막 교시');
          placed=true;break;
        }
      }
      if(!placed){
        unplaced.push({taskId:mae.id,reason:'단어와 같은 날 연속된 고정 교시를 확보할 수 없음'});
        unplaced.push({taskId:vocab.id,reason:'매3비와 같은 날 연속된 고정 교시를 확보할 수 없음'});
      }
    }else if(maes.length===0){
      for(const task of vocabs)placeSingleFixed(task,'vocabulary');
    }else if(vocabs.length===0){
      for(const task of maes)placeSingleFixed(task,'mae3bi');
    }else{
      for(const task of [...maes,...vocabs])unplaced.push({taskId:task.id,reason:'같은 짝의 매3비·단어 고정 과제가 여러 개라 짝을 구분해야 함'});
    }
  }
  const flexible=valid.filter(t=>!['listening','mae3bi','vocabulary'].includes(normalizeKind(t.kind,t.title)));
  // Today's deadlines first, then nearest future deadline; overdue tasks last.
  flexible.sort(compareDeadline);
  for(const task of flexible){const need=duration(task),days=dayFor(task);let done=false;const candidates=[];for(const d of days)for(const periodStart of candidateStarts.filter(s=>periods.some(p=>p.start===s)||(options.entryStarts??[]).some(x=>x.date===d&&minutes(x.time)===s))){const periodEnd=candidatePeriods.find(p=>p.start===periodStart)?.end??periodStart+FOCUS_MINUTES;const starts=need===FOCUS_MINUTES||need>FOCUS_MINUTES?[periodStart]:[periodStart,...(occupied[d]??[]).filter(x=>x.e>periodStart&&x.e<periodEnd).map(x=>x.e)];for(const s of [...new Set(starts)].sort((a,b)=>a-b)){const e=s+need;if(e>DAY_END)continue;if(e>periodEnd&&options.allowBreakContinuation===false)continue;if(need>FOCUS_MINUTES&&options.allowBreakContinuation===false)continue;if((occupied[d]??[]).some(x=>overlap(s,e,x.s,x.e)))continue;if((options.blockedForFlexible?.[d]??[]).some(x=>overlap(s,e,minutes(x.start),minutes(x.end))))continue;const hour=Math.floor(periodStart/60),focus=options.focusByDateHour?.[d]?.[hour]??task.focusByHour?.[hour]??options.focusByHour?.[hour]??task.focusByDateHour?.[d+':'+hour]??0;candidates.push({d,s,e,focus});}}candidates.sort((a,b)=>{
      const afterA=Number(options.afterByDate?.[a.d]??0),afterB=Number(options.afterByDate?.[b.d]??0);
      const beforeClassA=afterA>0&&a.s<afterA?1:0,beforeClassB=afterB>0&&b.s<afterB?1:0;
      return beforeClassA-beforeClassB||(need===50?(a.d.localeCompare(b.d)||a.s-b.s):((b.focus-a.focus)||a.d.localeCompare(b.d)||a.s-b.s));
    });
    // When standard periods cannot fit the task, use only natural boundaries
    // (day start, configured period starts, and the ends of commitments). Never
    // create arbitrary 15-minute fragments just to squeeze a task into the day.
    if(!candidates.length){for(const d of days){const boundaries=[DAY_START,...candidateStarts,...(occupied[d]??[]).map(x=>x.e),...(options.blockedForFlexible?.[d]??[]).map(x=>minutes(x.end))];for(const start of [...new Set(boundaries)].sort((a,b)=>a-b)){const end=start+need;if(start<DAY_START||end>DAY_END)continue;if(options.allowBreakContinuation===false&&need>FOCUS_MINUTES)continue;const period=candidatePeriods.find(p=>p.start<=start&&start<p.end);if(options.allowBreakContinuation===false&&period&&end>period.end)continue;if((occupied[d]??[]).some(x=>overlap(start,end,x.s,x.e)))continue;if((options.blockedForFlexible?.[d]??[]).some(x=>overlap(start,end,minutes(x.start),minutes(x.end))))continue;candidates.push({d,s:start,e:end,focus:0,fallback:true});}}}
    for(const c of candidates)if(reserve(task,c.d,c.s,c.e,c.fallback?'마감 전 다른 날짜의 실제 빈 시간으로 이동 배정':need===50?'50분 과제는 가장 빠른 빈 교시에 우선 배정':'집중도 통계 '+(c.focus||'미수집')+' 기준으로 배정')){done=true;break;}
    // Final fallback: exceed the daily cap only when needed; never overlap a real commitment.
    if(!done){for(const c of candidates)if(reserve(task,c.d,c.s,c.e,'마감 임박 과제 강제 배정 · 기존 일정과 겹치지 않는 빈 시간',true)){done=true;break;}}
    if(!done)unplaced.push({taskId:task.id,reason:'마감 전 모든 날짜에 기존 일정과 겹치지 않는 실제 빈 시간이 없음'});}
  return {placements:placements.sort((a,b)=>a.date.localeCompare(b.date)||minutes(a.start)-minutes(b.start)),unplaced,windows,dailyMaxMinutes:dailyMax,studyMinutesByDate:studyMinutes};
}
