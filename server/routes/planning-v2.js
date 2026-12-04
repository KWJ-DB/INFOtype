// @ts-check
import { Router } from 'express';
import { exec, many, one, tx, withAdvisoryLock } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { badRequest, notFound } from '../lib/errors.js';
import { parse, z, zDate, zInt, zText, zTimeOrNull, zTitle, zUuidOrNull } from '../lib/validate.js';
import { addDays, kstDate, kstTime, todayKST, weekdayOf } from '../lib/dates.js';
import { assignPlanningTasks, academyBeforeClassPlan, greenLampEntryPlan } from '../lib/planning-v2-scheduler.js';
import { planningFocusByHour, planningTaskEstimates, planningDailyStudyStats, planningFocusBySubjectHour } from '../lib/planning-v2-stats.js';
import { busyForRange } from './schedule.js';
import { getUser, userSettings } from '../lib/accounts.js';

const router = Router();
function requestIdempotencyKey(req) {
 const raw=req.get('Idempotency-Key');
 return raw ? parse(z.string().trim().min(1).max(240),raw) : null;
}
async function lockIdempotency(client,userId,key) {
 await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[userId,key]);
}
async function existingIdempotent(client,userId,key,type,table) {
 const prior=(await client.query('SELECT entity_type,entity_id FROM planning_idempotency_v2 WHERE user_id=$1 AND request_key=$2',[userId,key])).rows[0];
 if(!prior)return null;
 if(prior.entity_type!==type)throw badRequest('이 요청 키는 다른 종류의 작업에 이미 사용됐어요.');
 return (await client.query(`SELECT * FROM ${table} WHERE id=$1 AND user_id=$2`,[prior.entity_id,userId])).rows[0] ?? null;
}

const taskStatuses = /** @type {['todo','in_progress','completed','postponed','cancelled','skipped']} */ (['todo','in_progress','completed','postponed','cancelled','skipped']);
const homeworkStatuses = /** @type {['draft','assigned','in_progress','completed','cancelled','no_homework']} */ (['draft','assigned','in_progress','completed','cancelled','no_homework']);
const taskSchema = z.object({
 title:zTitle(220,'할 일'),description:zText(5000).default(''),task_kind:z.string().trim().min(1).max(48).default('normal'),status:z.enum(taskStatuses).default('todo'),
 priority:z.enum(['low','normal','high']).default('normal'),planned_date:z.union([zDate,z.null()]).default(null),
 start_time:zTimeOrNull.default(null),duration_minutes:zInt(1,1440).default(30),
 deadline:z.union([z.string().datetime(),z.null()]).default(null),fixed_time:z.boolean().default(false),
 all_day:z.boolean().default(false),origin:z.enum(['manual','homework','schedule','system']).default('manual'),
 origin_ref:zText(180).default(''),homework_item_id:zUuidOrNull.default(null),sort_order:zInt(-100000,100000).default(0)
}).superRefine((v,ctx)=>{if(!v.all_day&&v.planned_date&&!v.start_time)ctx.addIssue({code:'custom',path:['start_time'],message:'시간을 지정하거나 종일로 설정해 주세요.'});});
const homeworkSchema=z.object({
 title:zTitle(220,'숙제 이름'),subject:zText(80).default(''),status:z.enum(homeworkStatuses).default('assigned'),
 material_id:zUuidOrNull.default(null),academy_occurrence_id:zUuidOrNull.default(null),assigned_on:z.union([zDate,z.null()]).default(null),due_on:z.union([zDate,z.null()]).default(null),
 source:z.enum(['manual','academy','scan','system']).default('manual'),source_ref:zText(180).default(''),notes:zText(3000).default(''),
 items:z.array(z.object({material_id:zUuidOrNull.default(null),title:zText(220).default(''),task_kind:z.string().trim().min(1).max(48).default('normal'),duration_minutes:zInt(1,1440).default(30),range_kind:z.enum(['none','pages','questions','rounds','custom']).default('none'),
 range_from:z.union([z.string().max(80),z.null()]).default(null),range_to:z.union([z.string().max(80),z.null()]).default(null),
 ranges:z.array(z.object({
  kind:z.enum(['pages','questions','rounds','custom']).default('custom'),
  from:z.union([z.string().max(120),z.null()]).default(null),
  to:z.union([z.string().max(120),z.null()]).default(null),
  unit:z.string().max(80).default(''),
  label:z.string().max(240).default(''),
  values:z.array(z.string().max(120)).default([]),
  metadata:z.record(z.string(),z.unknown()).default({})
 })).default([]),
 target:z.record(z.string(),z.unknown()).default({})})).default([])
}).superRefine((v,ctx)=>{if(v.due_on&&v.assigned_on&&v.due_on<v.assigned_on)ctx.addIssue({code:'custom',path:['due_on'],message:'마감일은 등록일보다 빠를 수 없어요.'});});

const homeworkRuleSchema=z.object({
 title:zTitle(220,'반복 숙제 이름'),
 weekdays:z.array(zInt(0,6)).max(7).default([]),
 academy_schedule_rule_id:zUuidOrNull.default(null),
 starts_on:z.union([zDate,z.null()]).default(null),ends_on:z.union([zDate,z.null()]).default(null),
 timezone:z.string().default('Asia/Seoul'),source:z.enum(['manual','academy','import','system']).default('manual'),
 source_ref:zText(180).default(''),
 items:z.array(z.object({
  material_id:zUuidOrNull.default(null),title:zText(220).default(''),task_kind:z.string().trim().min(1).max(48).default('normal'),duration_minutes:zInt(1,1440).default(30),
  start_times:z.record(z.string(),z.unknown()).default({}),day_minutes:z.record(z.string(),z.unknown()).default({}),
  range_kind:z.enum(['none','pages','questions','rounds','custom']).default('none'),
  range_from:z.union([z.string().max(80),z.null()]).default(null),range_to:z.union([z.string().max(80),z.null()]).default(null),
  ranges:z.array(z.object({kind:z.enum(['pages','questions','rounds','custom']).default('custom'),from:z.union([z.string().max(120),z.null()]).default(null),to:z.union([z.string().max(120),z.null()]).default(null),unit:z.string().max(80).default(''),label:z.string().max(240).default(''),values:z.array(z.string().max(120)).default([]),metadata:z.record(z.string(),z.unknown()).default({})})).default([]),
  target:z.record(z.string(),z.unknown()).default({})
 })).default([])
}).superRefine((v,ctx)=>{if(v.starts_on&&v.ends_on&&v.ends_on<v.starts_on)ctx.addIssue({code:'custom',path:['ends_on'],message:'종료일을 확인해 주세요.'});});
const taskRecurrenceSchema=z.object({
 title:zTitle(220,'반복 할 일 이름'),description:zText(5000).default(''),
 weekdays:z.array(zInt(0,6)).max(7).default([]).refine(v=>new Set(v).size===v.length,'요일이 중복됐어요.'),
 recurrence:z.record(z.string(),z.unknown()).default({}),starts_on:z.union([zDate,z.null()]).default(null),
 ends_on:z.union([zDate,z.null()]).default(null),start_time:zTimeOrNull.default(null),
 duration_minutes:zInt(1,1440).default(30),priority:z.enum(['low','normal','high']).default('normal'),
 source:z.enum(['manual','import','system']).default('manual'),source_ref:zText(180).default('')
}).superRefine((v,ctx)=>{if(v.starts_on&&v.ends_on&&v.ends_on<v.starts_on)ctx.addIssue({code:'custom',path:['ends_on'],message:'종료일을 확인해 주세요.'});});

const ruleSchema=z.object({
 title:zTitle(220,'일정 이름'),category:z.enum(['school','academy','personal','travel','exam','other']).default('personal'),
 timezone:z.string().default('Asia/Seoul'),recurrence:z.record(z.string(),z.unknown()).default({}),
 starts_on:z.union([zDate,z.null()]).default(null),ends_on:z.union([zDate,z.null()]).default(null),
 start_time:zTimeOrNull.default(null),end_time:zTimeOrNull.default(null),all_day:z.boolean().default(false),
 location:zText(180).default(''),color:zText(32).default(''),source:z.enum(['manual','neis','academy','import','system']).default('manual'),
 source_ref:zText(180).default('')
}).superRefine((v,ctx)=>{
 if(!v.all_day&&(!v.start_time||!v.end_time||v.end_time<=v.start_time))ctx.addIssue({code:'custom',path:['end_time'],message:'종료 시간은 시작 시간보다 늦어야 해요.'});
 if(v.starts_on&&v.ends_on&&v.ends_on<v.starts_on)ctx.addIssue({code:'custom',path:['ends_on'],message:'종료일을 확인해 주세요.'});
});

