// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { academyBeforeClassPlan, assignPlanningTasks, homeworkWindow } from '../server/lib/planning-v2-scheduler.js';
const fromEnd = start => { const [h,m]=start.split(':').map(Number); const n=h*60+m+50; return String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0'); };

test('pre-academy breaks over 15 minutes use Green Square', () => {
  const plan=academyBeforeClassPlan('2026-12-03','14:30','14:00',15);
  assert.equal(plan.breakMinutes,30);
  assert.equal(plan.location,'green_square');
  assert.equal(plan.departureTime,'14:15');
});

test('pre-academy breaks of exactly 15 minutes or less mean immediate academy travel', () => {
  const exact=academyBeforeClassPlan('2026-12-03','14:30','14:15',15);
  const short=academyBeforeClassPlan('2026-12-03','14:30','14:20',15);
  assert.equal(exact.breakMinutes,15);
  assert.equal(exact.location,'academy_travel');
  assert.equal(short.breakMinutes,10);
  assert.equal(short.location,'academy_travel');
});

test('homework can only be placed from the day after input through the day before academy', () => {
  assert.deepEqual(homeworkWindow('2026-12-02','2026-12-06'), {
    from:'2026-12-03',to:'2026-12-05',valid:true,reason:'',
  });
  assert.equal(homeworkWindow('2026-12-05','2026-12-06').valid,false);
  assert.equal(homeworkWindow('2026-12-02',null).valid,false);
});

test('50-minute tasks take earliest available periods and respect busy blocks', () => {
  const result=assignPlanningTasks([
    {id:'a',kind:'normal',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-05',durationMinutes:50},
    {id:'b',kind:'normal',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-05',durationMinutes:50},
  ],{
    from:'2026-12-03',to:'2026-12-04',
    busy:{'2026-12-03':[{start:'09:00',end:'09:50',title:'고정수업'}]},
  });
  assert.equal(result.placements[0].taskId,'a');
  assert.equal(result.placements[0].start,'10:00');
  assert.equal(result.placements[1].taskId,'b');
  assert.equal(result.placements[1].start,'11:00');
  assert.equal(result.placements[1].date,'2026-12-03');
});

test('listening, mae3bi and vocabulary reserve their fixed slots before flexible tasks', () => {
  const result=assignPlanningTasks([
    {id:'normal',kind:'normal',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-04',durationMinutes:50},
    {id:'listen',kind:'listening',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-04'},
    {id:'vocab',kind:'vocabulary',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-04'},
    {id:'mae3bi',kind:'mae3bi',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-04'},
  ],{from:'2026-12-03',to:'2026-12-03'});
  const at=id=>result.placements.find(x=>x.taskId===id);
  assert.equal(at('listen').start,'08:30');
  assert.equal(at('mae3bi').start,'22:00');
  assert.equal(at('vocab').start,'23:00');
  assert.notEqual(at('normal').start,'22:00');
  assert.notEqual(at('normal').start,'23:00');
});

test('fixed-slot collisions are reported instead of silently violating rules', () => {
  const result=assignPlanningTasks([
    {id:'vocab',kind:'vocabulary',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-04'},
  ],{from:'2026-12-03',to:'2026-12-03',busy:{'2026-12-03':[{start:'23:00',end:'23:50'}]}});
  assert.equal(result.placements.length,0);
  assert.match(result.unplaced[0].reason,/고정 시간/);
});

test('adaptive focus changes only flexible placement, never fixed placement', () => {
  const result=assignPlanningTasks([
    {id:'flex',kind:'normal',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-04',durationMinutes:30},
    {id:'vocab',kind:'vocabulary',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-04'},
  ],{from:'2026-12-03',to:'2026-12-03',focusByDateHour:{'2026-12-03':{9:1,10:5}}});
  assert.equal(result.placements.find(x=>x.taskId==='flex').start,'10:00');
  assert.equal(result.placements.find(x=>x.taskId==='vocab').start,'23:00');
});


test('long tasks may continue through the ten-minute break when needed', () => {
  const result=assignPlanningTasks([
    {id:'long',kind:'normal',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-04',durationMinutes:70},
  ],{from:'2026-12-03',to:'2026-12-03'});
  assert.equal(result.placements[0].start,'09:00');
  assert.equal(result.placements[0].end,'10:10');
  const blocked=assignPlanningTasks([
    {id:'long',kind:'normal',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-04',durationMinutes:70},
  ],{from:'2026-12-03',to:'2026-12-03',allowBreakContinuation:false});
  assert.equal(blocked.placements.length,0);
});


test('ordinary tasks can be scheduled without an academy homework link', () => {
  const result=assignPlanningTasks([
    {id:'personal',kind:'normal',durationMinutes:50},
  ],{from:'2026-12-03',to:'2026-12-03'});
  assert.equal(result.placements.length,1);
  assert.equal(result.placements[0].start,'09:00');
});


test('short tasks fill the remaining focus time within the same period', () => {
  const result=assignPlanningTasks([
    {id:'first',kind:'normal',durationMinutes:30},
    {id:'second',kind:'normal',durationMinutes:20},
  ],{from:'2026-12-03',to:'2026-12-03'});
  const first=result.placements.find(x=>x.taskId==='first');
  const second=result.placements.find(x=>x.taskId==='second');
  assert.equal(first.start,'09:00');
  assert.equal(first.end,'09:30');
  assert.equal(second.start,'09:30');
  assert.equal(second.end,'09:50');
});


test('custom 13-period layouts and Korean task labels keep fixed slots correct', () => {
  const starts=['09:00','10:00','11:00','12:00','13:00','14:00','15:00','16:00','17:00','18:00','19:00','20:00','21:00','22:00','23:00'];
  const periods=starts.map(start=>({start,focusEnd:fromEnd(start)}));
  const result=assignPlanningTasks([
    {id:'listen',kind:'듣기',durationMinutes:30},
    {id:'mae3bi',kind:'매3비',durationMinutes:50},
    {id:'vocab',kind:'단어',durationMinutes:50},
  ],{from:'2026-12-03',to:'2026-12-03',periods});
  const at=id=>result.placements.find(x=>x.taskId===id);
  assert.equal(at('listen').start,'08:30');
  assert.equal(at('mae3bi').start,'22:00');
  assert.equal(at('vocab').start,'23:00');
});


test('default schedule has 13 periods and reserves the last two fixed study slots', () => {
  const result=assignPlanningTasks([
    {id:'mae3bi',kind:'매3비',durationMinutes:50},
    {id:'vocab',kind:'단어',durationMinutes:50},
  ],{from:'2026-12-03',to:'2026-12-03'});
  assert.equal(result.placements.find(x=>x.taskId==='mae3bi').start,'22:00');
  assert.equal(result.placements.find(x=>x.taskId==='vocab').start,'23:00');
});


test('mae3bi and vocabulary stay paired on the same date when one day has a fixed-slot conflict', () => {
  const result=assignPlanningTasks([
    {id:'mae3bi',kind:'매3비',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-05'},
    {id:'vocab',kind:'단어',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-05'},
  ],{
    from:'2026-12-03',to:'2026-12-04',
    busy:{'2026-12-03':[{start:'22:00',end:'22:50',title:'학원'}]},
  });
  const mae=result.placements.find(x=>x.taskId==='mae3bi');
  const vocab=result.placements.find(x=>x.taskId==='vocab');
  assert.equal(mae.date,'2026-12-04');
  assert.equal(vocab.date,'2026-12-04');
  assert.equal(mae.start,'22:00');
  assert.equal(vocab.start,'23:00');
});

test('mae3bi is not placed separately when vocabulary cannot share the same day', () => {
  const result=assignPlanningTasks([
    {id:'mae3bi',kind:'매3비',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-04'},
    {id:'vocab',kind:'단어',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-04'},
  ],{
    from:'2026-12-03',to:'2026-12-03',
    busy:{'2026-12-03':[{start:'22:00',end:'22:50',title:'학원'}]},
  });
  assert.equal(result.placements.length,0);
  assert.equal(result.unplaced.length,2);
});


test('user-selected earlier deadline narrows the academy homework window', () => {
  const result=assignPlanningTasks([
    {id:'hw',kind:'normal',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-08',dueDate:'2026-12-05',durationMinutes:50},
  ],{from:'2026-12-03',to:'2026-12-07'});
  assert.equal(result.placements[0].date,'2026-12-03');
  assert.ok(result.placements.every(p=>p.date<='2026-12-05'));
});

test('a manually pinned homework date cannot bypass its allowed window', () => {
  const result=assignPlanningTasks([
    {id:'hw',kind:'normal',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-08',manualDate:'2026-12-08',durationMinutes:50},
  ],{from:'2026-12-03',to:'2026-12-08'});
  assert.equal(result.placements.length,0);
  assert.equal(result.unplaced.length,1);
});

test('long study blocks are not arbitrarily truncated at five hours', () => {
  const result=assignPlanningTasks([
    {id:'long',durationMinutes:300},
  ],{from:'2026-12-03',to:'2026-12-03'});
  assert.equal(result.placements[0].end,'14:00');
});


test('an explicitly earlier homework deadline narrows the academy window', () => {
  assert.deepEqual(homeworkWindow('2026-12-02','2026-12-08','2026-12-04'), {
    from:'2026-12-03',to:'2026-12-04',valid:true,reason:'',
  });
  assert.deepEqual(homeworkWindow('2026-12-02',null,'2026-12-04'), {
    from:'2026-12-03',to:'2026-12-04',valid:true,reason:'',
  });
});

test('a pinned homework date outside its valid deadline window is never used', () => {
  const result=assignPlanningTasks([
    {id:'pinned',kind:'normal',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-06',dueDate:'2026-12-04',manualDate:'2026-12-05',durationMinutes:50},
  ],{from:'2026-12-03',to:'2026-12-05'});
  assert.equal(result.placements.length,0);
  assert.equal(result.unplaced.length,1);
});


test('automatic planning skips periods already elapsed today in Korea time', () => {
  const result=assignPlanningTasks([
    {id:'today-task',kind:'normal',durationMinutes:50},
  ],{
    from:'2026-12-02',to:'2026-12-02',
    now:{date:'2026-12-02',time:'15:10'},
  });
  assert.equal(result.placements.length,1);
  assert.equal(result.placements[0].date,'2026-12-02');
  assert.equal(result.placements[0].start,'16:00');
});


test('deadline tasks are still assigned when the daily study budget is reached', () => {
  const result=assignPlanningTasks([
    {id:'a',kind:'normal',durationMinutes:50},
    {id:'b',kind:'normal',durationMinutes:50},
  ],{
    from:'2026-12-03',to:'2026-12-03',
    dailyMaxMinutes:180,
    studyMinutesByDate:{'2026-12-03':90},
  });
  assert.equal(result.placements.length,2);
  assert.equal(result.placements[0].start,'09:00');
  assert.equal(result.placements[1].start,'10:00');
  assert.equal(result.studyMinutesByDate['2026-12-03'],190);
  assert.equal(result.unplaced.length,0);
});

test('50-minute tasks are placed before shorter tasks even when shorter work has higher urgency', () => {
  const result=assignPlanningTasks([
    {id:'urgent-short',kind:'normal',durationMinutes:20,urgencyScore:200},
    {id:'period-task',kind:'normal',durationMinutes:50,urgencyScore:0},
  ],{from:'2026-12-03',to:'2026-12-03'});
  assert.equal(result.placements[0].taskId,'period-task');
  assert.equal(result.placements[0].start,'09:00');
  assert.equal(result.placements[1].taskId,'urgent-short');
});

test('fixed study categories can be inferred from Korean task titles', () => {
  const result=assignPlanningTasks([
    {id:'listen',title:'영어 듣기 숙제',kind:'normal',durationMinutes:30},
    {id:'mae3',title:'매3비 독해',kind:'normal',durationMinutes:50},
    {id:'vocab',title:'영어 단어 암기',kind:'normal',durationMinutes:50},
  ],{from:'2026-12-03',to:'2026-12-03'});
  assert.equal(result.placements.find(x=>x.taskId==='listen')?.start,'08:30');
  assert.equal(result.placements.find(x=>x.taskId==='mae3')?.start,'22:00');
  assert.equal(result.placements.find(x=>x.taskId==='vocab')?.start,'23:00');
});


test('Greenlamp academy arrival uses the 16:00 and 22:00 exception windows after 15 minutes', async () => {
  const { greenLampEntryPlan } = await import('../server/lib/planning-v2-scheduler.js');
  assert.deepEqual(greenLampEntryPlan('2026-12-03','15:45'),{
    date:'2026-12-03',arrivalTime:'16:00',entryTime:'16:00',location:'reading_room',prepDate:null,
    reason:'학원 종료 후 15분 이동 · 집중관리반 입실 예외시간',
  });
  assert.equal(greenLampEntryPlan('2026-12-03','21:45').entryTime,'22:00');
  assert.equal(greenLampEntryPlan('2026-12-03','16:05').entryTime,'16:20');
});

test('Greenlamp uses the Square and requires locker preparation when arrival misses entry windows', async () => {
  const { greenLampEntryPlan } = await import('../server/lib/planning-v2-scheduler.js');
  const plan=greenLampEntryPlan('2026-12-03','16:10');
  assert.equal(plan.arrivalTime,'16:25');
  assert.equal(plan.location,'green_square');
  assert.equal(plan.prepDate,'2026-12-02');
  assert.equal(greenLampEntryPlan('2026-12-03','15:30').location,'lounge');
  assert.equal(greenLampEntryPlan('2026-12-03','15:30').entryTime,'15:45');
  assert.equal(greenLampEntryPlan('2026-12-03','16:40').location,'reading_room');
});


test('a Greenlamp arrival slot can start a task at the real post-academy entry time', () => {
  const result=assignPlanningTasks([
    {id:'after-academy',durationMinutes:50},
  ],{
    from:'2026-12-03',to:'2026-12-03',
    busy:{'2026-12-03':[{start:'09:00',end:'16:15',title:'학교·학원 및 이동'}]},
    entryStarts:[{date:'2026-12-03',time:'16:15'}],
  });
  assert.equal(result.placements.length,1);
  assert.equal(result.placements[0].start,'16:15');
  assert.equal(result.placements[0].end,'17:05');
});

test('a date-specific Greenlamp entry time is not copied to another day', () => {
  const result=assignPlanningTasks([
    {id:'task',durationMinutes:50},
  ],{
    from:'2026-12-03',to:'2026-12-04',
    busy:{
      '2026-12-03':[{start:'09:00',end:'23:59',title:'busy'}],
      '2026-12-04':[{start:'09:00',end:'23:59',title:'busy'}],
    },
    entryStarts:[{date:'2026-12-03',time:'16:15'}],
  });
  assert.equal(result.placements.length,0);
  assert.match(result.unplaced[0].reason,/실제 빈 시간/);
});


test('reassignment may move a task later when its original date is full', () => {
  const result=assignPlanningTasks([
    {id:'move-me',kind:'normal',durationMinutes:50,manualDate:'2026-12-03',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-06'},
  ],{
    from:'2026-12-03',to:'2026-12-05',
    busy:{
      '2026-12-03':[{start:'08:00',end:'23:59',title:'고정 일정'}],
    },
  });
  assert.equal(result.placements.length,1);
  assert.equal(result.placements[0].date,'2026-12-04');
  assert.equal(result.placements[0].start,'09:00');
  assert.equal(result.unplaced.length,0);
});

test('a task with a deadline today overrides a stale planned date tomorrow', () => {
  const result=assignPlanningTasks([
    {id:'today-deadline',kind:'normal',durationMinutes:45,availableFrom:'2026-12-04',dueDate:'2026-12-04',manualDate:'2026-12-05'},
  ],{
    from:'2026-12-04',to:'2026-12-04',
    now:{date:'2026-12-04',time:'19:00'},
    busy:{'2026-12-04':[{start:'09:00',end:'22:30',title:'학교·학원·저녁'}]},
  });
  assert.equal(result.placements.length,1);
  assert.equal(result.placements[0].date,'2026-12-04');
  assert.equal(result.placements[0].start,'23:00');
});

test('early completion never pulls a non-urgent future task forward', () => {
  const result=assignPlanningTasks([
    {id:'future-task',kind:'normal',durationMinutes:50,availableFrom:'2026-12-04',dueDate:'2026-12-08',manualDate:'2026-12-05'},
  ],{
    from:'2026-12-04',to:'2026-12-08',
    now:{date:'2026-12-04',time:'08:00'},
  });
  assert.equal(result.placements[0].date,'2026-12-05');
});

test('reassignment never pulls a future task into an earlier free day', () => {
  const result=assignPlanningTasks([
    {id:'future-task',kind:'normal',durationMinutes:50,manualDate:'2026-12-05',homework:true,inputDate:'2026-12-02',academyDate:'2026-12-08'},
  ],{
    from:'2026-12-03',to:'2026-12-07',
    now:{date:'2026-12-04',time:'08:00'},
  });
  assert.equal(result.placements.length,1);
  assert.equal(result.placements[0].date,'2026-12-05');
});

test('fallback placement uses natural boundaries and does not fragment time into 15-minute starts', () => {
  const result=assignPlanningTasks([
    {id:'task',kind:'normal',durationMinutes:50},
  ],{
    from:'2026-12-03',to:'2026-12-03',
    busy:{'2026-12-03':[{start:'09:00',end:'09:35',title:'fixed'},{start:'10:00',end:'23:59',title:'occupied'}]},
  });
  assert.equal(result.placements.length,1);
  assert.equal(result.placements[0].start,'09:35');
});

test('forced fallback never overlaps a real fixed commitment', () => {
  const result=assignPlanningTasks([
    {id:'urgent',kind:'normal',durationMinutes:50,homework:true,inputDate:'2026-12-02',academyDate:'2026-12-04'},
  ],{
    from:'2026-12-03',to:'2026-12-03',
    dailyMaxMinutes:180,
    studyMinutesByDate:{'2026-12-03':180},
    busy:{'2026-12-03':[{start:'09:00',end:'23:59',title:'고정 일정'}]},
  });
  assert.equal(result.placements.length,0);
  assert.equal(result.unplaced.length,1);
});

test('homework whose academy is tomorrow is treated as due today even without an explicit dueDate', () => {
  const result=assignPlanningTasks([
    {id:'later',kind:'normal',homework:true,inputDate:'2026-12-01',academyDate:'2026-12-08',durationMinutes:50},
    {id:'derived-today',kind:'normal',homework:true,inputDate:'2026-12-01',academyDate:'2026-12-05',durationMinutes:50},
  ],{
    from:'2026-12-04',to:'2026-12-07',
    now:{date:'2026-12-04',time:'08:00'},
  });
  assert.equal(result.placements[0].taskId,'derived-today');
  assert.equal(result.placements[0].date,'2026-12-04');
  assert.equal(result.placements[0].start,'09:00');
});

test('homework due today is assigned before later-deadline work and uses today first', () => {
  const result=assignPlanningTasks([
    {id:'later-homework',title:'다음 주 숙제',kind:'normal',homework:true,inputDate:'2026-12-01',academyDate:'2026-12-10',dueDate:'2026-12-09',durationMinutes:50,priority:3},
    {id:'today-homework',title:'오늘 마감 숙제',kind:'normal',homework:true,inputDate:'2026-12-01',academyDate:'2026-12-05',dueDate:'2026-12-04',durationMinutes:50,priority:1},
  ],{
    from:'2026-12-04',to:'2026-12-09',
    now:{date:'2026-12-04',time:'08:00'},
    busy:{'2026-12-04':[]},
  });
  assert.equal(result.placements[0].taskId,'today-homework');
  assert.equal(result.placements[0].date,'2026-12-04');
  assert.equal(result.placements[0].start,'09:00');
});


test('time-only reassignment keeps each task on its existing date', () => {
  const result=assignPlanningTasks([
    {id:'today',kind:'normal',durationMinutes:50,availableFrom:'2026-12-04',dueDate:'2026-12-04',manualDate:'2026-12-04',keepDate:true},
    {id:'tomorrow',kind:'normal',durationMinutes:50,availableFrom:'2026-12-04',dueDate:'2026-12-08',manualDate:'2026-12-05',keepDate:true},
  ],{
    from:'2026-12-04',to:'2026-12-08',
    now:{date:'2026-12-04',time:'08:00'},
  });
  assert.equal(result.placements.find(x=>x.taskId==='today').date,'2026-12-04');
  assert.equal(result.placements.find(x=>x.taskId==='tomorrow').date,'2026-12-05');
});

test('today deadline is assigned before later deadlines when both keep their saved date', () => {
  const result=assignPlanningTasks([
    {id:'later-deadline',kind:'normal',durationMinutes:50,availableFrom:'2026-12-04',dueDate:'2026-12-09',manualDate:'2026-12-04',keepDate:true,priority:3},
    {id:'today-deadline',kind:'normal',durationMinutes:50,availableFrom:'2026-12-04',dueDate:'2026-12-04',manualDate:'2026-12-04',keepDate:true,priority:1},
  ],{
    from:'2026-12-04',to:'2026-12-09',
    now:{date:'2026-12-04',time:'08:00'},
  });
  assert.equal(result.placements[0].taskId,'today-deadline');
  assert.equal(result.placements[0].date,'2026-12-04');
  assert.equal(result.placements[1].taskId,'later-deadline');
  assert.equal(result.placements[1].date,'2026-12-04');
});

test('time-only reassignment leaves undated tasks untouched', () => {
  const result=assignPlanningTasks([
    {id:'undated',kind:'normal',durationMinutes:50,dueDate:'2026-12-08',keepDate:true},
  ],{
    from:'2026-12-04',to:'2026-12-08',
    now:{date:'2026-12-04',time:'08:00'},
  });
  assert.equal(result.placements.length,0);
  assert.equal(result.unplaced[0].taskId,'undated');
});


test('today deadline wins a shared fixed slot over a later deadline', () => {
  const result=assignPlanningTasks([
    {id:'later-vocab',kind:'vocabulary',durationMinutes:50,availableFrom:'2026-12-04',dueDate:'2026-12-09',manualDate:'2026-12-04',keepDate:true,priority:3},
    {id:'today-vocab',kind:'vocabulary',durationMinutes:50,availableFrom:'2026-12-04',dueDate:'2026-12-04',manualDate:'2026-12-04',keepDate:true,priority:1},
  ],{
    from:'2026-12-04',to:'2026-12-09',
    now:{date:'2026-12-04',time:'08:00'},
  });
  assert.equal(result.placements.length,1);
  assert.equal(result.placements[0].taskId,'today-vocab');
  assert.equal(result.placements[0].date,'2026-12-04');
  assert.equal(result.unplaced[0].taskId,'later-vocab');
});