// Read-only snapshot. GET never generates recurrence or mutates data.
router.post('/schedule/expand',async(req,res)=>{
 const input=parse(z.object({from:zDate,to:zDate}),req.body);
 if(input.to<input.from)throw badRequest('조회 종료일을 확인해 주세요.');
 if((Date.parse(input.to+'T00:00:00Z')-Date.parse(input.from+'T00:00:00Z'))/86400000>92)throw badRequest('반복 일정은 한 번에 93일까지만 펼칠 수 있어요.');
 const uid=req.session.userId;
 const result=await one(`WITH days AS (
   SELECT generate_series($2::date,$3::date,interval '1 day')::date AS local_date
 ), inserted AS (
   INSERT INTO schedule_occurrences_v2(
     id,user_id,rule_id,occurrence_key,title,category,local_date,start_time,end_time,
     all_day,status,location,color,source,source_ref,metadata
   )
   SELECT gen_random_uuid(),r.user_id,r.id,r.id::text||':'||d.local_date::text,
     r.title,r.category,d.local_date,r.start_time,r.end_time,r.all_day,'scheduled',
     r.location,r.color,r.source,r.source_ref,
     jsonb_build_object('generated_from_rule',true,'period',r.recurrence->'period')
   FROM schedule_rules_v2 r CROSS JOIN days d
   WHERE r.user_id=$1 AND r.active=true
     AND (r.starts_on IS NULL OR r.starts_on<=d.local_date)
     AND (r.ends_on IS NULL OR r.ends_on>=d.local_date)
     AND (
       COALESCE(r.recurrence->'weekdays','[]'::jsonb) @> jsonb_build_array(extract(dow from d.local_date)::int)
       OR r.recurrence->>'weekday'=extract(dow from d.local_date)::int::text
     )
     AND (
       COALESCE(r.recurrence->>'week_pattern','every')='every'
       OR (
         r.recurrence->>'week_pattern' IN ('A','B')
         AND (
           CASE WHEN mod(mod(floor((d.local_date-COALESCE(NULLIF(r.recurrence->>'cycle_start','')::date,DATE '2026-03-02'))::numeric/7)::int,2)+2,2)=0
             THEN 'A' ELSE 'B' END
         )=r.recurrence->>'week_pattern'
       )
     )
     AND NOT EXISTS (
       SELECT 1 FROM schedule_exceptions_v2 x
       WHERE x.user_id=r.user_id AND x.rule_id=r.id AND x.local_date=d.local_date
         AND x.exception_type='cancelled'
     )
   ON CONFLICT(user_id,occurrence_key) DO NOTHING
   RETURNING id
 )
 SELECT count(*)::int AS created FROM inserted`,
 [uid,input.from,input.to]);
 const { days } = await busyForRange(uid,input.from,input.to,{external:true});
 const existingRows=await many(`SELECT local_date::text AS date,title,to_char(start_time,'HH24:MI') AS start_time
   FROM schedule_occurrences_v2 WHERE user_id=$1 AND local_date BETWEEN $2 AND $3`,[uid,input.from,input.to]);
 const existingKeys=new Set(existingRows.map(x=>[x.date,x.title,x.start_time??''].join('|')));
 const legacyBusy=[];
 for(const day of days??[]){
  for(const block of day.blocks??[]){
   if(block.kind==='task'||block.kind==='missed'||block.cancelled||block.start==null||block.end==null)continue;
   const start=Number(block.start),end=Number(block.end);
   if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||start>=1440||end>=1440)continue;
   const startTime=`${String(Math.floor(start/60)).padStart(2,'0')}:${String(start%60).padStart(2,'0')}`;
   const endTime=`${String(Math.floor(end/60)).padStart(2,'0')}:${String(end%60).padStart(2,'0')}`;
   if(existingKeys.has([day.date,block.title,startTime].join('|')))continue;
   const rawCategory=String(block.category??'');
   const category=block.kind==='lesson'?'school':block.kind==='trip'?'travel':
     (rawCategory==='학원'||/학원|과외|특강|클리닉/.test(String(block.title??'')))?'academy':
     (rawCategory==='학교'?'school':rawCategory==='시험'?'exam':block.kind==='meal'||block.kind==='lunch'||block.kind==='session'?'personal':'other');
   const sourceRef=String(block.id??`${block.kind}:${day.date}:${block.title}`);
   legacyBusy.push({
    occurrence_key:`legacy_busy:${day.date}:${block.kind}:${sourceRef}`,
    title:String(block.title??'일정').slice(0,220),category,local_date:day.date,
    start_time:startTime,end_time:endTime,location:String(block.location??block.room??'').slice(0,180),
    color:String(block.color??'').slice(0,40),source_ref:sourceRef,
    metadata:{legacy_kind:block.kind,period:block.period??null,source:block.source??null}
   });
   existingKeys.add([day.date,block.title,startTime].join('|'));
  }
 }
 if(legacyBusy.length){
  await one(`INSERT INTO schedule_occurrences_v2(
    id,user_id,rule_id,occurrence_key,title,category,local_date,start_time,end_time,all_day,status,
    location,color,source,source_ref,metadata
   )
   SELECT gen_random_uuid(),$1,NULL,x.occurrence_key,x.title,x.category,x.local_date,
     x.start_time::time,x.end_time::time,false,'scheduled',x.location,x.color,'legacy_busy',x.source_ref,x.metadata
   FROM jsonb_to_recordset($2::jsonb) AS x(
     occurrence_key text,title text,category text,local_date date,start_time text,end_time text,
     location text,color text,source_ref text,metadata jsonb
   )
   ON CONFLICT(user_id,occurrence_key) DO NOTHING`,[uid,JSON.stringify(legacyBusy)]);
 }
 res.json({created:Number(result?.created??0),legacyBusy:Number(legacyBusy.length),from:input.from,to:input.to});
});

router.post('/recurrence/expand',async(req,res)=>{
 const input=parse(z.object({from:zDate,to:zDate}),req.body);
 if(input.to<input.from)throw badRequest('조회 종료일을 확인해 주세요.');
 if((Date.parse(input.to+'T00:00:00Z')-Date.parse(input.from+'T00:00:00Z'))/86400000>92)throw badRequest('반복 작업은 한 번에 93일까지만 생성할 수 있어요.');
 const uid=req.session.userId;
 const result=await tx(async client=>{
  let homeworkCreated=0,taskCreated=0,skipped=0;
  const homeworkRules=(await client.query(`SELECT r.*,COALESCE(jsonb_agg(jsonb_build_object(
    'material_id',i.material_id,'title',i.title,'item_order',i.item_order,'duration_minutes',i.duration_minutes,
    'task_kind',i.task_kind,'range_kind',i.range_kind,'range_from',i.range_from,'range_to',i.range_to,
    'ranges',i.ranges,'target',i.target
   ) ORDER BY i.item_order) FILTER(WHERE i.id IS NOT NULL),'[]'::jsonb) AS items
   FROM homework_rules_v2 r LEFT JOIN homework_rule_items_v2 i ON i.rule_id=r.id AND i.user_id=r.user_id
   WHERE r.user_id=$1 AND r.active=true GROUP BY r.id ORDER BY r.created_at`,[uid])).rows;
  for(const rule of homeworkRules){
   if(!rule.academy_schedule_rule_id){skipped++;continue;}
   for(let date=input.from;date<=input.to;date=addDays(date,1)){
    if((rule.starts_on&&date< String(rule.starts_on).slice(0,10))||(rule.ends_on&&date>String(rule.ends_on).slice(0,10)))continue;
    const academy=(await client.query(`SELECT id,local_date::text AS academy_date FROM schedule_occurrences_v2
      WHERE user_id=$1 AND rule_id=$2 AND local_date>$3 AND status<>'cancelled'
      ORDER BY local_date,start_time NULLS FIRST LIMIT 1`,[uid,rule.academy_schedule_rule_id,date])).rows[0];
    if(!academy){skipped++;continue;}
    const dueOn=addDays(academy.academy_date,-1);
    if(dueOn<addDays(date,1)){skipped++;continue;}
    const assignmentId=uuid();
    const assignment=(await client.query(`INSERT INTO homework_assignments_v2(
      id,user_id,title,status,academy_occurrence_id,assigned_on,due_on,source,source_ref,homework_rule_id,rule_occurrence_key
     ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT(user_id,homework_rule_id,rule_occurrence_key)
       WHERE homework_rule_id IS NOT NULL AND rule_occurrence_key IS NOT NULL DO NOTHING
     RETURNING id`,[assignmentId,uid,rule.title,rule.items.length?'assigned':'no_homework',academy.id,date,rule.items.length?dueOn:null,rule.source,rule.source_ref,rule.id,academy.academy_date])).rows[0];
    if(!assignment)continue;
    homeworkCreated++;
    for(const item of rule.items){
     const itemId=uuid();
     await client.query(`INSERT INTO homework_items_v2(
       id,user_id,assignment_id,material_id,title,item_order,task_kind,duration_minutes,
       range_kind,range_from,range_to,ranges,target
      ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [itemId,uid,assignment.id,item.material_id,item.title,item.item_order,item.task_kind,item.duration_minutes,
       item.range_kind,item.range_from,item.range_to,JSON.stringify(item.ranges??[]),JSON.stringify(item.target??{})]);
     const taskId=uuid();
     await client.query(`INSERT INTO task_items_v2(
       id,user_id,title,task_kind,duration_minutes,deadline,origin,origin_ref,homework_item_id
      ) VALUES($1,$2,$3,$4,$5,(($6::date + time '23:59:00') AT TIME ZONE 'Asia/Seoul'),'homework',$7,$8)`,
      [taskId,uid,item.title?rule.title+' · '+item.title:rule.title,item.task_kind,item.duration_minutes,dueOn,assignment.id,itemId]);
    }
   }
  }
  const taskRules=(await client.query('SELECT * FROM task_recurrence_rules_v2 WHERE user_id=$1 AND active=true ORDER BY created_at',[uid])).rows;
  for(const rule of taskRules){
   const weekdays=Array.isArray(rule.weekdays)?rule.weekdays.map(Number):[];
   if(!weekdays.length){skipped++;continue;}
   for(let date=input.from;date<=input.to;date=addDays(date,1)){
    const weekday=new Date(date+'T12:00:00Z').getUTCDay();
    if(!weekdays.includes(weekday)||(rule.starts_on&&date<String(rule.starts_on).slice(0,10))||(rule.ends_on&&date>String(rule.ends_on).slice(0,10)))continue;
    const key=rule.id+':'+date;
    const generation=(await client.query(`INSERT INTO planning_generation_runs_v2(id,user_id,generator,generation_key,range_start,range_end,result)
      VALUES($1,$2,'task_recurrence',$3,$4,$4,$5) ON CONFLICT(user_id,generator,generation_key) DO NOTHING RETURNING id`,
      [uuid(),uid,key,date,JSON.stringify({ruleId:rule.id})])).rows[0];
    if(!generation)continue;
    await client.query(`INSERT INTO task_items_v2(
      id,user_id,title,description,status,priority,planned_date,start_time,duration_minutes,fixed_time,
      origin,origin_ref,task_kind
     ) VALUES($1,$2,$3,$4,'todo',$5,$6,$7,$8,$9,'system',$10,'normal')`,
     [uuid(),uid,rule.title,rule.description,rule.priority,date,rule.start_time,rule.duration_minutes,Boolean(rule.start_time),rule.id]);
    taskCreated++;
   }
  }
  return {homeworkCreated,taskCreated,skipped};
 });
 res.json({...result,from:input.from,to:input.to});
});

router.get('/overview',async(req,res)=>{
 const q=parse(z.object({from:zDate,to:zDate,include_rules:z.enum(['true','false']).default('false')}),req.query);
 if(q.to<q.from)throw badRequest('조회 종료일을 확인해 주세요.');
 const uid=req.session.userId;
 const [tasks,homework,occurrences]=await Promise.all([
  many(`SELECT id,title,description,task_kind,status,priority,planned_date,start_time,duration_minutes,deadline,fixed_time,all_day,origin,origin_ref,homework_item_id,sort_order,completed_at
          FROM task_items_v2 WHERE user_id=$1
           AND (planned_date BETWEEN $2 AND $3 OR (deadline IS NOT NULL AND deadline::date BETWEEN $2 AND $3)
                OR (planned_date IS NULL AND status IN ('todo','in_progress')))
         ORDER BY planned_date NULLS LAST,start_time NULLS LAST,sort_order,created_at`,[uid,q.from,q.to]),
  many(`SELECT h.*, COALESCE(jsonb_agg(jsonb_build_object('id',i.id,'title',i.title,'item_order',i.item_order,'material_id',i.material_id,'task_kind',i.task_kind,'range_kind',i.range_kind,'range_from',i.range_from,'range_to',i.range_to,'ranges',i.ranges,'duration_minutes',i.duration_minutes,'target',i.target,'completed_ranges',i.completed_ranges,'completed_at',i.completed_at) ORDER BY i.item_order) FILTER (WHERE i.id IS NOT NULL), '[]'::jsonb) AS items
          FROM homework_assignments_v2 h LEFT JOIN homework_items_v2 i ON i.assignment_id=h.id AND i.user_id=h.user_id
         WHERE h.user_id=$1 AND (h.due_on BETWEEN $2 AND $3 OR h.assigned_on BETWEEN $2 AND $3 OR h.status IN ('assigned','in_progress'))
         GROUP BY h.id ORDER BY h.due_on NULLS LAST,h.created_at`,[uid,q.from,q.to]),
  many('SELECT id,rule_id,occurrence_key,title,category,local_date,start_time,end_time,all_day,status,location,color,source,metadata FROM schedule_occurrences_v2 WHERE user_id=$1 AND local_date BETWEEN $2 AND $3 ORDER BY local_date,start_time NULLS FIRST',[uid,q.from,q.to])
 ]);
 let rules=[],homeworkRules=[],taskRecurrenceRules=[];
 if(q.include_rules==='true'){
  [rules,homeworkRules,taskRecurrenceRules]=await Promise.all([
   many('SELECT * FROM schedule_rules_v2 WHERE user_id=$1 AND active=true ORDER BY title',[uid]),
   many(`SELECT r.*, COALESCE(jsonb_agg(jsonb_build_object('id',i.id,'material_id',i.material_id,'title',i.title,'item_order',i.item_order,'task_kind',i.task_kind,'duration_minutes',i.duration_minutes,'start_times',i.start_times,'day_minutes',i.day_minutes,'range_kind',i.range_kind,'range_from',i.range_from,'range_to',i.range_to,'ranges',i.ranges,'target',i.target) ORDER BY i.item_order) FILTER (WHERE i.id IS NOT NULL), '[]'::jsonb) AS items
           FROM homework_rules_v2 r LEFT JOIN homework_rule_items_v2 i ON i.rule_id=r.id AND i.user_id=r.user_id
          WHERE r.user_id=$1 AND r.active=true GROUP BY r.id ORDER BY r.title`,[uid]),
   many('SELECT * FROM task_recurrence_rules_v2 WHERE user_id=$1 AND active=true ORDER BY title',[uid])
  ]);
 }
 res.json({from:q.from,to:q.to,tasks,homework,occurrences,rules,homeworkRules,taskRecurrenceRules});
});

router.post('/tasks',async(req,res)=>{
 const b=parse(taskSchema,req.body),uid=req.session.userId,id=uuid(),key=requestIdempotencyKey(req);
 if(b.origin==='homework'&&!key)throw badRequest('숙제에서 생성하는 할 일은 중복 방지 키가 필요해요.');
 if(b.homework_item_id){
  if(b.origin!=='homework'||!key)throw badRequest('숙제 연결 할 일은 중복 방지 키와 숙제 유형이 필요해요.');
  const homeworkItem=await one('SELECT id FROM homework_items_v2 WHERE id=$1 AND user_id=$2',[b.homework_item_id,uid]);
  if(!homeworkItem)throw badRequest('연결할 숙제 항목을 찾을 수 없어요.');
 }
 const insert=async(client)=>{
  if(b.homework_item_id){
   // Serialize different retry keys for the same homework item before checking for its task.
   await client.query('SELECT id FROM homework_items_v2 WHERE id=$1 AND user_id=$2 FOR UPDATE',[b.homework_item_id,uid]);
   const existing=(await client.query('SELECT * FROM task_items_v2 WHERE user_id=$1 AND homework_item_id=$2 FOR UPDATE',[uid,b.homework_item_id])).rows[0];
   if(existing)return {row:existing,created:false};
  }
  const row=(await client.query('INSERT INTO task_items_v2(id,user_id,title,description,task_kind,status,priority,planned_date,start_time,duration_minutes,deadline,fixed_time,all_day,origin,origin_ref,homework_item_id,sort_order) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *',
   [id,uid,b.title,b.description,b.task_kind,b.status,b.priority,b.planned_date,b.start_time,b.duration_minutes,b.deadline,b.fixed_time,b.all_day,b.origin,b.origin_ref,b.homework_item_id,b.sort_order])).rows[0];
  await client.query("INSERT INTO planning_events_v2(id,user_id,entity_type,entity_id,event_type,payload,idempotency_key) VALUES($1,$2,'task',$3,'created',$4,$5)",
   [uuid(),uid,id,JSON.stringify({status:b.status,title:b.title}),'task-created:'+id]);
  return {row,created:true};
 };
 let result;
 if(key){
  result=await tx(async client=>{
   await lockIdempotency(client,uid,key);
   const prior=await existingIdempotent(client,uid,key,'task','task_items_v2');
   if(prior)return {row:prior,created:false};
   const created=await insert(client);
   await client.query('INSERT INTO planning_idempotency_v2(user_id,request_key,entity_type,entity_id) VALUES($1,$2,$3,$4) ON CONFLICT(user_id,request_key) DO NOTHING',[uid,key,'task',created.row.id]);
   return created;
  });
 } else result=await tx(insert);
 res.status(result.created?201:200).json(result.row);
});
router.patch('/tasks/:id/status',async(req,res)=>{
 const b=parse(z.object({status:z.enum(taskStatuses),reason:zText(500).default('')}),req.body),uid=req.session.userId;
 const row=await tx(async c=>{
  const old=(await c.query('SELECT * FROM task_items_v2 WHERE id=$1 AND user_id=$2 FOR UPDATE',[req.params.id,uid])).rows[0];
  if(!old)throw notFound('할 일을 찾을 수 없어요.');
  const updated=(await c.query("UPDATE task_items_v2 SET status=$3,completed_at=CASE WHEN $3='completed' THEN COALESCE(completed_at,now()) ELSE NULL END,updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING *",[old.id,uid,b.status])).rows[0];
  if(old.origin==='legacy'){
   await c.query('UPDATE tasks SET completed=$3,dropped=$4,updated_at=now() WHERE id=$1 AND user_id=$2',[old.id,uid,b.status==='completed',b.status==='cancelled']);
  }
  await c.query("INSERT INTO planning_events_v2(id,user_id,entity_type,entity_id,event_type,payload) VALUES($1,$2,'task',$3,'status_changed',$4)",[uuid(),uid,old.id,JSON.stringify({from:old.status,to:b.status,reason:b.reason})]);
  return updated;
 });
 res.json(row);
});
router.post('/homework',async(req,res)=>{
 const b=parse(homeworkSchema,req.body),uid=req.session.userId,id=uuid(),key=requestIdempotencyKey(req);
 if(b.source==='scan'&&!key)throw badRequest('스캔 숙제는 중복 등록 방지 키가 필요해요.');
 const assignedOn=b.assigned_on??todayKST();
 let dueOn=b.due_on;
 if(b.academy_occurrence_id){
  const academy=await one("SELECT id,local_date::text AS academy_date FROM schedule_occurrences_v2 WHERE id=$1 AND user_id=$2 AND category='academy' AND status<>'cancelled'",[b.academy_occurrence_id,uid]);
  if(!academy)throw badRequest('연결할 학원 일정을 찾을 수 없어요.');
  if(b.status==='no_homework'){
   dueOn=null;
  } else {
   const earliest=addDays(assignedOn,1),latest=addDays(academy.academy_date,-1);
   if(earliest>latest)throw badRequest('숙제를 등록한 다음 날부터 학원 전날까지 배정할 날짜가 없어요.');
   dueOn=dueOn??latest;
   if(dueOn<earliest||dueOn>latest)throw badRequest('숙제 마감은 입력 다음 날부터 연결된 학원 전날까지만 설정할 수 있어요.');
  }
 } else if(['assigned','in_progress'].includes(b.status)) {
  throw badRequest('숙제를 배정하려면 먼저 연결된 학원 일정을 지정해 주세요.');
 }
 const materialIds=[...new Set([b.material_id,...b.items.map(x=>x.material_id)].filter(Boolean))];
 if(materialIds.length){ const ownedMaterials=await many('SELECT id FROM materials WHERE id=ANY($1::uuid[]) AND user_id=$2',[materialIds,uid]); if(ownedMaterials.length!==materialIds.length)throw badRequest('연결할 자료 중 찾을 수 없거나 접근할 수 없는 자료가 있어요.'); }
 const result=await tx(async c=>{
  if(key){
   await lockIdempotency(c,uid,key);
   const prior=await existingIdempotent(c,uid,key,'homework','homework_assignments_v2');
   if(prior){
    const oldItems=(await c.query('SELECT * FROM homework_items_v2 WHERE assignment_id=$1 AND user_id=$2 ORDER BY item_order',[prior.id,uid])).rows;
    return {...prior,items:oldItems};
   }
  }
  const h=(await c.query('INSERT INTO homework_assignments_v2(id,user_id,title,subject,status,material_id,academy_occurrence_id,assigned_on,due_on,source,source_ref,notes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',
   [id,uid,b.title,b.subject,b.status,b.material_id,b.academy_occurrence_id,assignedOn,dueOn,b.source,b.source_ref,b.notes])).rows[0];
  const items=[];
  for(let i=0;i<b.items.length;i++){
   const x=b.items[i],itemId=uuid();
   const item=(await c.query('INSERT INTO homework_items_v2(id,user_id,assignment_id,material_id,title,item_order,task_kind,duration_minutes,range_kind,range_from,range_to,ranges,target) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *',
    [itemId,uid,id,x.material_id,x.title,i,x.task_kind,x.duration_minutes,x.range_kind,x.range_from,x.range_to,JSON.stringify(x.ranges.length?x.ranges:(x.range_kind!=='none'&&(x.range_from!==null||x.range_to!==null)?[{kind:x.range_kind,from:x.range_from,to:x.range_to,unit:'',label:'',values:[],metadata:{}}]:[])),JSON.stringify(x.target)])).rows[0];
   items.push(item);
   if(['assigned','in_progress'].includes(b.status)){
    const taskTitle=x.title?b.title+' · '+x.title:b.title;
    const task=(await c.query("INSERT INTO task_items_v2(id,user_id,title,task_kind,duration_minutes,deadline,origin,origin_ref,homework_item_id) VALUES($1,$2,$3,$4,$5,CASE WHEN $6::date IS NULL THEN NULL ELSE (($6::date + time '23:59:00') AT TIME ZONE 'Asia/Seoul') END,'homework',$7,$8) RETURNING *",
     [uuid(),uid,taskTitle,x.task_kind,x.duration_minutes,dueOn,id,itemId])).rows[0];
    await c.query("INSERT INTO planning_events_v2(id,user_id,entity_type,entity_id,event_type,payload) VALUES($1,$2,'task',$3,'homework_task_created',$4)",
     [uuid(),uid,task.id,JSON.stringify({homeworkId:id,homeworkItemId:itemId})]);
   }
  }
  await c.query("INSERT INTO planning_events_v2(id,user_id,entity_type,entity_id,event_type,payload,idempotency_key) VALUES($1,$2,'homework',$3,'created',$4,$5)",
   [uuid(),uid,id,JSON.stringify({status:b.status,itemCount:items.length}),'homework-created:'+id]);
  if(key)await c.query('INSERT INTO planning_idempotency_v2(user_id,request_key,entity_type,entity_id) VALUES($1,$2,$3,$4)',[uid,key,'homework',id]);
  return {...h,items};
 });
 res.status(201).json(result);
});

router.post('/homework-rules',async(req,res)=>{
 const b=parse(homeworkRuleSchema,req.body),uid=req.session.userId,id=uuid();
 if(b.academy_schedule_rule_id){ const academyRule=await one('SELECT id FROM schedule_rules_v2 WHERE id=$1 AND user_id=$2',[b.academy_schedule_rule_id,uid]); if(!academyRule)throw badRequest('연결할 학원 일정 규칙을 찾을 수 없어요.'); }
 const materialIds=[...new Set(b.items.map(x=>x.material_id).filter(Boolean))];
 if(materialIds.length){ const ownedMaterials=await many('SELECT id FROM materials WHERE user_id=$1 AND id=ANY($2::uuid[])',[uid,materialIds]); if(ownedMaterials.length!==materialIds.length)throw badRequest('연결할 자료 중 찾을 수 없거나 접근할 수 없는 자료가 있어요.'); }
 const result=await tx(async client=>{
  const rule=(await client.query('INSERT INTO homework_rules_v2(id,user_id,title,weekdays,timezone,academy_schedule_rule_id,starts_on,ends_on,source,source_ref) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *',
   [id,uid,b.title,b.weekdays,b.timezone,b.academy_schedule_rule_id,b.starts_on,b.ends_on,b.source,b.source_ref])).rows[0];
  const items=[];
  for(let i=0;i<b.items.length;i++){const x=b.items[i];items.push((await client.query('INSERT INTO homework_rule_items_v2(id,user_id,rule_id,material_id,title,item_order,duration_minutes,start_times,day_minutes,range_kind,range_from,range_to,ranges,target) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *',
   [uuid(),uid,id,x.material_id,x.title,i,x.duration_minutes,JSON.stringify(x.start_times),JSON.stringify(x.day_minutes),x.range_kind,x.range_from,x.range_to,JSON.stringify(x.ranges.length?x.ranges:(x.range_kind!=='none'&&(x.range_from!==null||x.range_to!==null)?[{kind:x.range_kind,from:x.range_from,to:x.range_to,unit:'',label:'',values:[],metadata:{}}]:[])),JSON.stringify(x.target)])).rows[0]);}
  return {...rule,items};
 });
 res.status(201).json(result);
});
router.post('/task-recurrence-rules',async(req,res)=>{
 const b=parse(taskRecurrenceSchema,req.body),uid=req.session.userId,id=uuid();
 const row=await one('INSERT INTO task_recurrence_rules_v2(id,user_id,title,description,weekdays,recurrence,starts_on,ends_on,start_time,duration_minutes,priority,source,source_ref) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *',
  [id,uid,b.title,b.description,b.weekdays,JSON.stringify(b.recurrence),b.starts_on,b.ends_on,b.start_time,b.duration_minutes,b.priority,b.source,b.source_ref]);
 res.status(201).json(row);
});

router.post('/schedule/rules',async(req,res)=>{
 const b=parse(ruleSchema,req.body),uid=req.session.userId,id=uuid();
 const row=await one('INSERT INTO schedule_rules_v2(id,user_id,title,category,timezone,recurrence,starts_on,ends_on,start_time,end_time,all_day,location,color,source,source_ref) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *',
 [id,uid,b.title,b.category,b.timezone,JSON.stringify(b.recurrence),b.starts_on,b.ends_on,b.start_time,b.end_time,b.all_day,b.location,b.color,b.source,b.source_ref]);
 res.status(201).json(row);
});
router.post('/schedule/occurrences',async(req,res)=>{
 const b=parse(z.object({
  occurrence_key:z.string().min(1).max(240),rule_id:zUuidOrNull.default(null),title:zTitle(220,'일정 이름'),category:zText(40).default('personal'),
  local_date:zDate,start_time:zTimeOrNull.default(null),end_time:zTimeOrNull.default(null),all_day:z.boolean().default(false),
  location:zText(180).default(''),color:zText(32).default(''),source:zText(40).default('manual'),source_ref:zText(180).default(''),
  metadata:z.record(z.string(),z.unknown()).default({})
 }).superRefine((v,ctx)=>{if(!v.all_day&&(!v.start_time||!v.end_time||v.end_time<=v.start_time))ctx.addIssue({code:'custom',path:['end_time'],message:'시간을 확인해 주세요.'});}),req.body);
 const uid=req.session.userId;
 if(b.rule_id){ const rule=await one('SELECT id FROM schedule_rules_v2 WHERE id=$1 AND user_id=$2',[b.rule_id,uid]); if(!rule)throw badRequest('연결할 일정 규칙을 찾을 수 없어요.'); }
 const row=await one('INSERT INTO schedule_occurrences_v2(id,user_id,rule_id,occurrence_key,title,category,local_date,start_time,end_time,all_day,location,color,source,source_ref,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT(user_id,occurrence_key) DO UPDATE SET occurrence_key=EXCLUDED.occurrence_key RETURNING *',
 [uuid(),uid,b.rule_id,b.occurrence_key,b.title,b.category,b.local_date,b.start_time,b.end_time,b.all_day,b.location,b.color,b.source,b.source_ref,JSON.stringify(b.metadata)]);
 res.status(201).json(row);
});

const assignmentInput=z.object({
 from:zDate,to:zDate,replan:z.boolean().default(false),allow_break_continuation:z.boolean().default(true),
 periods:z.array(z.object({start:zTimeOrNull,end:zTimeOrNull.default(null),focusEnd:zTimeOrNull.default(null),label:zText(40).default('')})).default([])
}).superRefine((v,ctx)=>{
 if(v.to<v.from)ctx.addIssue({code:'custom',path:['to'],message:'조회 종료일을 확인해 주세요.'});
 if(v.periods.some(p=>!p.start))ctx.addIssue({code:'custom',path:['periods'],message:'교시 시작 시간을 확인해 주세요.'});
});

async function createAssignmentPlan(uid,input){
 const settings=userSettings(await getUser(uid));
 const managed=settings.managed?.on?settings.managed:null;
 const managedTimes=Array.isArray(managed?.times)?managed.times.filter(x=>Array.isArray(x)&&x[0]&&x[1]):[];
 const [taskRows,occurrenceRows,plannedRows,focusStats,dailyStats,subjectExams,subjectFocus,academyEarlyRows,legacyAcademies,oneOffAcademies,cafeVisits]=await Promise.all([
  many(`SELECT t.id,t.title,t.origin,t.task_kind,t.duration_minutes,t.priority,t.planned_date::text AS planned_date,
               t.start_time::text AS start_time,t.fixed_time,t.all_day,
               EXISTS (SELECT 1 FROM task_checks tc WHERE tc.task_id=legacy_task.id AND tc.result='moved') AS was_postponed,
                CASE WHEN EXISTS (SELECT 1 FROM task_checks tc WHERE tc.task_id=legacy_task.id AND tc.result='moved')
                  THEN legacy_task.due_date::text
                  ELSE COALESCE((t.deadline AT TIME ZONE 'Asia/Seoul')::date::text,(legacy_task.deadline AT TIME ZONE 'Asia/Seoul')::date::text,legacy_task.due_date::text) END AS task_due_date,
               h.assigned_on::text AS input_date,h.due_on::text AS homework_due_date,
               COALESCE(NULLIF(h.subject,''),NULLIF(a.subject,''),'') AS subject,
               a.deadline::date::text AS exam_deadline,
               o.local_date::text AS academy_date,
               EXISTS (
                 SELECT 1 FROM tasks rt
                 JOIN academy_homework_links l ON l.user_id=rt.user_id AND l.routine_id=rt.routine_id
                 JOIN recurring_events re ON re.id=l.academy_event_id AND re.user_id=l.user_id
                 WHERE rt.id=t.id AND rt.user_id=t.user_id AND re.category IN ('학원','academy')
               ) AS routine_homework
          FROM task_items_v2 t
          LEFT JOIN homework_items_v2 hi ON hi.id=t.homework_item_id AND hi.user_id=t.user_id
          LEFT JOIN homework_assignments_v2 h ON h.id=hi.assignment_id AND h.user_id=t.user_id
          LEFT JOIN schedule_occurrences_v2 o ON o.id=h.academy_occurrence_id AND o.user_id=h.user_id
          LEFT JOIN tasks legacy_task ON legacy_task.id=t.id AND legacy_task.user_id=t.user_id
          LEFT JOIN assessments a ON a.id=legacy_task.assessment_id AND a.user_id=legacy_task.user_id
         WHERE t.user_id=$1 AND t.status IN ('todo','in_progress')
           AND ($4::boolean OR t.start_time IS NULL)
           AND (t.planned_date IS NULL OR t.planned_date BETWEEN $2 AND $3 OR (t.deadline AT TIME ZONE 'Asia/Seoul')::date BETWEEN $2 AND $3)
         ORDER BY CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,t.created_at`,
   [uid,input.from,input.to,input.replan]),
  many(`SELECT id,rule_id,local_date::text AS date,title,category,all_day,start_time::text AS start_time,end_time::text AS end_time
          FROM schedule_occurrences_v2
         WHERE user_id=$1 AND local_date BETWEEN $2 AND $3 AND status<>'cancelled'
         ORDER BY local_date,start_time`,[uid,input.from,input.to]),
  many(`SELECT planned_date::text AS date,title,start_time::text AS start_time,duration_minutes,all_day
          FROM task_items_v2
         WHERE user_id=$1 AND status IN ('todo','in_progress') AND planned_date BETWEEN $2 AND $3
           AND (start_time IS NOT NULL OR all_day=true)`,[uid,input.from,input.to]),
  planningFocusByHour(uid),
  planningDailyStudyStats(uid,input.from,input.to),
  many(`SELECT subject,min(deadline)::date::text AS exam_date FROM assessments
    WHERE user_id=$1 AND status<>'submitted' AND deadline BETWEEN $2::date AND $3::date
    GROUP BY subject`,[uid,input.from,addDays(input.to,90)]),
  planningFocusBySubjectHour(uid),
  many(`SELECT event_id,date::text AS date,to_char(ended_at AT TIME ZONE 'Asia/Seoul','HH24:MI') AS actual_end
    FROM academy_early WHERE user_id=$1 AND date BETWEEN $2::date AND $3::date`,[uid,input.from,input.to]).catch(()=>[]),
  many(`SELECT id,title,weekday,start_time::text AS start_time,end_time::text AS end_time,valid_from::text AS valid_from,valid_until::text AS valid_until
    FROM recurring_events WHERE user_id=$1 AND category IN ('학원','academy')`,[uid]).catch(()=>[]),
  many(`SELECT id,title,date::text AS date,start_time::text AS start_time,end_time::text AS end_time
    FROM weekly_schedule_entries WHERE user_id=$1 AND category IN ('학원','academy') AND date BETWEEN $2::date AND $3::date`,[uid,input.from,input.to]).catch(()=>[]),
  many(`SELECT entered_at,error_minutes FROM cafe_visits WHERE user_id=$1 AND entered_at>now()-interval '45 days' AND error_minutes<=15 ORDER BY entered_at DESC LIMIT 80`,[uid]).catch(()=>[])
 ]);
 const earlyByEventDate=new Map();
 for(const x of academyEarlyRows)earlyByEventDate.set(String(x.event_id)+'|'+String(x.date),String(x.actual_end).slice(0,5));
 const toMinutes=value=>{const [h,m]=String(value).slice(0,5).split(':').map(Number);return h*60+m;};
 const toHHMM=value=>{const n=((Math.round(value)%1440)+1440)%1440;return String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');};
 const dateAtKST=value=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value));
 const hmAtKST=value=>new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value));
 const deltasByEvent=new Map();
 for(const visit of cafeVisits){
  const visitDate=dateAtKST(visit.entered_at),visitMinute=toMinutes(hmAtKST(visit.entered_at))-15;
  const wd=new Date(visitDate+'T12:00:00+09:00').getDay();
  let best=null;
  for(const event of legacyAcademies){
   if(Number(event.weekday)!==wd||(event.valid_from&&String(event.valid_from).slice(0,10)>visitDate)||(event.valid_until&&String(event.valid_until).slice(0,10)<visitDate))continue;
   const delta=visitMinute-toMinutes(event.end_time);
   if(Math.abs(delta)>90)continue;
   if(!best||Math.abs(delta)<Math.abs(best.delta))best={id:event.id,delta};
  }
  if(best){const key=String(best.id);(deltasByEvent.get(key)??(deltasByEvent.set(key,[]),deltasByEvent.get(key))).push(best.delta);}
 }
 const medianDelta=new Map([...deltasByEvent].filter(([,values])=>values.length>=2).map(([key,values])=>{
  const sorted=[...values].sort((a,b)=>a-b);return [key,Math.max(-45,Math.min(60,sorted[Math.floor(sorted.length/2)]))];
 }));
 const entryCandidates=occurrenceRows.filter(row=>row.category==='academy'&&!row.all_day&&row.end_time).map(row=>({id:row.rule_id??row.id,title:row.title,date:row.date,start_time:row.start_time,end_time:row.end_time}));
 for(const event of legacyAcademies){
  for(let date=input.from;date<=input.to;date=addDays(date,1)){
   const wd=new Date(date+'T12:00:00+09:00').getDay();
   if(Number(event.weekday)!==wd||(event.valid_from&&String(event.valid_from).slice(0,10)>date)||(event.valid_until&&String(event.valid_until).slice(0,10)<date))continue;
   entryCandidates.push({id:event.id,title:event.title,date,start_time:event.start_time,end_time:event.end_time});
  }
 }
 for(const event of oneOffAcademies)entryCandidates.push({id:event.id,title:event.title,date:event.date,start_time:event.start_time,end_time:event.end_time});
 /** @type {any[]} */
 const entryPlans=[];
 const seenEntryPlans=new Set();
 for(const row of entryCandidates){
  const key=String(row.date)+'|'+String(row.title);
  if(seenEntryPlans.has(key))continue;
  seenEntryPlans.add(key);
  const learned=medianDelta.get(String(row.id))??0;
  const actualEnd=earlyByEventDate.get(String(row.id)+'|'+String(row.date))??toHHMM(toMinutes(row.end_time)+learned);
  const plan=greenLampEntryPlan(row.date,actualEnd,15);
  if(plan)entryPlans.push({academyTitle:row.title,academyDate:row.date,academyEnd:actualEnd,...plan});
 }
 const busy /** @type {Record<string,{start:string,end:string,title?:string}[]>} */ = Object.create(null);
 const addBusy=(/** @type {string} */ date,/** @type {string} */ start,/** @type {string} */ end,/** @type {string} */ title)=>{
  if(!date)return;
  (busy[date]??=[]).push({start,end,title});
 };
 for(const row of occurrenceRows){
  if(row.all_day||!row.start_time||!row.end_time)addBusy(row.date,'00:00','23:59',row.title);
  else {
   const learnedEnd=entryPlans.find(x=>x.academyDate===row.date&&x.academyTitle===row.title)?.academyEnd;
   addBusy(row.date,row.start_time.slice(0,5),learnedEnd??row.end_time.slice(0,5),row.title);
  }
 }
 for(const row of plannedRows){
  if(row.all_day){addBusy(row.date,'00:00','23:59',row.title);continue;}
  const [h,m]=row.start_time.split(':').map(Number),start=h*60+m,end=Math.min(1439,start+Number(row.duration_minutes||30));
  const hh=String(Math.floor(end/60)).padStart(2,'0'),mm=String(end%60).padStart(2,'0');
  addBusy(row.date,row.start_time.slice(0,5),hh+':'+mm,row.title);
 }
 // Before each academy, compare the actual free interval with the 15-minute rule.
 // If it is 15 minutes or less, reserve the whole interval for immediate departure.
 const academyStartCandidates=entryCandidates.filter(x=>x.start_time&&x.end_time);
 const preAcademyPlans=[];
 const seenAcademyStarts=new Set();
 for(const academy of academyStartCandidates){
  const key=[academy.date,academy.title,String(academy.start_time).slice(0,5)].join('|');
  if(seenAcademyStarts.has(key))continue;
  seenAcademyStarts.add(key);
  const startMinute=toMinutes(academy.start_time);
  const departureMinute=startMinute;
  const priorCommitments=(busy[academy.date]??[]).filter(x=>x.title!==academy.title);
  const overlapsDeparture=priorCommitments.some(x=>toMinutes(x.start)<departureMinute&&toMinutes(x.end)>departureMinute);
  const previousEnd=overlapsDeparture?departureMinute:priorCommitments
    .map(x=>toMinutes(x.end))
    .filter(end=>end<=departureMinute)
    .reduce((latest,end)=>Math.max(latest,end),0);
  const plan=academyBeforeClassPlan(academy.date,academy.start_time,toHHMM(previousEnd),15,15);
  if(!plan)continue;
  preAcademyPlans.push({academyTitle:academy.title,academyDate:academy.date,...plan});
  const toHHMMMinute=value=>String(Math.floor(value/60)).padStart(2,'0')+':'+String(value%60).padStart(2,'0');
  // The academy itself is unavailable for study; older recurring academy rows may
  // not have been mirrored into schedule_occurrences_v2, so reserve them here too.
  const blockedFrom=plan.location==='green_square'?plan.departureTime:plan.breakStart;
  addBusy(academy.date,blockedFrom,academy.end_time.slice(0,5),academy.title+' · 이동/수업');
 }
 // Homework should follow the last school/academy class of the day whenever a later slot exists.
 const afterByDate={};
 for(const row of occurrenceRows){
  if(!['school','academy'].includes(String(row.category||'').toLowerCase())||!row.end_time)continue;
  const learnedEnd=entryPlans.find(x=>x.academyDate===row.date&&x.academyTitle===row.title)?.academyEnd;
  const end=toMinutes(learnedEnd??row.end_time);
  afterByDate[row.date]=Math.max(afterByDate[row.date]??0,end);
 }
 for(const academy of academyStartCandidates){
  const actualEnd=entryPlans.find(x=>x.academyDate===academy.date&&x.academyTitle===academy.title)?.academyEnd??academy.end_time;
  const end=toMinutes(actualEnd);
  afterByDate[academy.date]=Math.max(afterByDate[academy.date]??0,end);
 }
 // Sunday 22:00–23:50 is reserved for flexible catch-up work; fixed daily vocab stays fixed.
 const blockedForFlexible={};
 for(let date=input.from;date<=input.to;date=addDays(date,1)){
  if(weekdayOf(date)===0)blockedForFlexible[date]=[{start:'22:00',end:'23:50'}];
 }
 // Apply weekday-specific managed availability after academy break calculations.
 if(managedTimes.length){
  for(let date=input.from;date<=input.to;date=addDays(date,1)){
   const allowed=managed?.days?.[String(weekdayOf(date))];
   if(!Array.isArray(allowed))continue;
   managedTimes.forEach(([start,end],index)=>{
    if(!allowed.includes(index+1))addBusy(date,start,end,'관리형 사용 불가 교시');
   });
  }
 }
 const estimatePairs=taskRows.filter(row=>!row.start_time&&!row.all_day).map(row=>({subject:row.subject??'',taskKind:row.task_kind??'normal'}));
 const estimates=await planningTaskEstimates(uid,estimatePairs);
 const examBySubject=new Map(subjectExams.filter(x=>x.subject).map(x=>[String(x.subject),String(x.exam_date).slice(0,10)]));
 const planningToday=todayKST();
 const dayDistance=(date)=>Math.max(0,Math.ceil((Date.parse(date+'T00:00:00Z')-Date.parse(planningToday+'T00:00:00Z'))/86400000));
 const tasks=taskRows.filter(row=>!row.start_time&&!row.all_day).map(row=>{
  const subject=String(row.subject??'');
  const examDate=row.exam_deadline?String(row.exam_deadline).slice(0,10):(examBySubject.get(subject)??'');
  const daysToExam=examDate?dayDistance(examDate):null;
  const dueDate=String(row.homework_due_date??row.task_due_date??input.to).slice(0,10);
  // The query aliases homework_assignments_v2.assigned_on as input_date.
  // Read that row field here; an unbound homeworkInputDate caused assignment/apply to throw at runtime.
  const homeworkInputDate=row.input_date?String(row.input_date).slice(0,10):undefined;
  const routineHomework=Boolean(row.routine_homework);
  // Legacy routines create their homework slot on the day before the linked class.
  // Use the next day as the academy date so the deadline remains the task's own due day.
  const linkedAcademyDate=row.academy_date??(routineHomework?addDays(dueDate,1):undefined);
  const titleLooksLikeHomework=/숙제|과제/.test(String(row.title??''));
  const isHomework=Boolean(homeworkInputDate||routineHomework||titleLooksLikeHomework||row.origin==='homework');
  // Legacy homework rows may have a due date but no homework-assignment relation.
  // Treat the current planning day as their first eligible day instead of dropping
  // them into the ordinary-task queue or delaying them by one extra day.
  const effectiveHomeworkInputDate=homeworkInputDate??(isHomework?addDays(input.from,-1):undefined);
  const daysToDue=dayDistance(dueDate);
  const estimate=estimates[subject+'|'+String(row.task_kind??'normal')];
  const storedMinutes=Number(row.duration_minutes)||30;
  return {
   id:row.id,title:row.title,kind:row.task_kind,subject,homework:isHomework,
   inputDate:effectiveHomeworkInputDate,academyDate:linkedAcademyDate,
   // planned_date is a placement preference, not an availability start. The deadline may require an earlier day.
   availableFrom:homeworkInputDate??input.from,dueDate,
   durationMinutes:storedMinutes===30&&estimate?.minutes?estimate.minutes:storedMinutes,
   priority:row.priority==='high'?3:row.priority==='low'?1:2,
   subjectPriority:daysToExam==null?0:Math.max(0,60-daysToExam),
   urgencyScore:Math.max(daysToExam==null?0:Math.max(0,(row.exam_deadline?120:80)-daysToExam*2),Math.max(0,60-daysToDue)),
   focusByHour:subjectFocus[subject]??{},
   // Re-run original placement rules after postponing an incomplete task; do not pin it to tomorrow.
   manualDate:row.was_postponed?undefined:(row.planned_date??undefined)
  };
 });
 /** @type {Record<number,number>} */
 const focusByHour={};
 for(const [hour,stat] of Object.entries(focusStats))focusByHour[Number(hour)]=Number(stat.score);
 const studyMinutesByDate={...(dailyStats.studyMinutesByDate??{})};
 for(const row of plannedRows){if(row.date)studyMinutesByDate[row.date]=(studyMinutesByDate[row.date]??0)+Number(row.duration_minutes||30);}
 const result=assignPlanningTasks(tasks,{
  from:input.from,to:input.to,busy,focusByHour,
  dailyMaxMinutes:dailyStats.dailyMaxMinutes,studyMinutesByDate,
  now:{date:kstDate(new Date()),time:kstTime(new Date())},
  allowBreakContinuation:input.allow_break_continuation,
  entryStarts:entryPlans.map(x=>({date:x.date,time:x.entryTime})),
   afterByDate,
   blockedForFlexible,
   ...(input.periods.length
     ? {periods:input.periods}
     : managedTimes.length
       ? {periods:managedTimes.map(([start,end],i)=>({start,end,focusEnd:end,label:'교시 '+(i+1)}))}
       : {}),
 });
 const placements=result.placements.map(p=>{
  const before=preAcademyPlans
   .filter(x=>x.date===p.date&&x.location==='green_square'&&p.start>=x.breakStart&&p.end<=x.departureTime)
   .sort((a,b)=>a.departureTime.localeCompare(b.departureTime))[0];
  if(before)return {...p,location:'green_square',reason:before.reason};
  const relevant=entryPlans.filter(x=>x.date===p.date&&x.entryTime<=p.start).sort((a,b)=>a.entryTime.localeCompare(b.entryTime)).at(-1);
  if(!relevant)return p;
  return {...p,location:relevant.location,reason:relevant.reason};
 });
 return {...result,placements,from:input.from,to:input.to,entryPlans,preAcademyPlans};
}

router.post('/assignment/preview',async(req,res)=>{
 const input=parse(assignmentInput,req.body),result=await createAssignmentPlan(req.session.userId,input);
 res.json(result);
});
router.post('/assignment/apply',async(req,res)=>{
 const input=parse(assignmentInput,req.body),uid=req.session.userId;
 const result=await withAdvisoryLock(`task-placement:${uid}`,async()=>{
  if(input.replan){
   // Clear mirrored legacy times too, so tasks that cannot be placed do not retain stale times in the old UI.
   await exec(`UPDATE tasks SET start_time=NULL,updated_at=now()
     WHERE user_id=$1 AND id IN (SELECT id FROM task_items_v2 WHERE user_id=$1 AND origin='legacy'
       AND status IN ('todo','in_progress') AND fixed_time=false
       AND (planned_date IS NULL OR planned_date BETWEEN $2 AND $3 OR (deadline AT TIME ZONE 'Asia/Seoul')::date BETWEEN $2 AND $3) AND start_time IS NOT NULL)`,[uid,input.from,input.to]);
   // Clear only the time. Keep planned_date as the earliest allowed date so future work
   // cannot be pulled forward merely because another task was completed early.
   await exec(`UPDATE task_items_v2 t SET
       planned_date=CASE WHEN EXISTS (SELECT 1 FROM task_checks tc WHERE tc.task_id=t.id AND tc.result='moved') THEN NULL ELSE t.planned_date END,
       start_time=NULL,updated_at=now()
     WHERE t.user_id=$1 AND t.status IN ('todo','in_progress') AND t.fixed_time=false
       AND (t.planned_date IS NULL OR t.planned_date BETWEEN $2 AND $3 OR (t.deadline AT TIME ZONE 'Asia/Seoul')::date BETWEEN $2 AND $3
         OR EXISTS (SELECT 1 FROM task_checks tc WHERE tc.task_id=t.id AND tc.result='moved'))
       AND (t.start_time IS NOT NULL OR EXISTS (SELECT 1 FROM task_checks tc WHERE tc.task_id=t.id AND tc.result='moved'))`,[uid,input.from,input.to]);
  }
  const plan=await createAssignmentPlan(uid,input);
  // Retire only legacy auto-generated prep reminders from the previous implementation.
  await exec(`UPDATE tasks SET dropped=true,updated_at=now() WHERE user_id=$1 AND description LIKE '[INFOtype:auto-green-square-prep]%' AND NOT completed AND NOT dropped`,[uid]);
  const applied=[];
  await tx(async client=>{
   for(const p of plan.placements){
    const row=(await client.query(`UPDATE task_items_v2 SET planned_date=$3,start_time=$4::time,updated_at=now()
      WHERE id=$1 AND user_id=$2 AND status IN ('todo','in_progress') AND start_time IS NULL
        AND (planned_date IS NULL OR planned_date<=$3 OR ((deadline AT TIME ZONE 'Asia/Seoul')::date < planned_date AND (deadline AT TIME ZONE 'Asia/Seoul')::date >= $3)) RETURNING id,title,planned_date,start_time,duration_minutes,origin`,
     [p.taskId,uid,p.date,p.start])).rows[0];
    if(!row)continue;
    if(row.origin==='legacy'){
     await client.query('UPDATE tasks SET due_date=$3,start_time=$4,updated_at=now() WHERE id=$1 AND user_id=$2',[row.id,uid,p.date,p.start]);
    }
    applied.push(row);
    await client.query(`INSERT INTO planning_events_v2(id,user_id,entity_type,entity_id,event_type,payload)
      VALUES($1,$2,'task',$3,'auto_assigned',$4)`,
     [uuid(),uid,row.id,JSON.stringify({date:p.date,start:p.start,end:p.end,reason:p.reason,location:p.location??null})]);
   }
  });
  const unplacedReasons=[...new Set(plan.unplaced.map(x=>x.reason))].slice(0,2);
  const message=applied.length
   ? applied.length+'개 할 일을 빈 시간에 배정했어요.'+(plan.unplaced.length?' · '+plan.unplaced.length+'개 미배정: '+unplacedReasons.join(', '):'')
   : '배정할 수 있는 빈 시간이 없어요.'+(plan.unplaced.length?' 미배정 사유: '+unplacedReasons.join(', '):'');
  return {from:plan.from,to:plan.to,applied,unplaced:plan.unplaced,entryPlans:plan.entryPlans,skipped:plan.placements.length-applied.length,message};
 });
 res.json(result);
});


router.patch('/homework-items/:id/progress',async(req,res)=>{
 const b=parse(z.object({completed:z.boolean().optional(),completed_ranges:z.array(zInt(0,100000)).optional()}),req.body);
 const uid=req.session.userId;
 const result=await tx(async client=>{
  const item=(await client.query(`SELECT i.*,h.id AS parent_id,h.status AS parent_status
    FROM homework_items_v2 i JOIN homework_assignments_v2 h ON h.id=i.assignment_id AND h.user_id=i.user_id
    WHERE i.id=$1 AND i.user_id=$2 FOR UPDATE OF i,h`,[req.params.id,uid])).rows[0];
  if(!item)throw notFound('숙제 항목을 찾을 수 없어요.');
  const ranges=Array.isArray(item.ranges)?item.ranges:[];
  const completedRanges=b.completed===true?ranges.map((_,i)=>i):[...new Set(b.completed_ranges??(b.completed===false?[]:item.completed_ranges??[]))].sort((a,b)=>a-b);
  if(completedRanges.some(i=>i<0||i>=ranges.length))throw badRequest('완료할 범위 번호가 올바르지 않아요.');
  const isComplete=ranges.length?completedRanges.length===ranges.length:b.completed===true;
  const started=completedRanges.length>0||isComplete;
  const updated=(await client.query(`UPDATE homework_items_v2 SET completed_ranges=$3,completed_at=CASE WHEN $4 THEN COALESCE(completed_at,now()) ELSE NULL END,updated_at=now()
    WHERE id=$1 AND user_id=$2 RETURNING *`,[item.id,uid,JSON.stringify(completedRanges),isComplete])).rows[0];
  await client.query(`UPDATE task_items_v2 SET status=$3,completed_at=CASE WHEN $3='completed' THEN COALESCE(completed_at,now()) ELSE NULL END,updated_at=now()
    WHERE user_id=$1 AND homework_item_id=$2 AND status NOT IN ('cancelled','skipped')`,
   [uid,item.id,isComplete?'completed':started?'in_progress':'todo']);
  const counts=(await client.query(`SELECT count(*)::int AS total,
    count(*) FILTER (WHERE completed_at IS NOT NULL)::int AS done,
    count(*) FILTER (WHERE completed_at IS NOT NULL OR completed_ranges <> '[]'::jsonb)::int AS started
    FROM homework_items_v2 WHERE assignment_id=$1 AND user_id=$2`,[item.parent_id,uid])).rows[0];
  const assignmentStatus=Number(counts.total)>0&&Number(counts.done)===Number(counts.total)?'completed':Number(counts.started)>0?'in_progress':item.parent_status==='draft'?'draft':'assigned';
  await client.query(`UPDATE homework_assignments_v2 SET status=$3,completed_at=CASE WHEN $3='completed' THEN COALESCE(completed_at,now()) ELSE NULL END,updated_at=now()
    WHERE id=$1 AND user_id=$2`,[item.parent_id,uid,assignmentStatus]);
  await client.query(`INSERT INTO planning_events_v2(id,user_id,entity_type,entity_id,event_type,payload)
    VALUES($1,$2,'homework_item',$3,'progress_updated',$4)`,
   [uuid(),uid,item.id,JSON.stringify({completed:isComplete,completedRanges,assignmentStatus})]);
  return {item:updated,assignmentStatus};
 });
 res.json(result);
});

export default router;
