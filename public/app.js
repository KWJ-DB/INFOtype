import { startAuthentication, startRegistration } from '/vendor/@simplewebauthn/browser/esm/index.js';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const view = $('#view');
const modalBackdrop = $('#modal-backdrop');
const modalCard = $('#modal-card');
const modalBody = $('#modal-body');
const state = {
  csrfToken: '', user: null, data: null, view: 'dashboard', search: '',
  calendarMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  calendarSelected: dateKST(), scheduleDate: dateKST(), schoolFetched: null, mealFetched: null, schoolWeek: null, mealWeek: null, schoolChanges: null, weeklySchedule: [], appleEvents: [], appleCalendars: [], appleCalendarConnected: false, appleCalendarSync: null,
  googleFiles: [], driveFiles: [], mailMessages: [], mailProvider: 'gmail', mailLoaded: false, previewRenderer: null, previewAnimation: null, currentModal: null,
};
const NAV = {
  dashboard: ['대시보드', 'TODAY · YOUR PERSONAL OVERVIEW', '오늘 해야 할 일부터 마감이 가까운 일까지 한눈에 확인해요.'],
  schedule: ['일정 · 타임테이블', 'SCHEDULE & TIME BLOCKING', '예상 소요시간을 바탕으로 일정에 시간을 배정하고 빈 시간을 찾아요.'],
  school: ['학교 시간표 · 급식', 'SCHOOL LIFE', '학교 시간표와 급식 정보를 연결하거나 직접 정리할 수 있어요.'],
  assignments: ['수행평가', 'ASSESSMENTS & DEADLINES', '제출 마감, 진행률, 반영 비율과 보고서 첨부를 관리해요.'],
  projects: ['프로젝트', 'PROJECT SPACE', '시작일을 기준으로 경과 일수를 계산하고 매일 기록을 남겨요.'],
  files: ['파일 · Google Drive', 'DRIVE NATIVE FILES', '파일은 Google Drive에 바로 저장하고 원본을 직접 불러와요.'],
  mail: ['메일함', 'MAIL INBOX', 'Gmail과 iCloud 메일을 한곳에서 확인해요.'],
  grades: ['성적 분석', 'GRADE CALCULATOR', '학년과 학기별 필기·수행 반영 비율로 성적을 계산해요.'],
  calendar: ['캘린더', 'CALENDAR', '일정과 마감일을 월간 보기로 확인하고 Apple 캘린더로 내보내요.'],
  integrations: ['연결된 서비스', 'CONNECTED SERVICES', '외부 계정을 공식 인증 흐름으로 연결하고 알림을 설정해요.'],
  security: ['보안 설정', 'ACCOUNT & SECURITY', '패스키, 계정 복구, 세션과 데이터 연결 상태를 관리해요.'],
};

function dateKST(date = new Date()) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Seoul', year:'numeric', month:'2-digit', day:'2-digit' }).format(date);
  return p;
}
function isoMonth(date) { return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}`; }
function toLocalInputDate(date = new Date()) { return dateKST(date); }
function fmtDate(value, options = {}) {
  if (!value) return '날짜 미정';
  const d = new Date(`${value}T12:00:00+09:00`);
  if (Number.isNaN(d.getTime())) return value;
  return new Intl.DateTimeFormat('ko-KR', { month:'long', day:'numeric', weekday: options.weekday ? 'short' : undefined, timeZone:'Asia/Seoul' }).format(d);
}
function fmtLongDate(value) {
  if (!value) return '';
  const d = new Date(`${value}T12:00:00+09:00`);
  return new Intl.DateTimeFormat('ko-KR',{year:'numeric',month:'long',day:'numeric',weekday:'long',timeZone:'Asia/Seoul'}).format(d);
}
function shortDate(value) { return value ? value.slice(5).replace('-', '.') : '미정'; }
function daysBetween(start, end = dateKST()) {
  if (!start) return 0;
  const a = Date.parse(`${start}T12:00:00Z`), b = Date.parse(`${end}T12:00:00Z`);
  return Math.max(1, Math.floor((b-a)/86400000)+1);
}
function timeLabel(time) { return time ? time : '시간 미정'; }
function minutesLabel(minutes) { const m = Number(minutes || 0); if (m < 60) return `${m}분`; return `${Math.floor(m/60)}시간${m%60?` ${m%60}분`:''}`; }
function bytesLabel(size) { const n=Number(size||0); if(n<1024)return `${n} B`; if(n<1024*1024)return `${(n/1024).toFixed(1)} KB`; if(n<1024**3)return `${(n/1024**2).toFixed(1)} MB`;return `${(n/1024**3).toFixed(1)} GB`; }
function esc(v) { return String(v ?? '').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function attr(v) { return esc(v).replace(/`/g,'&#96;'); }
function datePlus(days, from = dateKST()) { const d = new Date(`${from}T12:00:00+09:00`); d.setDate(d.getDate()+days); return dateKST(d); }
function inDays(date, count) { const n=Math.round((Date.parse(`${date}T12:00:00Z`)-Date.parse(`${dateKST()}T12:00:00Z`))/86400000);return n<=count; }
function weightedScore(g) { return Math.round((Number(g.written_score||0)*Number(g.written_weight||0)/100 + Number(g.performance_score||0)*Number(g.performance_weight||0)/100)*10)/10; }
function gradeAvg(grades) { return grades.length ? Math.round(grades.reduce((s,g)=>s+weightedScore(g),0)/grades.length*10)/10 : 0; }
function sortTask(a,b) { return `${a.due_date} ${a.start_time||'99:99'}`.localeCompare(`${b.due_date} ${b.start_time||'99:99'}`); }
function isToday(value) { return value === dateKST(); }
function escapedAttr(value) { return attr(value); }

async function api(url, options = {}) {
  const headers = new Headers(options.headers || {});
  const hasBody = options.body !== undefined && options.body !== null;
  if (hasBody && !(options.body instanceof FormData) && !(options.body instanceof Blob) && typeof options.body !== 'string') {
    headers.set('Content-Type', 'application/json'); options.body = JSON.stringify(options.body);
  }
  if (state.csrfToken && !['GET','HEAD','OPTIONS'].includes((options.method||'GET').toUpperCase())) headers.set('x-csrf-token',state.csrfToken);
  const response = await fetch(url,{credentials:'same-origin',...options,headers});
  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json') ? await response.json() : await response.text();
  if (!response.ok) {
    if (response.status===401 && payload?.code==='AUTH_REQUIRED') showAuth();
    throw new Error(payload?.error || (typeof payload==='string'?payload:'요청에 실패했습니다.'));
  }
  return payload;
}
async function getCsrf() { const response=await fetch('/api/auth/csrf',{credentials:'same-origin'});const data=await response.json();state.csrfToken=data.csrfToken; }
async function loadData() {
  await getCsrf();
  const [me, data] = await Promise.all([api('/api/me'),api('/api/bootstrap')]);
  state.user=me;state.data=data;
  $('#profile-phone').textContent=me.phone || '개인 계정';
  $('#avatar-mark').textContent=(me.phone||'IT').replace(/[^0-9]/g,'').slice(-2)||'IT';
  $('#nav-task-count').textContent=String(data.tasks.filter(t=>!t.completed).length);
  $('#auth-screen').hidden=true;$('#app-shell').hidden=false;
  state.view = NAV[location.hash.slice(1)] ? location.hash.slice(1) : state.view;
  renderView();
  if (['schedule','calendar'].includes(state.view)) loadAppleEvents(datePlus(-14),datePlus(60),false).catch(()=>{});
  if (me.passkeyCount===0) openPasskeyRequired();
}
function showAuth() {
  state.user=null;state.data=null;state.view='dashboard';state.csrfToken='';$('#app-shell').hidden=true;$('#auth-screen').hidden=false;
  $('#phone-input').value='';$('#dob-input').value='';$('#setup-secret-input').value='';
}
function toast(message, kind='') {
  const node=document.createElement('div');node.className=`toast ${kind}`;node.innerHTML=`<span class="toast-dot"></span><span>${esc(message)}</span>`;$('#toast-stack').append(node);
  window.setTimeout(()=>node.remove(),4300);
}
function closeModal() {
  if (state.previewRenderer) { try { state.previewRenderer.dispose(); } catch {} state.previewRenderer=null; }
  if (state.previewAnimation) cancelAnimationFrame(state.previewAnimation);state.previewAnimation=null;
  modalBackdrop.hidden=true;modalBody.innerHTML='';state.currentModal=null;modalCard.classList.remove('modal-wide');
}
function openModal(title, body, options={}) {
  closeModal();$('#modal-title').textContent=title;$('#modal-eyebrow').textContent=options.eyebrow||'INFOTYPE WORKSPACE';modalBody.innerHTML=body;modalBackdrop.hidden=false;
  if(options.wide)modalCard.classList.add('modal-wide');state.currentModal=options.type||null;$('#modal-close').hidden=state.currentModal==='passkey-required';
  const focusable=$('input,select,textarea,button',modalBody);if(focusable)requestAnimationFrame(()=>focusable.focus());
}
function pageHeading(key, extraActions='') {
  const [title,kicker,desc]=NAV[key];
  return `<section class="view-heading"><div><div class="it-eyebrow">${esc(kicker)}</div><h1>${esc(title)}</h1><p>${esc(desc)}</p></div><div class="view-heading-actions">${extraActions}</div></section>`;
}
function panel(title, subtitle, content, options={}) {
  return `<section class="panel ${options.span||'span-12'} ${options.className||''}" ${options.id?`id="${attr(options.id)}"`:''}><div class="panel-header"><div class="panel-heading-group"><h2 class="section-title">${title}</h2>${subtitle?`<p class="panel-subtitle">${subtitle}</p>`:''}</div>${options.action?`<div class="panel-header-actions">${options.action}</div>`:''}</div>${content}</section>`;
}
function emptyState(title, description, buttonLabel='', action='') {
  return `<div class="empty-state"><span class="empty-symbol">＋</span><strong>${esc(title)}</strong><p>${esc(description)}</p>${buttonLabel?`<button class="btn btn-secondary" type="button" data-action="${attr(action)}">${esc(buttonLabel)}</button>`:''}</div>`;
}
function fileKind(file) {
  const ext=(file.extension||file.original_name.split('.').pop()||'').toLowerCase();
  if(['png','jpg','jpeg','gif','webp','avif','bmp'].includes(ext))return 'image';
  if(ext==='stl')return 'stl';
  if(['pdf'].includes(ext))return 'pdf';
  if(['py','js','ts','tsx','jsx','html','css','json','md','txt','c','cpp','h','java','ino','scad','xml','yaml','yml','csv','sql','sh','go','rs'].includes(ext))return 'code';
  if(['doc','docx','ppt','pptx','xls','xlsx'].includes(ext))return 'office';
  return 'file';
}
function fileIcon(file) { return ({image:'▧',stl:'◈',pdf:'PDF',code:'</>',office:'DOC',file:(file.extension||'FILE').toUpperCase().slice(0,4)})[fileKind(file)] || 'FILE'; }
function fileCard(file) {
  const kind=fileKind(file);const preview=kind==='image'?`<img src="/api/files/${attr(file.id)}/content" alt="" loading="lazy">`:kind==='code'?`<pre>${esc(file.original_name.split('.').pop().toUpperCase())}\n${esc(file.original_name.slice(0,24))}</pre>`:`<span>${esc(fileIcon(file))}</span>`;
  return `<button class="file-tile" type="button" data-action="preview-file" data-id="${attr(file.id)}" data-search="${attr((file.original_name+' '+kind).toLowerCase())}"><div class="file-preview-tile">${preview}</div><div class="file-tile-body"><div class="file-name" title="${attr(file.original_name)}">${esc(file.original_name)}</div><div class="file-info"><span>${kind==='stl'?'3D 모델':kind==='code'?'코드':kind==='image'?'이미지':kind==='pdf'?'PDF 문서':kind==='office'?'문서':'파일'}</span><span>${bytesLabel(file.size)}</span></div></div></button>`;
}
function taskRow(task, options={}) {
  return `<div class="list-row" data-search="${attr((task.title+' '+task.category+' '+task.description).toLowerCase())}"><button type="button" class="round-check ${task.completed?'is-done':''}" data-action="toggle-task" data-id="${attr(task.id)}" aria-label="${task.completed?'완료 취소':'완료 표시'}">${task.completed?'✓':''}</button><div class="list-row-main"><div class="list-row-title ${task.completed?'done-text':''}">${esc(task.title)}</div><div class="list-row-sub">${esc(task.category||'개인')} · ${task.start_time?esc(task.start_time)+' · ':''}${minutesLabel(task.duration_minutes)} · ${fmtDate(task.due_date)}</div></div><div class="row-actions">${task.priority==='high'?'<span class="status-pill danger">우선</span>':''}<button class="btn btn-sm" data-action="edit-task" data-id="${attr(task.id)}" type="button">수정</button>${options.delete!==false?`<button class="btn btn-sm btn-quiet" data-action="delete-task" data-id="${attr(task.id)}" type="button" aria-label="삭제">삭제</button>`:''}</div></div>`;
}
function projectCard(project) {
  const elapsed=daysBetween(project.start_date);
  const overdue=project.due_date && project.due_date<dateKST() && project.status!=='done';
  return `<article class="project-card" data-search="${attr((project.title+' '+project.description).toLowerCase())}"><div class="project-card-top"><span class="project-symbol">◇</span><span class="status-pill ${overdue?'danger':project.status==='done'?'success':project.status==='paused'?'warning':''}">${overdue?'마감 지남':project.status==='done'?'완료':project.status==='paused'?'일시 중지':'진행 중'}</span></div><h3 class="project-title">${esc(project.title)}</h3><p class="project-description">${esc(project.description||'프로젝트 설명을 추가해 보세요.')}</p><div class="project-meta"><span>시작 ${shortDate(project.start_date)}</span><span>경과 ${elapsed}일째</span><span>마감 ${shortDate(project.due_date)}</span></div><div class="progress-block"><div class="progress-labels"><span>전체 진행도</span><strong>${Number(project.progress||0)}%</strong></div><div class="progress-track"><span class="progress-fill" style="--progress:${Number(project.progress||0)}%"></span></div></div><div class="project-footer"><span class="text-sm muted">${state.data.files.filter(f=>f.project_id===project.id).length+(state.driveFiles||[]).filter(f=>f.projectId===project.id).length}개 파일</span><div class="row-actions"><button class="btn btn-sm" data-action="project-log" data-id="${attr(project.id)}">오늘 기록</button><button class="btn btn-sm" data-action="edit-project" data-id="${attr(project.id)}">관리</button></div></div></article>`;
}
function assessmentCard(a) {
  const files=[...state.data.files.filter(f=>f.assessment_id===a.id),...(state.driveFiles||[]).filter(f=>f.assessmentId===a.id)];const overdue=a.deadline&&a.deadline<dateKST()&&a.status!=='submitted';
  return `<article class="assessment-card" data-search="${attr((a.title+' '+a.subject).toLowerCase())}"><div class="assessment-main"><h3 class="assessment-title">${esc(a.title)}</h3><div class="assessment-meta">${esc(a.subject)} · ${a.school_year}학년 ${a.semester}학기 · ${a.deadline?`마감 ${fmtDate(a.deadline)}`:'마감일 미정'}</div><div class="progress-block"><div class="progress-labels"><span>${a.status==='submitted'?'제출 완료':`진행률${a.report_required?' · 보고서 필수':''}`}</span><strong>${Number(a.progress)}%</strong></div><div class="progress-track"><span class="progress-fill ${a.status==='submitted'?'is-light':''}" style="--progress:${Number(a.progress)}%"></span></div></div><div class="assessment-meta">첨부 ${files.length}개${a.score!==null?` · 점수 ${a.score}점`:''} ${overdue?'· 마감 지남':''}</div><div class="row-actions" style="margin-top:10px"><button class="btn btn-sm" data-action="assessment-progress" data-id="${attr(a.id)}">진행 +10%</button><button class="btn btn-sm" data-action="assessment-upload" data-id="${attr(a.id)}">보고서 첨부</button>${a.status!=='submitted'?`<button class="btn btn-sm btn-primary" data-action="assessment-submit" data-id="${attr(a.id)}">제출 마감</button>`:`<span class="status-pill success">${a.submitted_at?'제출됨':'완료'}</span>`}<button class="btn btn-sm btn-quiet" data-action="edit-assessment" data-id="${attr(a.id)}">수정</button></div></div><div class="assessment-weight">${Number(a.weight)}%</div></article>`;
}
function gradeRowHTML(g) {
  return `<tr data-search="${attr(g.subject.toLowerCase())}"><td>${esc(g.subject)}</td><td class="num">${Number(g.written_score)}</td><td class="num">${Number(g.performance_score)}</td><td class="num">${Number(g.written_weight)}%</td><td class="num">${Number(g.performance_weight)}%</td><td class="num"><strong>${weightedScore(g).toFixed(1)}</strong></td><td><button type="button" class="btn btn-sm btn-quiet" data-action="delete-grade" data-id="${attr(g.id)}">삭제</button></td></tr>`;
}
function selectedYearSemester(grades) {
  const setting=state.data.settings||{};const year=Number(setting.defaultSchoolYear||3),semester=Number(setting.defaultSemester||1);
  const years=[...new Set(grades.map(g=>Number(g.school_year)))].sort((a,b)=>b-a);return {year:years.includes(year)?year:(years[0]||year),semester};
}
function renderDashboard() {
  const d=state.data,today=d.today||dateKST();const tomorrow=d.tomorrow||datePlus(1);const tasks=d.tasks;
  const todayTasks=tasks.filter(t=>t.due_date===today).sort(sortTask);const tomorrowTasks=tasks.filter(t=>t.due_date===tomorrow&&!t.completed).sort(sortTask);
  const project=d.projects.filter(p=>p.status==='active');const approaching=d.assessments.filter(a=>a.status!=='submitted'&&a.deadline&&a.deadline>=today).sort((a,b)=>a.deadline.localeCompare(b.deadline)).slice(0,3);
  const stats=`<section class="stats-grid"><article class="stat-card"><div class="stat-topline"><span>전체 파일</span><span class="stat-icon">▤</span></div><div class="stat-value">${d.summary.fileCount}</div><div class="stat-foot">보관함에 저장된 파일</div></article><article class="stat-card stat-card-featured"><div class="stat-topline"><span>내일 일정</span><span class="stat-icon">◷</span></div><div class="stat-value">${tomorrowTasks.length}<span style="font-size:15px">개</span></div><div class="stat-foot">${tomorrowTasks.length?`첫 일정 ${tomorrowTasks[0].start_time||'시간 미정'}`:'등록된 할 일이 없어요'}</div></article><article class="stat-card"><div class="stat-topline"><span>진행 중 프로젝트</span><span class="stat-icon">◇</span></div><div class="stat-value">${project.length}</div><div class="stat-foot">${project.filter(p=>p.due_date&&p.due_date<=datePlus(3)).length}개 마감 임박</div></article><article class="stat-card"><div class="stat-topline"><span>수행평가 평균 진행률</span><span class="stat-icon">✓</span></div><div class="stat-value">${d.summary.assessmentProgress}<span style="font-size:15px">%</span></div><div class="stat-foot">${d.assessments.filter(a=>a.status!=='submitted').length}개 진행 중</div></article></section>`;
  const todayContent=todayTasks.length?`<div class="stack-list">${todayTasks.slice(0,6).map(t=>taskRow(t,{delete:false})).join('')}</div>`:emptyState('오늘 등록된 일정이 없어요','새 할 일을 만들거나, 내일 일정을 미리 정리해 보세요.','일정 추가','open-task');
  const tomorrowContent=tomorrowTasks.length?`<div class="stack-list">${tomorrowTasks.slice(0,5).map(t=>`<div class="list-row"><div class="list-row-main"><div class="list-row-title">${esc(t.title)}</div><div class="list-row-sub">${t.start_time?esc(t.start_time)+' · ':''}${minutesLabel(t.duration_minutes)} · ${esc(t.category)}</div></div><span class="status-pill">예정</span></div>`).join('')}</div>`:emptyState('아직 내일 일정이 없어요','하루를 미리 정리해 두면 마음이 한결 가벼워져요.','내일 일정 만들기','open-tomorrow-task');
  const projContent=project.length?`<div class="project-grid">${project.slice(0,2).map(projectCard).join('')}</div>`:emptyState('첫 프로젝트를 만들어 보세요','개인 제작, 학교 탐구, 동아리 활동을 단계별로 기록할 수 있어요.','프로젝트 만들기','open-project');
  const dueContent=approaching.length?`<div class="stack-list">${approaching.map(a=>`<div class="list-row"><div class="list-row-main"><div class="list-row-title">${esc(a.title)}</div><div class="list-row-sub">${esc(a.subject)} · ${fmtDate(a.deadline)}</div><div class="progress-track" style="margin-top:8px"><span class="progress-fill" style="--progress:${a.progress}%"></span></div></div><span class="status-pill ${a.deadline<=datePlus(2)?'warning':''}">${a.progress}%</span></div>`).join('')}</div>`:emptyState('다가오는 수행평가가 없어요','수행평가를 등록하면 마감일과 진행률을 추적할 수 있어요.','수행평가 추가','open-assessment');
  return `${pageHeading('dashboard',`<span class="status-pill">${fmtLongDate(today)}</span><button class="btn btn-primary" data-action="open-task">＋ 일정 추가</button>`)}${stats}<div class="dashboard-grid">${panel('오늘의 일정','등록한 시간과 예상 소요시간',todayContent,{span:'span-7',action:`<button class="btn btn-sm" data-nav="schedule">전체 일정 ↗</button>`})}${panel('내일 미리보기',fmtDate(tomorrow,{weekday:true}),tomorrowContent,{span:'span-5',action:`<button class="btn btn-sm" data-action="open-tomorrow-task">＋ 추가</button>`})}${panel('프로젝트','시작일부터 오늘까지의 진행 기록',projContent,{span:'span-7',action:`<button class="btn btn-sm" data-nav="projects">모두 보기 ↗</button>`})}${panel('다가오는 수행평가','마감과 진행률',dueContent,{span:'span-5',action:`<button class="btn btn-sm" data-nav="assignments">관리 ↗</button>`})}${panel('빠른 작업','자주 쓰는 작업을 바로 열어요',`<div class="action-row"><button class="btn" data-action="open-task">＋ 할 일</button><button class="btn" data-action="open-project">＋ 프로젝트</button><button class="btn" data-action="open-assessment">＋ 수행평가</button><button class="btn" data-action="upload-files">↑ 파일 업로드</button><button class="btn" data-nav="calendar">▦ 캘린더</button></div>`,{span:'span-12'})}</div>`;
}
function openWeeklyScheduleModal(date,entry=null) {
  const x=entry||{date,title:'',category:'개인',start_time:'',end_time:'',location:''};
  openModal(entry?'주간 고정 일정 수정':'이번 주 고정 일정 추가',`<form id="weekly-schedule-form" data-id="${attr(entry?.id||'')}"><div class="form-grid"><label class="field"><span class="field-label">날짜</span><input class="control" type="date" name="date" value="${attr(x.date||date)}" required></label><label class="field"><span class="field-label">일정 이름</span><input class="control" name="title" value="${attr(x.title)}" placeholder="예: 수학 학원, 영어 회화" maxlength="180" required></label><label class="field"><span class="field-label">분류</span><select class="control" name="category"><option ${x.category==='학원'?'selected':''}>학원</option><option ${x.category==='학교'?'selected':''}>학교</option><option ${x.category==='개인'?'selected':''}>개인</option><option ${x.category==='이동'?'selected':''}>이동</option><option ${x.category==='기타'?'selected':''}>기타</option></select></label><label class="field"><span class="field-label">장소 (선택)</span><input class="control" name="location" value="${attr(x.location||'')}" placeholder="장소"></label><label class="field"><span class="field-label">시작 시간</span><input class="control" type="time" name="start_time" value="${attr(x.start_time||'')}"></label><label class="field"><span class="field-label">종료 시간</span><input class="control" type="time" name="end_time" value="${attr(x.end_time||'')}"></label></div><p class="form-help">이 일정은 선택한 날짜에만 적용돼요. 다음 주에는 별도로 바꾸거나 다시 등록할 수 있어요.</p><div class="form-actions"><button type="button" class="btn" data-action="modal-close">취소</button><button type="submit" class="btn btn-primary">저장</button></div></form>`,{wide:true});
}
async function loadWeeklySchedule(from,to) {
  state.weeklySchedule=await api('/api/weekly-schedule?from='+encodeURIComponent(from)+'&to='+encodeURIComponent(to));
  return state.weeklySchedule;
}
function renderSchedule() {
  const date=state.scheduleDate, all=state.data.tasks.filter(t=>t.due_date===date).sort(sortTask), scheduled=all.filter(t=>t.start_time&&!t.completed), totalMinutes=all.filter(t=>!t.completed).reduce((sum,t)=>sum+Number(t.duration_minutes||0),0);
  const apple=(state.appleEvents||[]).filter(e=>e.date===date),wd=new Date(`${date}T12:00:00Z`).getUTCDay();
  const lessons=(state.data.timetable||[]).filter(t=>Number(t.weekday)===wd).sort((a,b)=>Number(a.period)-Number(b.period));
  const recurring=(state.data.recurringEvents||[]).filter(t=>Number(t.weekday)===wd).sort((a,b)=>String(a.start_time).localeCompare(String(b.start_time)));
  const assessments=state.data.assessments.filter(a=>a.deadline===date&&a.status!=='submitted');
  const projects=state.data.projects.filter(p=>p.due_date===date&&p.status!=='done');
  const merged=[...all.map(t=>({time:t.start_time||'',title:t.title,source:'INFOtype',kind:'task',id:t.id,completed:t.completed})),...apple.map(e=>({time:e.time||'',title:e.title,source:e.calendarName||'Apple Calendar',kind:'apple',color:e.color})),...lessons.map(t=>({time:t.start_time||'',title:`${t.period}교시 · ${t.subject}`,source:'학교 시간표',kind:'school'})),...recurring.map(t=>({time:t.start_time||'',title:t.title,source:t.category||'반복 일정',kind:'recurring'})),...assessments.map(a=>({time:'',title:a.title,source:'수행평가 마감',kind:'assessment'})),...projects.map(p=>({time:'',title:p.title,source:'프로젝트 마감',kind:'project'}))].sort((a,b)=>(a.time||'99:99').localeCompare(b.time||'99:99'));
  const mergedList=merged.length?`<div class='stack-list'>${merged.map(it=>`<div class='list-row'><span class='status-pill ${it.kind==='apple'?'success':it.kind==='assessment'?'warning':it.kind==='school'?'':'success'}'>${esc(it.time||'종일')}</span><div class='list-row-main'><div class='list-row-title' ${it.color?`style='border-left:3px solid ${attr(it.color)};padding-left:8px'`:''}>${esc(it.title)}</div><div class='list-row-sub'>${esc(it.source)}</div></div>${it.kind==='task'?`<button class='btn btn-sm' data-action='edit-task' data-id='${attr(it.id)}'>수정</button>`:''}</div>`).join('')}</div>`:emptyState('아직 일정이 없어요','Apple 캘린더를 연결하거나 일정을 추가해 보세요.','일정 추가','open-task');
  const free=all.filter(t=>!t.start_time&&!t.completed).length;
  const nextFrom=nextMondayDate(),weekDays=Array.from({length:7},(_,i)=>{const d=new Date(nextFrom+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+i);return dateKST(d);});
  const weeklyCards=weekDays.map(day=>{
    const dayWd=new Date(day+'T12:00:00Z').getUTCDay();
    const entries=[
      ...state.data.tasks.filter(t=>t.due_date===day&&!t.completed).map(t=>({time:t.start_time||'',title:t.title,source:'할 일'})),
      ...(state.appleEvents||[]).filter(e=>e.date===day).map(e=>({time:e.time||'',title:e.title,source:e.calendarName||'Apple Calendar'})),
      ...(state.data.recurringEvents||[]).filter(t=>Number(t.weekday)===dayWd).map(t=>({time:t.start_time||'',title:t.title,source:t.category||'고정 일정'})),
      ...state.data.assessments.filter(a=>a.deadline===day&&a.status!=='submitted').map(a=>({time:'',title:a.title,source:'수행평가'})),
      ...state.data.projects.filter(p=>p.due_date===day&&p.status!=='done').map(p=>({time:'',title:p.title,source:'프로젝트 마감'}))
    ].sort((a,b)=>(a.time||'99:99').localeCompare(b.time||'99:99'));
    entries.push(...(state.weeklySchedule||[]).filter(e=>e.date===day).map(e=>({time:e.start_time||'',title:e.title,source:e.category||'주간 고정 일정',weeklyId:e.id,location:e.location})));
    const schoolDay=(state.schoolWeek?.days||[]).find(d=>d.date===day);
    const neisRows=(schoolDay?.rows||[]).slice().sort((a,b)=>a.period-b.period);
    const manualLessons=(state.data.timetable||[]).filter(t=>Number(t.weekday)===dayWd).sort((a,b)=>Number(a.period)-Number(b.period));
    entries.push(...(neisRows.length ? neisRows.map(r=>({time:r.period+'교시',title:r.subject,source:'NEIS 학교 시간표'})) : manualLessons.map(t=>({time:t.start_time||String(t.period)+'교시',title:t.subject,source:'저장한 학교 시간표'}))));
    const meal=(state.mealWeek||[]).find(m=>m.date===day)?.meal;
    entries.push(...neisRows.map(r=>({time:r.period+'교시',title:r.subject,source:'NEIS 학교 시간표'})));
    if(meal?.rows?.length)entries.push({time:'점심',title:meal.rows.map(m=>m.menu).join(' · '),source:'학교 급식'});
    return `<section class='panel span-12'><div class='panel-header'><div class='panel-heading-group'><h3 class='section-title'>${esc(fmtDate(day,{weekday:true}))}</h3><p class='panel-subtitle'>${day}</p></div><div class="panel-header-actions"><button class='btn btn-sm' data-action='schedule-set-date' data-date='${day}'>하루 보기</button><button class='btn btn-sm btn-primary' data-action='add-weekly-schedule' data-date='${day}'>＋ 고정 일정</button></div></div>${entries.length?'<div class="stack-list">'+entries.map(e=>'<div class="list-row"><span class="status-pill">'+esc(e.time||'종일')+'</span><div class="list-row-main"><div class="list-row-title">'+esc(e.title)+'</div><div class="list-row-sub">'+esc(e.source)+(e.location?' · '+esc(e.location):'')+'</div></div>'+(e.weeklyId?'<div class="row-actions"><button class="btn btn-sm" data-action="edit-weekly-schedule" data-id="'+attr(e.weeklyId)+'">수정</button><button class="btn btn-sm btn-danger" data-action="delete-weekly-schedule" data-id="'+attr(e.weeklyId)+'">삭제</button></div>':'')+'</div>').join('')+'</div>':emptyState('등록된 일정 없음','이 날짜에 고정 일정을 추가할 수 있어요.','＋ 고정 일정 추가','add-weekly-schedule')}</section>`;
  }).join('');
  return `${pageHeading('schedule',`<button class='btn' data-action='schedule-today'>오늘</button><button class='btn' data-action='apple-calendar-settings'>Apple 캘린더</button><button class='btn' data-action='schedule-fill'>빈 시간에 자동 배정</button><button class='btn btn-primary' data-action='open-task'>＋ 일정 추가</button>`)}<div class='dashboard-grid'>${panel('주간 타임테이블',`학교 수업·학원·고정 일정·할 일을 한 주 단위로 확인해요. · ${weekDays[0]} – ${weekDays[6]}`,weeklyCards,{span:'span-12'})}${panel('통합 타임테이블',`${fmtLongDate(date)} · INFOtype, Apple, 학교, 반복 일정과 마감을 한곳에서 확인해요.`,`<div class='toolbar'><div class='toolbar-left'><input class='control' style='max-width:190px' type='date' id='schedule-date' value='${attr(date)}'></div><div class='toolbar-right'><span class='status-pill'>${merged.length}개 항목</span></div></div>${mergedList}<div class='inline-note' style='margin-top:12px'>Apple 캘린더 ${state.appleCalendarConnected?'연결됨':'미연결'} · ${apple.length}개 일정 표시 · ${lessons.length}개 학교 교시 · ${recurring.length}개 반복 일정</div>`,{span:'span-8'})}${panel('시간 계획','완료되지 않은 INFOtype 할 일 기준',`<div class='grade-big-number'>${Math.floor(totalMinutes/60)}<span style='font-size:15px'>시간</span> ${totalMinutes%60}<span style='font-size:15px'>분</span></div><div class='inline-note' style='margin:14px 0'>${scheduled.length}개 할 일에 시간이 배정되어 있어요. Apple·학교·반복 일정은 빈 시간 계산에서 제외해요.</div><div class='security-item'><div class='security-icon'>◷</div><div class='security-copy'><strong>미배정 할 일</strong><p>${free}개 일정</p></div></div><div class='security-item'><div class='security-icon'></div><div class='security-copy'><strong>Apple 일정</strong><p>${apple.length}개 · 읽기 및 동기화</p></div></div><button class='btn btn-primary btn-full' data-action='schedule-fill'>빈 시간 계산하기</button>`,{span:'span-4'})}${panel('빠른 이동','일정과 연결 서비스를 빠르게 관리해요.',`<div class='action-row'><button class='btn' data-nav='calendar'>전체 캘린더</button><button class='btn' data-nav='school'>학교 시간표·급식</button><button class='btn' data-nav='assignments'>수행평가</button><button class='btn' data-nav='integrations'>Drive · 카카오톡</button></div>`,{span:'span-12'})}</div>`;
}
function renderSchool() {
  const week=state.schoolWeek, meals=state.mealWeek||[], s=state.data.settings||{};
  const dayRows=week?(week.days||[]).filter(d=>{const n=new Date(`${d.date}T12:00:00Z`).getUTCDay();return n>=1&&n<=5;}):[];
  const cards=dayRows.map(day=>{
    const wd=new Date(`${day.date}T12:00:00Z`).getUTCDay(), rows=[...(day.rows||[])].sort((a,b)=>a.period-b.period), meal=meals.find(m=>m.date===day.date)?.meal;
    const lessons=rows.length?rows.map(r=>{const changed=(state.schoolChanges||[]).some(c=>c.date===day.date&&Number(c.period)===Number(r.period));return `<div class='list-row'><span class='status-pill ${changed?'warning':''}'>${r.period}교시</span><div class='list-row-main'><div class='list-row-title'>${esc(r.subject)} ${changed?'<span class="status-pill warning">변경</span>':''}</div><div class='list-row-sub'>${esc(r.className||'')} · ${esc(r.date||'')}</div></div></div>`;}).join(''):`<div class='inline-note'>${esc(day.message||'등록된 시간표가 없어요.')}</div>`;
    const menu=meal?.rows?.length?meal.rows.map(x=>x.menu).join('\n'):(meal?.message||'등록된 급식 정보가 없어요.');
    return `<section class='panel span-12'><div class='panel-header'><div class='panel-heading-group'><h2 class='section-title'>${esc(fmtDate(day.date,{weekday:true}))}</h2><p class='panel-subtitle'>${esc(day.date)}</p></div></div><div class='dashboard-grid'><div class='span-6'><h3 class='assessment-title'>시간표</h3><div class='stack-list'>${lessons}</div></div><div class='span-6'><h3 class='assessment-title'>급식 · 중식</h3><div class='meal-card'><div class='meal-content'><p class='meal-menu'>${esc(menu)}</p><p class='meal-allergens'>${esc(meal?.rows?.[0]?.calories||'')}</p></div></div></div></div></section>`;
  }).join('');
  const changes=state.schoolChanges||[];
  const changedHTML=changes.length?`<div class='stack-list'>${changes.map(c=>`<div class='list-row'><span class='status-pill warning'>변경</span><div class='list-row-main'><div class='list-row-title'>${esc(fmtDate(c.date,{weekday:true}))} · ${c.period}교시</div><div class='list-row-sub'><s>${esc(c.old)}</s> → <strong>${esc(c.new)}</strong></div></div></div>`).join('')}</div>`:emptyState('아직 발견된 변경 시간표가 없어요.',week?(changes.length===0?'이 날짜를 처음 조회했거나 이전 조회와 과목 차이가 없어요. 다시 조회하면 이전 결과와 비교해 변경된 과목을 따로 표시해요.':'변경 없음'):'다음 주를 조회하면 이전에 확인한 시간표와 비교해 변경 항목을 따로 보여줘요.');
  const content=week?(changes.length||dayRows.length?cards:emptyState('다음 주 시간표가 없어요','학교 설정과 날짜를 확인해 주세요.')):emptyState('다음 주 시간표와 급식을 확인하세요','학교 정보, 학년, 반을 설정한 뒤 조회하면 월요일부터 금요일까지 보여줘요.','다음 주 불러오기','fetch-next-school-week');
  return `${pageHeading('school',`<button class='btn' data-action='open-neis-settings'>학교 정보 설정</button><button class='btn btn-primary' data-action='fetch-next-school-week'>다음 주 급식·시간표 조회</button>`)}<div class='dashboard-grid'>${panel('다음 주 학교 일정','월요일부터 금요일까지 날짜별 시간표와 중식을 함께 확인해요.',content,{span:'span-12'})}${panel('변경 시간표','저장된 기본 시간표와 NEIS 다음 주 시간표를 비교해 변경된 과목만 따로 표시해요.',changedHTML,{span:'span-12'})}${panel('학교 연결 상태',`설정 학교: ${esc(s.schoolName||'미설정')}`,`<div class='security-item'><span class='security-icon'>▦</span><div class='security-copy'><strong>${esc(s.schoolName||'학교 이름 미설정')}</strong><p>${esc(({els:'초등학교',mis:'중학교',his:'고등학교'}[s.schoolLevel]||'학교 종류 미설정'))} · ${esc(s.schoolOfficeCode||'교육청 코드 미설정')} · ${esc(s.schoolCode||'학교 코드 미설정')} · ${esc(s.schoolGrade||'학년 미설정')}학년 ${esc(s.schoolClass||'반 미설정')}반</p></div><button class='btn btn-sm' data-action='open-neis-settings'>수정</button></div><div class='inline-note'>변경 비교는 저장된 기본 시간표 기준이에요. 기본 시간표가 비어 있으면 변경 여부를 판별할 수 없어요.</div>`,{span:'span-12'})}</div>`;
}
function renderAssignments() {
  const list=state.data.assessments;const active=list.filter(a=>a.status!=='submitted');const submitted=list.filter(a=>a.status==='submitted');
  const content=list.length?`<div class="section-stack">${list.slice().sort((a,b)=>(a.deadline||'9999').localeCompare(b.deadline||'9999')).map(assessmentCard).join('')}</div>`:emptyState('수행평가를 아직 등록하지 않았어요','마감일과 반영 비율을 등록하면 진행률을 추적할 수 있어요.','수행평가 추가','open-assessment');
  return `${pageHeading('assignments',`<button class="btn btn-primary" data-action="open-assessment">＋ 수행평가 추가</button>`)}<section class="stats-grid"><article class="stat-card"><div class="stat-topline">전체 수행평가</div><div class="stat-value">${list.length}</div><div class="stat-foot">등록된 과제 수</div></article><article class="stat-card"><div class="stat-topline">진행 중</div><div class="stat-value">${active.length}</div><div class="stat-foot">아직 제출되지 않음</div></article><article class="stat-card"><div class="stat-topline">제출 완료</div><div class="stat-value">${submitted.length}</div><div class="stat-foot">완료된 수행평가</div></article><article class="stat-card"><div class="stat-topline">남은 마감</div><div class="stat-value">${list.filter(a=>a.deadline&&a.deadline>=dateKST()&&a.status!=='submitted').length}</div><div class="stat-foot">오늘 이후 마감일 기준</div></article></section><div class="dashboard-grid">${panel('수행평가 목록','진행률은 퍼센트로 관리하며 보고서를 첨부한 뒤 제출 처리할 수 있어요.',content,{span:'span-12'})}${panel('보고서 제출 규칙','보고서 필수로 표시한 항목은 연결된 파일이 있어야 제출 처리돼요.',`<div class="inline-note">‘보고서 첨부’ 버튼에서 파일을 올려 수행평가와 연결해 주세요. 사진·PDF·문서 등을 여러 개 첨부할 수 있어요. 제출 처리 후에도 기록과 첨부 파일은 남아 있어요.</div>`,{span:'span-12'})}</div>`;
}
function renderProjects() {
  const list=state.data.projects;const active=list.filter(p=>p.status==='active');const done=list.filter(p=>p.status==='done');
  return `${pageHeading('projects',`<button class="btn btn-primary" data-action="open-project">＋ 프로젝트 만들기</button>`)}<section class="stats-grid"><article class="stat-card"><div class="stat-topline">전체 프로젝트</div><div class="stat-value">${list.length}</div><div class="stat-foot">기록된 프로젝트</div></article><article class="stat-card"><div class="stat-topline">진행 중</div><div class="stat-value">${active.length}</div><div class="stat-foot">오늘도 이어가는 작업</div></article><article class="stat-card"><div class="stat-topline">완료</div><div class="stat-value">${done.length}</div><div class="stat-foot">마무리된 프로젝트</div></article><article class="stat-card"><div class="stat-topline">오늘 기록</div><div class="stat-value">${(state.data.projectLogsToday||[]).length}</div><div class="stat-foot">오늘 기록을 남긴 프로젝트</div></article></section><div class="dashboard-grid">${panel('내 프로젝트','시작일에서 오늘까지 경과 일수는 매일 자동으로 갱신돼요.',list.length?`<div class="project-grid">${list.map(projectCard).join('')}</div>`:emptyState('첫 프로젝트를 만들어 보세요','작업 파일과 일지를 한곳에 모아 진행 상황을 추적해요.','프로젝트 만들기','open-project'),{span:'span-12'})}${panel('매일 진행 기록','작업 내용과 진행률 변경을 날짜별 일지로 남겨요.',`<div class="inline-note">각 프로젝트의 ‘오늘 기록’을 누르면 오늘 한 일과 진행률을 저장할 수 있어요. 날짜가 바뀌면 새 날짜의 기록으로 쌓이며, 프로젝트 시작일은 자동 변경되지 않아요.</div>`,{span:'span-12'})}</div>`;
}
function driveFileKind(file) {
  const name=String(file.name||'').toLowerCase(),mime=String(file.mimeType||'');
  if(mime.startsWith('image/'))return 'image';
  if(mime==='application/pdf'||name.endsWith('.pdf'))return 'pdf';
  if(name.endsWith('.stl'))return 'stl';
  if(/\.(py|js|ts|tsx|jsx|html|css|json|md|txt|c|cpp|h|java|ino|scad|xml|yaml|yml|csv|sql|sh)$/.test(name))return 'code';
  if(/\.(doc|docx|xls|xlsx|ppt|pptx|odt|ods|odp)$/.test(name)||mime.includes('document')||mime.includes('spreadsheet')||mime.includes('presentation'))return 'office';
  return 'file';
}
function renderFiles() {
  const files=state.driveFiles||[],legacy=state.data.files||[],connected=Boolean(state.data.integrations.google);
  const count=kind=>files.filter(f=>driveFileKind(f)===kind).length;
  const rows=files.length?'<div class="stack-list">'+files.map(file=>{
    const kind=driveFileKind(file);
    return '<div class="list-row"><span class="security-icon">'+(kind==='image'?'▧':kind==='stl'?'◇':kind==='pdf'?'PDF':kind==='code'?'&lt;/&gt;':'▤')+'</span><div class="list-row-main"><div class="list-row-title">'+esc(file.name)+'</div><div class="list-row-sub">'+esc(file.mimeType||'파일')+' · '+bytesLabel(file.size)+' · '+(file.modifiedTime?fmtDate(String(file.modifiedTime).slice(0,10)):'Drive')+'</div></div><button class="btn btn-sm" data-action="preview-drive-file" data-id="'+attr(file.id)+'">미리보기</button><a class="btn btn-sm" href="/api/integrations/google/files/'+encodeURIComponent(file.id)+'/content" download>다운로드</a><a class="btn btn-sm" href="'+attr(file.webViewLink||'#')+'" target="_blank" rel="noopener">Drive에서 열기</a><button class="btn btn-sm btn-danger" data-action="delete-drive-file" data-id="'+attr(file.id)+'">삭제</button></div>';
  }).join('')+'</div>':emptyState(connected?'Drive에 파일이 없어요.':'Google Drive가 아직 연결되지 않았어요.',connected?'아래에서 파일을 올리면 Drive에 바로 저장돼요.':'Drive 연결 후 기존 Drive 파일을 바로 불러올 수 있어요.',connected?'파일 업로드':'Google Drive 연결',connected?'upload-files':'connect-google');
  const projects=state.data.projects.map(p=>'<option value="'+attr(p.id)+'">'+esc(p.title)+'</option>').join('');
  const assessments=state.data.assessments.map(a=>'<option value="'+attr(a.id)+'">'+esc(a.subject)+' · '+esc(a.title)+'</option>').join('');
  const uploader=connected?'<form id="file-upload-form" class="dropzone" enctype="multipart/form-data"><span class="dropzone-icon">↥</span><h3>Drive에 바로 저장</h3><p>파일 본문은 INFOtype 서버 디스크나 파일 DB에 보관하지 않아요. 업로드 요청 처리 중에만 메모리에서 전달돼요.</p><input id="file-input" name="files" type="file" multiple required><div class="form-grid" style="width:100%;text-align:left;margin-top:14px"><div class="form-field"><label for="upload-project">프로젝트 연결 (선택)</label><select id="upload-project" name="project_id" class="control"><option value="">연결 안 함</option>'+projects+'</select></div><div class="form-field"><label for="upload-assessment">수행평가 연결 (선택)</label><select id="upload-assessment" name="assessment_id" class="control"><option value="">연결 안 함</option>'+assessments+'</select></div></div><div class="form-actions"><button class="btn btn-primary" type="submit">Drive에 저장</button></div></form>':'<div class="empty-state"><span class="empty-symbol">G</span><strong>Google Drive를 먼저 연결해 주세요.</strong><p>연결한 뒤에는 파일을 Drive에서 바로 불러오고 업로드도 Drive로 바로 보냅니다.</p><button class="btn btn-primary" data-action="connect-google">Google Drive 연결</button></div>';
  const legacyRows=legacy.length?'<div class="inline-note">'+legacy.length+'개의 기존 파일이 이전 INFOtype 보관소에 남아 있어요. 새 업로드는 여기에 저장하지 않으며, 기존 파일은 삭제하지 않았어요.</div><div class="stack-list">'+legacy.map(file=>'<div class="list-row"><span class="security-icon">▤</span><div class="list-row-main"><div class="list-row-title">'+esc(file.original_name)+'</div><div class="list-row-sub">기존 보관 파일 · '+bytesLabel(file.size)+'</div></div><button class="btn btn-sm" data-action="preview-file" data-id="'+attr(file.id)+'">열기</button></div>').join('')+'</div>':emptyState('기존 INFOtype 보관소에 파일이 없어요.','새 파일은 Google Drive에 저장됩니다.');
  return pageHeading('files','<button class="btn" data-action="refresh-drive-files">↻ Drive 새로고침</button><button class="btn btn-primary" data-action="'+(connected?'upload-files':'connect-google')+'">'+(connected?'↑ Drive에 업로드':'Google Drive 연결')+'</button>')+'<section class="stats-grid"><article class="stat-card"><div class="stat-topline">Drive 파일</div><div class="stat-value">'+files.length+'</div><div class="stat-foot">Google Drive 원본</div></article><article class="stat-card"><div class="stat-topline">사진</div><div class="stat-value">'+count('image')+'</div><div class="stat-foot">Drive에서 미리보기</div></article><article class="stat-card"><div class="stat-topline">STL 모델</div><div class="stat-value">'+count('stl')+'</div><div class="stat-foot">3D 파일</div></article><article class="stat-card"><div class="stat-topline">코드 파일</div><div class="stat-value">'+count('code')+'</div><div class="stat-foot">텍스트 파일</div></article></section><div class="dashboard-grid">'+panel('Google Drive 파일','여기 표시되는 파일은 Drive 원본입니다. 서버 보관소에 복사할 필요가 없어요.','<div class="toolbar"><span class="status-pill">'+(connected?'Drive 연결됨':'연결 필요')+' · '+files.length+'개 파일</span><div class="toolbar-right"><input class="control" id="drive-file-search" placeholder="Drive 파일 이름 검색" style="max-width:220px"><select id="drive-file-filter" class="inline-select"><option value="all">모든 파일</option><option value="image">사진</option><option value="pdf">PDF</option><option value="stl">STL</option><option value="code">코드</option><option value="office">문서</option></select></div></div><div id="drive-file-grid-area">'+rows+'</div>',{span:'span-12'})+panel('Drive에 직접 업로드','새 업로드 파일은 Google Drive에 저장하고 INFOtype 파일 저장소에는 저장하지 않습니다.',uploader,{span:'span-12'})+panel('기존 파일','이전 버전의 파일은 자동 삭제하거나 이동하지 않았어요.',legacyRows,{span:'span-12'})+'</div>';
}
function renderGrades() {
  const all=state.data.grades;const {year,semester}=selectedYearSemester(all);const gradeList=all.filter(g=>Number(g.school_year)===year&&Number(g.semester)===semester);const average=gradeAvg(gradeList);
  const yearOptions=[...new Set([1,2,3,...all.map(g=>Number(g.school_year))])].sort((a,b)=>a-b).map(y=>`<option value="${y}" ${y===year?'selected':''}>${y}학년</option>`).join('');
  const rows=gradeList.length?`<div class="grade-table-wrap"><table class="data-table"><thead><tr><th>과목</th><th>필기 점수</th><th>수행 점수</th><th>필기 비율</th><th>수행 비율</th><th>산출 점수</th><th></th></tr></thead><tbody>${gradeList.map(gradeRowHTML).join('')}</tbody></table></div>`:emptyState('이 학기 성적이 없어요','과목별 점수와 반영 비율을 넣으면 가중 평균을 계산해요.','성적 입력','open-grade');
  return `${pageHeading('grades',`<button class="btn btn-primary" data-action="open-grade">＋ 성적 입력</button>`)}<div class="dashboard-grid">${panel('학년 · 학기 선택','필기 비율과 수행 비율의 합은 반드시 100%여야 해요.',`<div class="toolbar"><div class="toolbar-left"><select class="inline-select" id="grade-year">${yearOptions}</select><select class="inline-select" id="grade-semester"><option value="1" ${semester===1?'selected':''}>1학기</option><option value="2" ${semester===2?'selected':''}>2학기</option></select></div><span class="status-pill">${gradeList.length}개 과목</span></div><div style="display:flex;align-items:end;justify-content:space-between;gap:12px;padding:17px 0"><div><div class="it-eyebrow">WEIGHTED AVERAGE</div><div class="grade-big-number">${average.toFixed(1)}<span style="font-size:16px">점</span></div><p class="panel-subtitle">현재 선택한 학년과 학기의 과목 평균</p></div><div class="status-pill">과목별 가중 평균</div></div>${rows}`,{span:'span-8'})}${panel('산출 방식','학교의 실제 반영 비율을 입력해야 정확해요.',`<div class="security-item"><span class="security-icon">1</span><div class="security-copy"><strong>필기 점수 × 필기 비율</strong><p>예: 90점 × 40% = 36점</p></div></div><div class="security-item"><span class="security-icon">2</span><div class="security-copy"><strong>수행 점수 × 수행 비율</strong><p>예: 95점 × 60% = 57점</p></div></div><div class="security-item"><span class="security-icon">3</span><div class="security-copy"><strong>두 점수를 더해 산출</strong><p>예: 36 + 57 = 93점</p></div></div><div class="inline-note">수행평가의 ‘진행률’과 ‘획득 점수’는 서로 달라요. 성적에는 받은 점수를, 수행평가에는 작업 진행 퍼센트를 기록해요.</div>`,{span:'span-4'})}${panel('전체 기록','입력한 학년별 성적 이력',all.length?`<div class="stack-list">${all.map(g=>`<div class="list-row"><div class="list-row-main"><div class="list-row-title">${esc(g.subject)}</div><div class="list-row-sub">${g.school_year}학년 ${g.semester}학기 · 필기 ${g.written_score} · 수행 ${g.performance_score}</div></div><strong class="num">${weightedScore(g).toFixed(1)}</strong></div>`).join('')}</div>`:emptyState('저장된 성적이 없습니다','학기별로 기록을 추가해 보세요.'),{span:'span-12'})}</div>`;
}
function calendarItems(date) {
  const items=[];
  for(const t of state.data.tasks.filter(t=>t.due_date===date))items.push({type:'task',title:t.title,time:t.start_time||'',id:t.id});
  for(const a of state.data.assessments.filter(a=>a.deadline===date&&a.status!=='submitted'))items.push({type:'assessment',title:a.title,id:a.id});
  for(const p of state.data.projects.filter(p=>p.due_date===date&&p.status!=='done'))items.push({type:'project',title:p.title,id:p.id});
  for(const e of (state.appleEvents||[]).filter(e=>e.date===date))items.push({type:'apple',title:e.title,time:e.time||'',calendarName:e.calendarName,color:e.color});
  for(const e of (state.weeklySchedule||[]).filter(e=>e.date===date))items.push({type:'weekly',title:e.title,time:e.start_time||'',calendarName:e.category||'주간 고정 일정',id:e.id});
  const weekday=new Date(date+'T12:00:00Z').getUTCDay();
  for(const e of (state.data.recurringEvents||[]).filter(e=>Number(e.weekday)===weekday))items.push({type:'recurring',title:e.title,time:e.start_time||'',calendarName:e.category||'고정 일정',color:'#d6a3c4'});
  return items;
}
function renderCalendar() {
  const m=state.calendarMonth;const year=m.getFullYear(),month=m.getMonth();const first=new Date(year,month,1);const start=new Date(year,month,1-first.getDay());const days=['일','월','화','수','목','금','토'];
  const cells=Array.from({length:42},(_,i)=>{const d=new Date(start);d.setDate(start.getDate()+i);const date=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;const items=calendarItems(date);return `<button class="calendar-cell ${d.getMonth()!==month?'is-outside':''} ${date===dateKST()?'is-today':''} ${date===state.calendarSelected?'is-selected':''}" data-action="select-calendar-date" data-date="${date}" type="button"><span class="calendar-date">${d.getDate()}<span class="calendar-event-count">${items.length||''}</span></span>${items.slice(0,2).map(it=>`<span class="calendar-event-mini ${it.type==='task'?'task':it.type==='assessment'?'assessment':it.type==='project'?'project':it.type==='apple'?'apple':it.type==='weekly'?'weekly':'recurring'}" ${it.color?`style="--event-color:${attr(it.color)}"`:''}>${esc(it.time?`${it.time} `:'')}${esc(it.title)}</span>`).join('')}</button>`;}).join('');
  const selected=calendarItems(state.calendarSelected);const selectedDateTasks=state.data.tasks.filter(t=>t.due_date===state.calendarSelected).sort(sortTask);
  const selectedContent=selected.length?`<div class="stack-list">${selected.map(i=>`<div class="list-row"><span class="status-pill ${i.type==='assessment'?'warning':i.type==='project'?'success':i.type==='apple'?'success':''}">${i.type==='task'?'일정':i.type==='assessment'?'수행평가':i.type==='project'?'프로젝트':esc(i.calendarName||'Apple')}</span><div class="list-row-main"><div class="list-row-title">${esc(i.title)}</div><div class="list-row-sub">${i.time?esc(i.time):fmtDate(state.calendarSelected)}</div></div>${i.type!=='apple'?`<div class="row-actions"><button class="btn btn-sm" data-action="${i.type==='task'?'edit-task':i.type==='assessment'?'edit-assessment':'edit-project'}" data-id="${attr(i.id)}" type="button">수정</button></div>`:''}</div>`).join('')}</div>`:emptyState('이 날짜에는 등록된 일정이 없어요','날짜를 선택해 일정을 추가할 수 있어요.','이 날짜에 일정 추가','open-selected-date-task');
  return `${pageHeading('calendar',`<button class="btn" data-action="apple-calendar-settings">Apple 연결·동기화</button><button class="btn" data-action="import-ics">.ics 가져오기</button><button class="btn btn-primary" data-action="export-ics">Apple 캘린더 내보내기</button>`)}<div class="calendar-layout"><section class="panel"><div class="calendar-toolbar"><button class="icon-button" data-action="calendar-prev" aria-label="이전 달">‹</button><h3 class="section-title">${year}년 ${month+1}월</h3><button class="icon-button" data-action="calendar-next" aria-label="다음 달">›</button><button class="btn btn-sm" data-action="calendar-today">오늘</button></div><div class="week-grid">${days.map(x=>`<div class="weekday-cell">${x}</div>`).join('')}${cells}</div><div class="inline-note" style="margin-top:13px">INFOtype 일정과 Apple 캘린더 일정을 함께 표시해요. Apple 캘린더 연결 후에는 연결·동기화에서 여러 캘린더를 선택할 수 있어요.</div></section><div class="stack-list">${panel(`${fmtLongDate(state.calendarSelected)}`,'해당 날짜의 일정과 마감',`${selectedContent}<div class="form-actions"><button class="btn btn-primary" data-action="open-selected-date-task">＋ 이 날짜에 일정</button></div>`,{span:'span-12'})}${panel('Apple 캘린더 구독','INFOtype 일정 피드를 구독하면 변경 사항을 주기적으로 받아볼 수 있어요.',`<button class="btn btn-secondary btn-full" data-action="calendar-feed">구독 링크 확인</button><p class="form-help" style="margin-top:9px">이 피드는 INFOtype에서 Apple 캘린더로 향하는 읽기 전용 구독이에요. Apple 캘린더에서 만든 일정을 INFOtype로 양방향 동기화하지는 않아요.</p>`,{span:'span-12'})}</div></div>`;
}
function renderIntegrations() {
  const d=state.data,connected=d.integrations,settings=d.settings||{};
  const status=yes=>`<span class='status-pill ${yes?'success':'warning'}'>${yes?'연결됨':'설정 필요'}</span>`;
  return `${pageHeading('integrations',`<button class='btn' data-nav='security'>보안 설정</button>`)}<div class='dashboard-grid'>
  ${panel('Apple Calendar','Apple 일정은 타임테이블과 월간 캘린더에 함께 표시해요.',`<div class='integration-card'><span class='integration-mark'></span><div class='integration-copy'><div class='integration-title'>iCloud 직접 동기화</div><div class='integration-subtitle'>여러 캘린더 선택 · Apple↔INFOtype 일정 동기화</div></div>${status(connected.appleCalDav)}</div><div class='form-actions'><button class='btn btn-primary' data-action='apple-calendar-settings'>${connected.appleCalDav?'캘린더 선택':'iCloud 연결'}</button>${connected.appleCalDav?`<button class='btn' data-action='apple-calendar-sync'>지금 동기화</button>`:''}</div><div class='integration-card' style='margin-top:12px'><span class='integration-mark'>↗</span><div class='integration-copy'><div class='integration-title'>공개 캘린더 구독</div><div class='integration-subtitle'>구독 URL에서 일정 읽기 전용 가져오기</div></div>${status(connected.appleCalendar)}</div><div class='form-actions'><button class='btn' data-action='apple-source-connect'>${connected.appleCalendar?'구독 URL 변경':'구독 URL 연결'}</button>${connected.appleCalendar?`<button class='btn btn-danger' data-action='disconnect-apple-source'>연결 해제</button>`:''}<button class='btn' data-action='calendar-feed'>INFOtype 일정 피드</button></div><p class='form-help'>비공개 iCloud는 앱 전용 암호를 사용하는 직접 동기화, 공개 .ics URL은 읽기 전용이에요. 두 소스를 함께 표시할 수 있어요.</p>`,{span:'span-6'})}
  ${panel('Google Drive','파일 원본을 Google Drive에 두고 INFOtype에서 바로 찾아요.',`<div class='integration-card'><span class='integration-mark'>G</span><div class='integration-copy'><div class='integration-title'>Google Drive · 원본 저장</div><div class='integration-subtitle'>Drive에서 직접 목록·미리보기·업로드·삭제</div></div>${status(connected.google)}</div><div class='form-actions'>${connected.google?`<button class='btn btn-primary' data-nav='files'>Drive 파일 열기</button><button class='btn btn-danger' data-action='disconnect-google'>연결 해제</button>`:`<button class='btn btn-primary' data-action='connect-google'>Google Drive 연결</button>`}</div><p class='form-help'>새 파일은 INFOtype 파일 저장소에 기록하지 않고 Google Drive에 저장해요. 파일 데이터는 업로드 요청 동안에만 서버 메모리를 통과합니다.</p>`,{span:'span-6'})}
  ${panel('메일함 · Gmail / iCloud Mail','최근 메일을 확인하고 필요하면 원래 메일 서비스에서 전체 내용을 열어요.',`<div class='integration-card'><span class='integration-mark'>✉</span><div class='integration-copy'><div class='integration-title'>Gmail</div><div class='integration-subtitle'>Google OAuth · 읽기 전용</div></div>${status(connected.gmail)}</div><div class='form-actions'>${connected.gmail?`<button class='btn btn-primary' data-nav='mail'>메일함 열기</button><button class='btn btn-danger' data-action='disconnect-gmail'>연결 해제</button>`:`<button class='btn btn-primary' data-action='connect-gmail'>Gmail 연결</button>`}</div><div class='integration-card' style='margin-top:12px'><span class='integration-mark'></span><div class='integration-copy'><div class='integration-title'>iCloud Mail</div><div class='integration-subtitle'>IMAP SSL · 앱 전용 암호</div></div>${status(connected.icloudMail)}</div><div class='form-actions'>${connected.icloudMail?`<button class='btn btn-primary' data-nav='mail'>메일함 열기</button><button class='btn btn-danger' data-action='disconnect-icloud-mail'>연결 해제</button>`:`<button class='btn btn-primary' data-action='connect-icloud-mail'>iCloud Mail 연결</button>`}</div>`,{span:'span-12'})}
  ${panel('카카오톡','본인 나와의 채팅으로 테스트 메시지와 다음 날 일정 요약을 보내요.',`<div class='integration-card'><span class='integration-mark'>K</span><div class='integration-copy'><div class='integration-title'>카카오톡 알림</div><div class='integration-subtitle'>일정 · 수행평가 · 마감 요약</div></div>${status(connected.kakao)}</div><div class='form-actions'>${connected.kakao?`<button class='btn btn-primary' data-action='test-kakao'>테스트 메시지 보내기</button><button class='btn btn-danger' data-action='disconnect-kakao'>연결 해제</button>`:`<button class='btn btn-primary' data-action='connect-kakao'>카카오톡 연결</button>`}</div><form id='daily-kakao-form' class='form-grid' style='margin-top:15px'><div class='form-field full'><label class='checkbox-line'><input type='checkbox' name='dailyKakao' ${settings.dailyKakao?'checked':''}> 매일 다음 날 일정 요약 받기</label></div><div class='form-field'><label for='dailyKakaoTime'>알림 시간 (한국 시간)</label><input id='dailyKakaoTime' name='dailyKakaoTime' class='control' type='time' value='${attr(settings.dailyKakaoTime||'20:00')}'></div><div class='form-field' style='align-content:end'><button class='btn btn-primary' type='submit'>알림 설정 저장</button></div></form><p class='form-help'>카카오 개발자 앱에서 카카오 로그인, talk_message 권한, 리디렉션 URI와 서버 키 설정이 필요해요. 개인 나와의 채팅으로만 전송해요.</p>`,{span:'span-6'})}
  ${panel('학교 급식 · 시간표','NEIS 교육정보',`<div class='integration-card'><span class='integration-mark'>▦</span><div class='integration-copy'><div class='integration-title'>NEIS</div><div class='integration-subtitle'>학교·학년·반 기준 시간표와 급식</div></div>${status(Boolean(connected.neis))}</div><div class='form-actions'><button class='btn btn-primary' data-action='open-neis-settings'>학교 정보 설정</button><button class='btn' data-nav='school'>주간 시간표</button></div>`,{span:'span-6'})}
  ${panel('연결 상태와 데이터 흐름','연결된 서비스는 각 서비스의 공식 인증 방식으로 연결해요.',`<div class='inline-note'>Apple 일정은 타임테이블과 월간 캘린더에 표시됩니다. Google Drive는 파일 가져오기와 업로드 사본 저장을 지원합니다. 카카오톡은 본인 나와의 채팅 알림을 지원합니다. 외부 서비스 비밀번호 대신 OAuth 또는 Apple 앱 전용 암호를 사용하고 연결 정보는 암호화해 저장해요.</div>`,{span:'span-12'})}</div>`;
}
function renderSecurity() {
  const me=state.user, passkeys=state.data.passkeys||[], d=state.data;
  return `${pageHeading('security',`<button class="btn btn-primary" data-action="add-passkey">＋ 이 기기에 패스키 추가</button><button class="btn btn-danger" data-action="logout">로그아웃</button>`)}<div class="dashboard-grid">${panel('로그인 수단','최초 등록은 전화번호 문자 인증, 이후에는 패스키로 로그인해요.',`<div class="security-item"><span class="security-icon">▣</span><div class="security-copy"><strong>등록된 전화번호</strong><p>${esc(me?.phone||'인증된 계정')} · 복구 인증에만 사용</p></div><span class="status-pill success">인증됨</span></div><div class="security-item"><span class="security-icon">⌑</span><div class="security-copy"><strong>패스키 · 기기 인증</strong><p>지원 기기의 생체 인증 또는 기기 PIN을 사용해요. Apple 기기에서는 iCloud 키체인 패스키가 제공될 수 있어요.</p></div><span class="status-pill ${passkeys.length?'success':'warning'}">${passkeys.length}개 등록</span></div><div class="inline-note">웹 표준 패스키 인증은 운영체제와 브라우저가 관리해요. 웹앱에서 특정 비밀번호 관리자만 강제로 선택할 수는 없지만, 이 프로젝트는 플랫폼 인증기를 요청해 Apple 기기에서 iCloud 키체인을 사용할 수 있게 구성했어요.</div>`,{span:'span-7'})}${panel('세션 및 데이터 보호','개인 작업 공간을 안전하게 유지하기 위한 기본 설정',`<div class="security-item"><span class="security-icon">◈</span><div class="security-copy"><strong>HTTP 전용 세션 쿠키</strong><p>브라우저 JavaScript에서 세션 쿠키를 읽을 수 없고, SameSite 설정을 사용해요.</p></div></div><div class="security-item"><span class="security-icon">↗</span><div class="security-copy"><strong>외부 연결 토큰 암호화</strong><p>OAuth 토큰은 로컬 암호화 키로 AES-256-GCM 방식으로 암호화해 저장해요.</p></div></div><div class="security-item"><span class="security-icon">⌁</span><div class="security-copy"><strong>업로드 파일 격리</strong><p>업로드 폴더는 웹 정적 경로 밖에 있어 인증된 API로만 접근할 수 있어요.</p></div></div><div class="inline-note">운영 배포에서는 HTTPS, 긴 SESSION_SECRET, SMS 제공업체, 백업·복구, 데이터베이스 접근권한을 반드시 설정해 주세요.</div>`,{span:'span-5'})}${panel('등록된 패스키','사용하지 않는 기기 키를 제거할 수 있어요.',passkeys.length?`<div class="stack-list">${passkeys.map((p,i)=>`<div class="list-row"><span class="security-icon">⌑</span><div class="list-row-main"><div class="list-row-title">패스키 ${i+1}</div><div class="list-row-sub">등록 ${fmtDate((p.created_at||'').slice(0,10))} · ${p.device_type==='multiDevice'?'동기화 가능한 패스키':'플랫폼 인증기'}${p.last_used_at?` · 최근 사용 ${fmtDate(p.last_used_at.slice(0,10))}`:''}</div></div><button class="btn btn-sm btn-danger" data-action="delete-passkey" data-id="${attr(p.id)}">삭제</button></div>`).join('')}</div>`:emptyState('등록된 패스키가 없어요','현재 기기에서 사용할 패스키를 추가해 주세요.','패스키 추가','add-passkey'),{span:'span-12'})}${panel('계정 설정','기본 학년과 학기 정보',`<form id="preferences-form" class="form-grid"><div class="form-field"><label for="pref-year">기본 학년</label><select id="pref-year" name="defaultSchoolYear" class="control">${[1,2,3,4,5,6].map(y=>`<option value="${y}" ${Number(d.settings.defaultSchoolYear||3)===y?'selected':''}>${y}학년</option>`).join('')}</select></div><div class="form-field"><label for="pref-semester">기본 학기</label><select id="pref-semester" name="defaultSemester" class="control"><option value="1" ${Number(d.settings.defaultSemester||1)===1?'selected':''}>1학기</option><option value="2" ${Number(d.settings.defaultSemester||1)===2?'selected':''}>2학기</option></select></div><div class="form-field full"><button class="btn btn-primary" type="submit">기본 설정 저장</button></div></form>`,{span:'span-12'})}</div>`;
}
function renderView() {
  if(!state.data) { view.innerHTML='<div class="view-loading"><div class="spinner"></div>데이터를 불러오는 중이에요.</div>'; return; }
  $('#crumb-current').textContent=NAV[state.view]?.[0]||'대시보드';
  $$('[data-nav]').forEach(el=>{el.classList.toggle('is-active',el.dataset.nav===state.view);});
  let html='';
  switch(state.view){
    case 'dashboard':html=renderDashboard();break;case 'schedule':html=renderSchedule();break;case 'school':html=renderSchool();break;
    case 'assignments':html=renderAssignments();break;case 'projects':html=renderProjects();break;case 'files':html=renderFiles();break;case 'mail':html=renderMail();break;
    case 'grades':html=renderGrades();break;case 'calendar':html=renderCalendar();break;case 'integrations':html=renderIntegrations();break;case 'security':html=renderSecurity();break;
    default:state.view='dashboard';html=renderDashboard();
  }
  view.innerHTML=html;applySearch();
}
function applySearch() {
  const q=(state.search||'').trim().toLowerCase();if(!q){$$('[data-search]',view).forEach(el=>el.classList.remove('search-hidden'));return;}
  $$('[data-search]',view).forEach(el=>el.classList.toggle('search-hidden',!el.dataset.search.includes(q)));
}
async function navigate(key) {
  if(!NAV[key])return;state.view=key;location.hash=key;$('#sidebar').classList.remove('is-open');renderView();
  if(key==='files'&&state.data?.integrations?.google)loadDriveFiles(true).catch(e=>toast(e.message,'error'));
  if((key==='assignments'||key==='projects')&&state.data?.integrations?.google)loadDriveFiles(false).then(()=>{if(state.view===key)renderView();}).catch(()=>{});
  if(key==='mail')loadMail(state.mailProvider,true).catch(e=>toast(e.message,'error'));
  if(key==='schedule') {
    loadAppleEvents(datePlusDaysFrom(state.scheduleDate,-14),datePlusDaysFrom(state.scheduleDate,60),true).catch(()=>{});
    const weekFrom=nextMondayDate(),weekTo=datePlusDaysFrom(weekFrom,6);
    loadWeeklySchedule(weekFrom,weekTo).then(()=>{if(state.view==='schedule')renderView();}).catch(e=>toast(e.message,'error'));
    if(state.data?.settings?.schoolOfficeCode&&state.data?.settings?.schoolCode)fetchNextSchoolWeek({quiet:true}).catch(()=>{});
  }
  if(key==='school'&&state.data?.settings?.schoolOfficeCode&&state.data?.settings?.schoolCode)fetchNextSchoolWeek({quiet:true}).catch(()=>{});
  if(key==='calendar') { const monthStart=`${state.calendarMonth.getFullYear()}-${String(state.calendarMonth.getMonth()+1).padStart(2,'0')}-01`;loadAppleEvents(datePlusDaysFrom(monthStart,-14),datePlusDaysFrom(monthStart,60),true).catch(()=>{});loadWeeklySchedule(datePlusDaysFrom(monthStart,-14),datePlusDaysFrom(monthStart,60)).then(()=>{if(state.view==='calendar')renderView();}).catch(()=>{}); }
  if(key==='security') { try {state.data.passkeys=await api('/api/security/passkeys');renderView();} catch(e){toast(e.message,'error');} }
}
async function refreshData({silent=false}={}) {
  try { await getCsrf();state.data=await api('/api/bootstrap');const [me]=await Promise.all([api('/api/me')]);state.user=me;$('#profile-phone').textContent=me.phone||'개인 계정';renderView(); }
  catch(e){if(!silent)toast(e.message,'error');throw e;}
}
async function loadAppleEvents(from=datePlus(-14),to=datePlus(60),rerender=true) {
  const [privateResult,publicResult]=await Promise.allSettled([
    api(`/api/calendar/icloud/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    api(`/api/calendar/apple-events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)
  ]);
  const privateData=privateResult.status==='fulfilled'?privateResult.value:{connected:false,events:[]};
  const publicData=publicResult.status==='fulfilled'?publicResult.value:{connected:false,events:[]};
  state.appleEvents=[
    ...(privateData.events||[]).map(e=>({...e,sourceType:'icloud'})),
    ...(publicData.events||[]).map(e=>({...e,calendarName:e.calendarName||'Apple 구독 캘린더',color:e.color||'#159eae',sourceType:'feed'}))
  ];
  state.appleCalendarConnected=Boolean(privateData.connected||publicData.connected);
  if(rerender&&['schedule','calendar'].includes(state.view))renderView();
  if(privateResult.status==='rejected'&&publicResult.status==='rejected')throw privateResult.reason;
  return state.appleEvents;
}
function datePlusDaysFrom(value,amount) { const d=new Date(`${value}T12:00:00+09:00`);d.setDate(d.getDate()+amount);return dateKST(d); }
function openAppleSourceModal() {
  openModal('Apple 캘린더 구독 URL',`<div class='inline-note'>공개 구독 링크(.ics 또는 webcal)를 연결하면 일정만 읽어와 타임테이블과 캘린더에 표시해요. 비공개 iCloud 캘린더의 양방향 동기화는 아래 iCloud 연결 기능을 사용해 주세요.</div><form id='apple-source-form' class='form-grid' style='margin-top:14px'><div class='form-field full'><label for='apple-source-url'>캘린더 구독 URL</label><input class='control' id='apple-source-url' name='url' type='url' required placeholder='https://…/calendar.ics'></div><div class='form-field full form-actions'><button class='btn' type='button' data-action='modal-close'>취소</button><button class='btn btn-primary' type='submit'>연결하고 일정 불러오기</button></div></form>`,{type:'apple-source'});
}
async function openAppleCalendarSettings() {
  try {
    const status=state.data.integrations.appleCalDav;
    if(!status) {
      openModal('Apple 캘린더 연결',`<div class='inline-note'>Apple ID 비밀번호가 아니라 <strong>앱 전용 암호</strong>를 입력해요. 연결한 캘린더는 일정·타임테이블에 함께 표시하고, 선택한 여러 캘린더를 동기화해요.</div><form id='icloud-connect-form' class='form-grid' style='margin-top:14px'><div class='form-field full'><label for='icloud-email'>iCloud 이메일</label><input class='control' id='icloud-email' name='email' type='email' autocomplete='username' required placeholder='name@icloud.com'></div><div class='form-field full'><label for='icloud-app-password'>Apple 앱 전용 암호</label><input class='control' id='icloud-app-password' name='appPassword' type='password' autocomplete='off' required placeholder='xxxx-xxxx-xxxx-xxxx'><small class='form-help'>account.apple.com → 로그인 및 보안 → 앱 전용 암호에서 만들어요.</small></div><div class='form-field full form-actions'><button class='btn' type='button' data-action='modal-close'>취소</button><button class='btn btn-primary' type='submit'>연결하고 캘린더 찾기</button></div></form>`,{type:'icloud-connect'});
      return;
    }
    const data=await api('/api/calendar/icloud/calendars');state.appleCalendars=data.calendars||[];
    const selected=new Set(data.selected||[]);
    openModal('Apple 캘린더 설정',`<div class='inline-note'>타임테이블에 표시할 캘린더를 모두 선택해 주세요. 동기화는 선택한 모든 캘린더에서 가져오고, INFOtype 일정은 선택한 첫 번째 캘린더로 내보내요.</div><form id='icloud-select-form' class='form-grid' style='margin-top:14px'><div class='form-field full'><div class='stack-list'>${data.calendars.map(c=>`<label class='list-row' style='cursor:pointer'><input type='checkbox' name='calendarUrl' value='${attr(c.url)}' ${selected.has(c.url)?'checked':''}><span style='display:inline-block;width:10px;height:10px;border-radius:50%;background:${attr(c.color)}'></span><div class='list-row-main'><div class='list-row-title'>${esc(c.name)}</div><div class='list-row-sub'>${selected.has(c.url)?'선택됨':'표시 안 함'}</div></div></label>`).join('')}</div></div><div class='form-field full form-actions'><button class='btn' type='button' data-action='disconnect-apple-calendar'>연결 해제</button><button class='btn' type='button' data-action='apple-calendar-sync'>지금 동기화</button><button class='btn btn-primary' type='submit'>선택 저장</button></div></form>`,{type:'icloud-select'});
  } catch(e) { toast(e.message||'Apple 캘린더 설정을 불러오지 못했어요.','error'); }
}
function openTaskModal(task=null, presetDate=null) {
  const t=task||{};const projects=state.data.projects.map(p=>`<option value="${attr(p.id)}" ${t.project_id===p.id?'selected':''}>${esc(p.title)}</option>`).join('');const assessments=state.data.assessments.map(a=>`<option value="${attr(a.id)}" ${t.assessment_id===a.id?'selected':''}>${esc(a.subject)} · ${esc(a.title)}</option>`).join('');
  openModal(task?'일정 수정':'새 일정',`<form id="task-form" class="form-grid" data-id="${attr(t.id||'')}"><div class="form-field full"><label for="task-title">할 일 이름 *</label><input class="control" id="task-title" name="title" required maxlength="220" value="${attr(t.title||'')}" placeholder="예: 과학 보고서 정리"></div><div class="form-field"><label for="task-date">날짜 *</label><input class="control" id="task-date" name="due_date" type="date" required value="${attr(t.due_date||presetDate||state.scheduleDate||dateKST())}"></div><div class="form-field"><label for="task-time">시작 시간 (선택)</label><input class="control" id="task-time" name="start_time" type="time" value="${attr(t.start_time||'')}"><small class="form-help">비워 두면 자동 배정 대상이에요.</small></div><div class="form-field"><label for="task-duration">예상 소요시간</label><select class="control" id="task-duration" name="duration_minutes">${[5,10,15,20,25,30,35,40,45,50,60,75,90,120,180,240].map(n=>`<option value="${n}" ${Number(t.duration_minutes||30)===n?'selected':''}>${minutesLabel(n)}</option>`).join('')}</select></div><div class="form-field"><label for="task-category">분류</label><select class="control" id="task-category" name="category">${['공부','수행평가','프로젝트','학교','개인','캘린더'].map(c=>`<option ${t.category===c?'selected':''}>${c}</option>`).join('')}</select></div><div class="form-field"><label for="task-priority">우선순위</label><select class="control" id="task-priority" name="priority"><option value="normal" ${!t.priority||t.priority==='normal'?'selected':''}>보통</option><option value="high" ${t.priority==='high'?'selected':''}>높음</option><option value="low" ${t.priority==='low'?'selected':''}>낮음</option></select></div><div class="form-field"><label for="task-project">프로젝트 연결</label><select class="control" id="task-project" name="project_id"><option value="">없음</option>${projects}</select></div><div class="form-field"><label for="task-assessment">수행평가 연결</label><select class="control" id="task-assessment" name="assessment_id"><option value="">없음</option>${assessments}</select></div><div class="form-field full"><label for="task-description">메모</label><textarea class="control" id="task-description" name="description" maxlength="5000" placeholder="참고할 내용이나 준비물">${esc(t.description||'')}</textarea></div><div class="form-field full"><label class="checkbox-line"><input type="checkbox" name="completed" ${t.completed?'checked':''}> 이미 완료한 일정</label></div><div class="form-field full form-actions"><button class="btn" type="button" data-action="modal-close">취소</button><button class="btn btn-primary" type="submit">${task?'변경 저장':'일정 저장'}</button></div></form>`,{type:'task'});
}
function openProjectModal(project=null) {
  const p=project||{};
  openModal(project?'프로젝트 관리':'새 프로젝트',`<form id="project-form" class="form-grid" data-id="${attr(p.id||'')}"><div class="form-field full"><label for="project-title">프로젝트 이름 *</label><input class="control" id="project-title" name="title" required maxlength="220" value="${attr(p.title||'')}" placeholder="예: 이족 보행 로봇 제작"></div><div class="form-field full"><label for="project-description">설명</label><textarea class="control" id="project-description" name="description" maxlength="5000">${esc(p.description||'')}</textarea></div><div class="form-field"><label for="project-start">시작 날짜 *</label><input class="control" id="project-start" name="start_date" type="date" required value="${attr(p.start_date||dateKST())}"></div><div class="form-field"><label for="project-due">마감 날짜</label><input class="control" id="project-due" name="due_date" type="date" value="${attr(p.due_date||'')}"></div><div class="form-field"><label for="project-progress">진행률 (%)</label><input class="control" id="project-progress" name="progress" type="number" min="0" max="100" value="${Number(p.progress||0)}"></div><div class="form-field"><label for="project-status">상태</label><select class="control" id="project-status" name="status"><option value="active" ${!p.status||p.status==='active'?'selected':''}>진행 중</option><option value="paused" ${p.status==='paused'?'selected':''}>일시 중지</option><option value="done" ${p.status==='done'?'selected':''}>완료</option></select></div><div class="form-field full"><div class="inline-note">프로젝트 경과 일수는 시작 날짜와 오늘 날짜로 계산해요. 날짜가 바뀌면 자동으로 갱신되며, 진행 기록은 ‘오늘 기록’에서 날짜별로 쌓여요.</div></div><div class="form-field full form-actions">${project?`<button class="btn btn-danger" type="button" data-action="delete-project" data-id="${attr(p.id)}">프로젝트 삭제</button>`:''}<button class="btn" type="button" data-action="modal-close">취소</button><button class="btn btn-primary" type="submit">저장</button></div></form>`,{type:'project'});
}
function openProjectLog(project) {
  openModal('오늘의 프로젝트 기록',`<form id="project-log-form" class="form-grid" data-id="${attr(project.id)}"><div class="form-field full"><label>프로젝트</label><div class="inline-note">${esc(project.title)} · 시작 ${fmtDate(project.start_date)} · ${daysBetween(project.start_date)}일째</div></div><div class="form-field"><label for="log-date">기록 날짜</label><input class="control" id="log-date" name="log_date" type="date" required value="${dateKST()}"></div><div class="form-field"><label for="log-progress">현재 진행률 (%)</label><input class="control" id="log-progress" name="progress" type="number" min="0" max="100" value="${Number(project.progress||0)}"></div><div class="form-field full"><label for="log-note">오늘 한 일 *</label><textarea class="control" id="log-note" name="note" required maxlength="5000" placeholder="설계 수정, 테스트 결과, 다음에 할 일 등을 적어 주세요."></textarea></div><div class="form-field full form-actions"><button type="button" class="btn" data-action="modal-close">취소</button><button type="submit" class="btn btn-primary">기록 저장</button></div></form>`,{type:'project-log'});
}
function openProjectEdit(project) {
  openModal('프로젝트 관리',`<form id="project-form" class="form-grid" data-id="${attr(project.id)}"><div class="form-field full"><label for="project-title">프로젝트 이름 *</label><input class="control" id="project-title" name="title" required value="${attr(project.title)}"></div><div class="form-field full"><label for="project-description">설명</label><textarea class="control" id="project-description" name="description">${esc(project.description||'')}</textarea></div><div class="form-field"><label for="project-start">시작 날짜</label><input class="control" id="project-start" name="start_date" type="date" required value="${attr(project.start_date)}"></div><div class="form-field"><label for="project-due">마감 날짜</label><input class="control" id="project-due" name="due_date" type="date" value="${attr(project.due_date||'')}"></div><div class="form-field"><label for="project-progress">진행률 (%)</label><input class="control" id="project-progress" name="progress" type="number" min="0" max="100" value="${Number(project.progress||0)}"></div><div class="form-field"><label for="project-status">상태</label><select class="control" id="project-status" name="status"><option value="active" ${project.status==='active'?'selected':''}>진행 중</option><option value="paused" ${project.status==='paused'?'selected':''}>일시 중지</option><option value="done" ${project.status==='done'?'selected':''}>완료</option></select></div><div class="form-field full"><button class="btn" type="button" data-action="project-log" data-id="${attr(project.id)}">오늘 기록 남기기</button><div class="form-help">경과 ${daysBetween(project.start_date)}일째</div></div><div class="form-field full form-actions"><button class="btn btn-danger" type="button" data-action="delete-project" data-id="${attr(project.id)}">프로젝트 삭제</button><button class="btn" type="button" data-action="modal-close">취소</button><button class="btn btn-primary" type="submit">변경 저장</button></div></form>`,{type:'project'});
}
function openAssessmentModal(assessment=null) {
  const a=assessment||{};const year=Number(a.school_year||state.data.settings.defaultSchoolYear||3),semester=Number(a.semester||state.data.settings.defaultSemester||1);
  openModal(assessment?'수행평가 수정':'새 수행평가',`<form id="assessment-form" class="form-grid" data-id="${attr(a.id||'')}"><div class="form-field full"><label for="assessment-title">수행평가 이름 *</label><input class="control" id="assessment-title" name="title" required maxlength="220" value="${attr(a.title||'')}"></div><div class="form-field"><label for="assessment-subject">과목 *</label><input class="control" id="assessment-subject" name="subject" required maxlength="80" value="${attr(a.subject||'')}" placeholder="예: 과학"></div><div class="form-field"><label for="assessment-deadline">제출 마감일</label><input class="control" id="assessment-deadline" name="deadline" type="date" value="${attr(a.deadline||'')}"></div><div class="form-field"><label for="assessment-year">학년</label><select class="control" id="assessment-year" name="school_year">${[1,2,3,4,5,6].map(y=>`<option value="${y}" ${y===year?'selected':''}>${y}학년</option>`).join('')}</select></div><div class="form-field"><label for="assessment-semester">학기</label><select class="control" id="assessment-semester" name="semester"><option value="1" ${semester===1?'selected':''}>1학기</option><option value="2" ${semester===2?'selected':''}>2학기</option></select></div><div class="form-field"><label for="assessment-weight">성적 반영 비율 (%)</label><input class="control" id="assessment-weight" name="weight" type="number" min="0" max="100" step="0.5" value="${Number(a.weight||0)}"></div><div class="form-field"><label for="assessment-progress">진행률 (%)</label><input class="control" id="assessment-progress" name="progress" type="number" min="0" max="100" value="${Number(a.progress||0)}"></div><div class="form-field"><label for="assessment-score">획득 점수 (선택)</label><input class="control" id="assessment-score" name="score" type="number" min="0" max="100" step="0.1" value="${a.score??''}"></div><div class="form-field"><label class="checkbox-line"><input type="checkbox" name="report_required" ${a.report_required?'checked':''}> 보고서 파일 필수</label><small class="form-help">체크하면 첨부파일을 올려야 제출 처리돼요.</small></div><div class="form-field full form-actions">${assessment?`<button class="btn btn-danger" type="button" data-action="delete-assessment" data-id="${attr(a.id)}">삭제</button>`:''}<button class="btn" type="button" data-action="modal-close">취소</button><button class="btn btn-primary" type="submit">저장</button></div></form>`,{type:'assessment'});
}
function openAssessmentUpload(assessment) {
  openModal('수행평가 자료 첨부',`<form id="assessment-upload-form" class="dropzone" enctype="multipart/form-data" data-id="${attr(assessment.id)}"><h3>${esc(assessment.title)}</h3><p>${esc(assessment.subject)} · 제출 파일, 사진, 보조 자료를 연결해요.</p><input type="file" name="files" multiple required><div class="form-actions"><button class="btn" type="button" data-action="modal-close">취소</button><button class="btn btn-primary" type="submit">파일 업로드</button></div></form>`,{type:'assessment-upload'});
}
function openGradeModal() {
  const {year,semester}=selectedYearSemester(state.data.grades);
  openModal('성적 입력',`<form id="grade-form" class="form-grid"><div class="form-field full"><label for="grade-subject-input">과목명 *</label><input class="control" id="grade-subject-input" name="subject" required placeholder="예: 과학"></div><div class="form-field"><label for="grade-year-input">학년</label><select class="control" id="grade-year-input" name="school_year">${[1,2,3,4,5,6].map(y=>`<option value="${y}" ${y===year?'selected':''}>${y}학년</option>`).join('')}</select></div><div class="form-field"><label for="grade-semester-input">학기</label><select class="control" id="grade-semester-input" name="semester"><option value="1" ${semester===1?'selected':''}>1학기</option><option value="2" ${semester===2?'selected':''}>2학기</option></select></div><div class="form-field"><label for="written-score">필기 점수</label><input class="control" id="written-score" name="written_score" type="number" min="0" max="100" step="0.1" required value="0"></div><div class="form-field"><label for="performance-score">수행 점수</label><input class="control" id="performance-score" name="performance_score" type="number" min="0" max="100" step="0.1" required value="0"></div><div class="form-field"><label for="written-weight">필기 반영 비율 (%)</label><input class="control" id="written-weight" name="written_weight" type="number" min="0" max="100" value="50" required></div><div class="form-field"><label for="performance-weight">수행 반영 비율 (%)</label><input class="control" id="performance-weight" name="performance_weight" type="number" min="0" max="100" value="50" required></div><div class="form-field full"><div id="weight-helper" class="inline-note">필기와 수행 반영 비율 합계가 100%가 되어야 해요.</div></div><div class="form-field full form-actions"><button class="btn" type="button" data-action="modal-close">취소</button><button class="btn btn-primary" type="submit">점수 계산 후 저장</button></div></form>`,{type:'grade'});
}
function openTimetableModal(weekday,period) {
  const old=state.data.timetable.find(t=>Number(t.weekday)===weekday&&Number(t.period)===period)||{};const days=['일','월','화','수','목','금','토'];
  openModal(`${days[weekday]}요일 ${period}교시`, `<form id="timetable-form" class="form-grid" data-id="${attr(old.id||'')}" data-weekday="${weekday}" data-period="${period}"><div class="form-field full"><label for="timetable-subject">과목명 *</label><input class="control" id="timetable-subject" name="subject" required maxlength="80" value="${attr(old.subject||'')}" placeholder="예: 수학"></div><div class="form-field"><label for="timetable-start">시작 시간</label><input class="control" id="timetable-start" name="start_time" type="time" value="${attr(old.start_time||'')}"></div><div class="form-field"><label for="timetable-end">종료 시간</label><input class="control" id="timetable-end" name="end_time" type="time" value="${attr(old.end_time||'')}"></div><div class="form-field full"><label for="timetable-room">교실 (선택)</label><input class="control" id="timetable-room" name="room" value="${attr(old.room||'')}"></div><div class="form-field full form-actions">${old.id?`<button class="btn btn-danger" type="button" data-action="delete-timetable" data-id="${attr(old.id)}">삭제</button>`:''}<button class="btn" type="button" data-action="modal-close">취소</button><button class="btn btn-primary" type="submit">저장</button></div></form>`,{type:'timetable'});
}
function openNeisModal() {
  const s=state.data.settings||{};
  openModal('학교 정보 연결',`<form id="neis-form" class="form-grid"><div class="form-field full"><label for="neis-api">NEIS 인증키</label><input class="control" id="neis-api" name="apiKey" type="password" autocomplete="off" placeholder="새 키를 입력할 때만 저장돼요"><small class="form-help">키는 암호화되어 저장됩니다. 서버 .env의 NEIS_API_KEY를 사용 중이면 비워 두세요.</small></div><div class="form-field"><label for="school-name">학교 이름</label><input class="control" id="school-name" name="schoolName" value="${attr(s.schoolName||'')}"></div><div class="form-field"><label for="school-level">학교 종류</label><select class="control" id="school-level" name="schoolLevel"><option value="els" ${s.schoolLevel==='els'?'selected':''}>초등학교</option><option value="mis" ${!s.schoolLevel||s.schoolLevel==='mis'?'selected':''}>중학교</option><option value="his" ${s.schoolLevel==='his'?'selected':''}>고등학교</option></select></div><div class="form-field"><label for="school-office-code">교육청 코드 *</label><input class="control" id="school-office-code" name="schoolOfficeCode" required value="${attr(s.schoolOfficeCode||'')}" placeholder="예: D10"></div><div class="form-field"><label for="school-code">학교 코드 *</label><input class="control" id="school-code" name="schoolCode" required value="${attr(s.schoolCode||'')}"></div><div class="form-field"><label for="school-grade">학년</label><input class="control" id="school-grade" name="schoolGrade" value="${attr(s.schoolGrade||'3')}" placeholder="3"></div><div class="form-field"><label for="school-class">반</label><input class="control" id="school-class" name="schoolClass" value="${attr(s.schoolClass||'')}" placeholder="2"></div><div class="form-field full"><div class="inline-note">학교 코드는 NEIS 학교 기본정보 조회에서 확인할 수 있어요. 정보가 맞지 않으면 시간표·급식 API가 비어 있을 수 있어요.</div></div><div class="form-field full form-actions"><button class="btn" type="button" data-action="modal-close">취소</button><button class="btn btn-primary" type="submit">학교 정보 저장</button></div></form>`,{type:'neis'});
}
function openPasskeyRequired() {
  openModal('패스키 등록이 필요해요',`<div class="inline-note">이번 계정의 첫 로그인이에요. 다음 로그인부터는 전화번호 대신 기기의 패스키를 사용하도록, 먼저 패스키를 등록해 주세요. Apple 기기에서는 iCloud 키체인에 저장될 수 있어요.</div><div class="form-actions"><button class="btn btn-primary" type="button" data-action="add-passkey">패스키 등록하기</button></div>`,{type:'passkey-required'});
}
async function registerPasskey() {
  try {
    const options=await api('/api/auth/passkey/register/options',{method:'POST',body:{}});
    const response=await startRegistration({optionsJSON:options});
    const result=await api('/api/auth/passkey/register/verify',{method:'POST',body:{response}});
    if(state.data)state.data.passkeys=result.passkeys;
    toast('패스키를 안전하게 등록했어요.','success');closeModal();await refreshData({silent:true});navigate('security');
  } catch(e) {
    if(e.name==='NotAllowedError')toast('패스키 등록이 취소되었어요. 다시 시도해 주세요.');else toast(e.message||'패스키 등록에 실패했습니다.','error');
  }
}
async function passkeyLogin() {
  try {
    const options=await api('/api/auth/passkey/options',{method:'POST',body:{}});
    const response=await startAuthentication({optionsJSON:options});
    const result=await api('/api/auth/passkey/verify',{method:'POST',body:{response}});state.csrfToken=result.csrfToken;await loadData();toast('안전하게 로그인했어요.','success');
  } catch(e) { if(e.name==='NotAllowedError')toast('패스키 로그인이 취소되었어요.');else toast(e.message||'패스키 로그인에 실패했어요.','error'); }
}
async function firstTimeRegister() {
  const phone=$('#phone-input').value.trim(),dob=$('#dob-input').value,setupSecret=$('#setup-secret-input').value;
  if(!phone){toast('휴대전화 번호를 입력해 주세요.','error');$('#phone-input').focus();return;}
  if(!dob){toast('생년월일을 입력해 주세요.','error');$('#dob-input').focus();return;}
  if(!setupSecret){toast('최초 등록 보안키를 입력해 주세요.','error');$('#setup-secret-input').focus();return;}
  const btn=$('#register-account');btn.disabled=true;
  try {const result=await api('/api/auth/register',{method:'POST',body:{phone,dob,setupSecret}});state.csrfToken=result.csrfToken;await loadData();await registerPasskey();}
  catch(e){toast(e.message||'최초 등록에 실패했습니다.','error');}
  finally{btn.disabled=false;}
}
async function fetchNeis(kind) {
  const date=kind==='meal'?dateKST():state.scheduleDate||dateKST();
  try {const result=await api(`/api/school/${kind==='meal'?'meal':'timetable'}?date=${encodeURIComponent(date)}`);if(kind==='meal')state.mealFetched=result;else state.schoolFetched=result;renderView();toast(kind==='meal'?'급식 정보를 불러왔어요.':'시간표 정보를 불러왔어요.','success');}
  catch(e){toast(e.message,'error');if(e.message.includes('설정이 필요'))openNeisModal();}
}
function nextMondayDate() {
  const d=new Date(`${dateKST()}T12:00:00+09:00`);
  d.setDate(d.getDate()+(((8-d.getDay())%7)||7));
  return dateKST(d);
}
async function fetchNextSchoolWeek({quiet=false}={}) {
  const from=nextMondayDate();
  try {
    const week=await api(`/api/school/week?from=${encodeURIComponent(from)}`);
    const weekdays=(week.days||[]).filter(d=>{const n=new Date(`${d.date}T12:00:00Z`).getUTCDay();return n>=1&&n<=5;});
    const mealResults=await Promise.allSettled(weekdays.map(d=>api(`/api/school/meal?date=${encodeURIComponent(d.date)}`)));
    const meals=mealResults.map((result,i)=>result.status==='fulfilled'?result.value:{rows:[],message:result.reason?.message||'급식 정보를 불러오지 못했어요.',date:weekdays[i].date});
    const snapshotKey=`infotype-school-week-${state.user?.id||'account'}-${from}`;
    let previous=null;
    try { previous=JSON.parse(localStorage.getItem(snapshotKey)||'null'); } catch {}
    const changes=[];
    if(previous?.days) {
      const prior=new Map();
      for(const day of previous.days||[]) for(const row of day.rows||[]) prior.set(`${day.date}-${row.period}`,row);
      for(const day of week.days||[]) for(const row of day.rows||[]) {
        const old=prior.get(`${day.date}-${row.period}`);
        if(old&&String(old.subject||'').trim()!==String(row.subject||'').trim()) changes.push({date:day.date,period:row.period,old:old.subject,new:row.subject});
      }
    }
    try { localStorage.setItem(snapshotKey,JSON.stringify(week)); } catch {}
    state.schoolWeek=week;state.mealWeek=weekdays.map((d,i)=>({...d,meal:meals[i]}));state.schoolChanges=changes;
    if(state.view==='school'||state.view==='schedule')renderView();
    if(!quiet)toast('다음 주 시간표와 급식을 불러왔어요.','success');
    return week;
  } catch(e) {
    if(!quiet){toast(e.message,'error');if(e.message.includes('설정')||e.message.includes('학년과 반'))openNeisModal();}
    throw e;
  }
}
async function uploadForm(form) {
  const files=[...(form.querySelector('input[type=file]')?.files||[])];if(!files.length){toast('업로드할 파일을 선택해 주세요.','error');return;}
  if(!state.data.integrations.google){toast('먼저 Google Drive를 연결해 주세요.','error');location.href='/api/integrations/google/start';return;}
  const btn=form.querySelector('button[type=submit]');if(btn){btn.disabled=true;btn.textContent='Drive에 저장 중…';}
  try {
    let done=0;const projectId=form.querySelector('[name="project_id"]')?.value||'',assessmentId=form.querySelector('[name="assessment_id"]')?.value||'';
    for(const file of files){const body=new FormData();body.append('file',file);if(projectId)body.append('project_id',projectId);if(assessmentId)body.append('assessment_id',assessmentId);await api('/api/integrations/google/upload',{method:'POST',body});done++;if(btn)btn.textContent='Drive 저장 중… '+done+'/'+files.length;}
    await loadDriveFiles(false);renderView();toast(done+'개 파일을 Google Drive에 저장했어요.','success');
  } catch(e){toast(e.message,'error');}finally{if(btn){btn.disabled=false;btn.textContent='Drive에 저장';}}
}
function openUpload() { navigate('files');requestAnimationFrame(()=>$('#file-input')?.click()); }
async function previewFile(file) {
  const kind=fileKind(file);const url=`/api/files/${encodeURIComponent(file.id)}/content`;
  if(kind==='image') {openModal(file.original_name,`<div class="file-preview-toolbar"><span class="status-pill">이미지 · ${bytesLabel(file.size)}</span><a class="btn btn-sm" href="${url}" download="${attr(file.original_name)}">다운로드</a><button class="btn btn-sm btn-danger" data-action="delete-file" data-id="${attr(file.id)}">삭제</button></div><img class="image-preview" src="${url}" alt="${attr(file.original_name)}">`,{wide:true});return;}
  if(kind==='code') {openModal(file.original_name,`<div class="file-preview-toolbar"><span class="status-pill">코드 · ${bytesLabel(file.size)}</span><a class="btn btn-sm" href="${url}" download="${attr(file.original_name)}">다운로드</a><button class="btn btn-sm btn-danger" data-action="delete-file" data-id="${attr(file.id)}">삭제</button></div><pre class="code-preview" id="code-preview-content">코드를 불러오는 중…</pre>`,{wide:true});try{const r=await fetch(url,{credentials:'same-origin'});$('#code-preview-content').textContent=await r.text();}catch{$('#code-preview-content').textContent='미리보기를 열 수 없습니다.';}return;}
  if(kind==='pdf') {openModal(file.original_name,`<div class="file-preview-toolbar"><span class="status-pill">PDF · ${bytesLabel(file.size)}</span><a class="btn btn-sm" href="${url}" target="_blank" rel="noopener">새 탭에서 열기</a><a class="btn btn-sm" href="${url}" download="${attr(file.original_name)}">다운로드</a><button class="btn btn-sm btn-danger" data-action="delete-file" data-id="${attr(file.id)}">삭제</button></div><iframe title="PDF 미리보기" src="${url}" style="width:100%;height:68vh;border:1px solid #eee;border-radius:10px"></iframe>`,{wide:true});return;}
  if(kind==='stl') {openModal(file.original_name,`<div class="file-preview-toolbar"><span class="status-pill">STL 3D 모델 · ${bytesLabel(file.size)}</span><span class="form-help">드래그: 회전 · 휠: 확대/축소</span><a class="btn btn-sm" href="${url}" download="${attr(file.original_name)}">다운로드</a><button class="btn btn-sm btn-danger" data-action="delete-file" data-id="${attr(file.id)}">삭제</button></div><div id="stl-stage" class="stl-stage"><div class="view-loading">STL 모델을 불러오는 중이에요.</div></div><p class="form-help" style="margin-top:10px">미리보기는 브라우저에서 로컬 렌더링됩니다.</p>`,{wide:true});loadSTL(url);return;}
  if(kind==='office') {openModal(file.original_name,`<div class="empty-state"><span class="empty-symbol">DOC</span><strong>문서 미리보기</strong><p>Word·Excel·PowerPoint 형식은 브라우저에서 정확한 서식을 보장하기 어려워요. 파일을 다운로드해 해당 앱에서 열어 주세요.</p><div class="action-row"><a class="btn btn-primary" href="${url}" download="${attr(file.original_name)}">파일 다운로드</a><button class="btn btn-danger" data-action="delete-file" data-id="${attr(file.id)}">삭제</button></div></div>`,{wide:true});return;}
  openModal(file.original_name,`<div class="empty-state"><span class="empty-symbol">${esc(fileIcon(file))}</span><strong>파일 다운로드</strong><p>${esc(file.original_name)} · ${bytesLabel(file.size)}</p><div class="action-row"><a class="btn btn-primary" href="${url}" download="${attr(file.original_name)}">다운로드</a><button class="btn btn-danger" data-action="delete-file" data-id="${attr(file.id)}">삭제</button></div></div>`,{wide:true});
}
async function loadSTL(url) {
  try {
    const [THREE,{STLLoader},{OrbitControls}]=await Promise.all([import('/vendor/three/build/three.module.js'),import('/vendor/three/examples/jsm/loaders/STLLoader.js'),import('/vendor/three/examples/jsm/controls/OrbitControls.js')]);
    const response=await fetch(url,{credentials:'same-origin'});if(!response.ok)throw new Error('파일을 읽을 수 없습니다.');const buffer=await response.arrayBuffer();const geometry=new STLLoader().parse(buffer);geometry.computeVertexNormals();
    const stage=$('#stl-stage');if(!stage)return;stage.innerHTML='';const scene=new THREE.Scene();scene.background=new THREE.Color('#f0f0f3');
    const camera=new THREE.PerspectiveCamera(42,stage.clientWidth/Math.max(1,stage.clientHeight),0.1,10000);const renderer=new THREE.WebGLRenderer({antialias:true,alpha:false});renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,2));renderer.setSize(stage.clientWidth,stage.clientHeight);stage.append(renderer.domElement);state.previewRenderer=renderer;
    scene.add(new THREE.HemisphereLight(0xffffff,0x8b8b95,2));const light=new THREE.DirectionalLight(0xffffff,2.3);light.position.set(3,5,7);scene.add(light);
    const material=new THREE.MeshStandardMaterial({color:0x777780,metalness:.25,roughness:.4});const mesh=new THREE.Mesh(geometry,material);geometry.computeBoundingBox();const center=geometry.boundingBox.getCenter(new THREE.Vector3());mesh.position.sub(center);scene.add(mesh);
    const size=geometry.boundingBox.getSize(new THREE.Vector3());const max=Math.max(size.x,size.y,size.z)||1;camera.position.set(max*1.7,max*1.3,max*2.1);camera.near=max/1000;camera.far=max*100;camera.updateProjectionMatrix();
    const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;controls.target.set(0,0,0);
    const resize=()=>{if(!$('#stl-stage'))return;camera.aspect=stage.clientWidth/Math.max(1,stage.clientHeight);camera.updateProjectionMatrix();renderer.setSize(stage.clientWidth,stage.clientHeight);};const observer=new ResizeObserver(resize);observer.observe(stage);
    const animate=()=>{if(!$('#stl-stage')){observer.disconnect();controls.dispose();return;}state.previewAnimation=requestAnimationFrame(animate);controls.update();renderer.render(scene,camera);};animate();
  }catch(e){const stage=$('#stl-stage');if(stage)stage.innerHTML=`<div class="empty-state"><strong>STL 미리보기를 열 수 없어요.</strong><p>${esc(e.message||'WebGL 또는 모델 형식을 확인해 주세요.')}</p></div>`;}
}
async function loadDriveFiles(rerender=true) {
  if(!state.data?.integrations?.google){state.driveFiles=[];if(rerender&&state.view==='files')renderView();return [];}
  const result=await api('/api/integrations/google/files');state.driveFiles=result.files||[];
  if(rerender&&state.view==='files')renderView();
  return state.driveFiles;
}
async function previewDriveFile(id) {
  const file=(state.driveFiles||[]).find(f=>f.id===id);if(!file)return;
  const url='/api/integrations/google/files/'+encodeURIComponent(file.id)+'/content';
  const kind=driveFileKind(file);
  if(kind==='image'){openModal(file.name,'<div class="file-preview-toolbar"><span class="status-pill">Google Drive · '+bytesLabel(file.size)+'</span><a class="btn btn-sm" href="'+url+'" download>다운로드</a><a class="btn btn-sm" href="'+attr(file.webViewLink||'#')+'" target="_blank" rel="noopener">Drive에서 열기</a></div><img class="image-preview" src="'+url+'" alt="'+attr(file.name)+'">',{wide:true});return;}
  if(kind==='pdf'){openModal(file.name,'<div class="file-preview-toolbar"><a class="btn btn-sm" href="'+url+'" target="_blank" rel="noopener">새 탭에서 열기</a><a class="btn btn-sm" href="'+url+'" download>다운로드</a></div><iframe title="PDF 미리보기" src="'+url+'" style="width:100%;height:68vh;border:1px solid #eee;border-radius:10px"></iframe>',{wide:true});return;}
  if(kind==='code'){openModal(file.name,'<div class="file-preview-toolbar"><span class="status-pill">Drive 원본 · '+bytesLabel(file.size)+'</span><a class="btn btn-sm" href="'+url+'" download>다운로드</a></div><pre class="code-preview" id="drive-code-preview">불러오는 중…</pre>',{wide:true});try{const r=await fetch(url,{credentials:'same-origin'});$('#drive-code-preview').textContent=await r.text();}catch{$('#drive-code-preview').textContent='미리보기를 열 수 없습니다.';}return;}
  if(kind==='stl'){openModal(file.name,'<div class="file-preview-toolbar"><span class="status-pill">STL · '+bytesLabel(file.size)+'</span><a class="btn btn-sm" href="'+url+'" download>다운로드</a></div><div id="stl-stage" class="stl-stage"><div class="view-loading">STL 모델을 불러오는 중이에요.</div></div>',{wide:true});loadSTL(url);return;}
  openModal(file.name,'<div class="empty-state"><span class="empty-symbol">Drive</span><strong>'+esc(file.name)+'</strong><p>'+bytesLabel(file.size)+' · 원본은 Google Drive에 있어요.</p><div class="action-row"><a class="btn btn-primary" href="'+url+'" download>다운로드</a><a class="btn" href="'+attr(file.webViewLink||'#')+'" target="_blank" rel="noopener">Drive에서 열기</a></div></div>',{wide:true});
}
async function loadMail(provider=state.mailProvider,rerender=true) {
  state.mailProvider=provider;
  const connected=provider==='gmail'?state.data?.integrations?.gmail:state.data?.integrations?.icloudMail;
  if(!connected){state.mailMessages=[];state.mailLoaded=true;if(rerender&&state.view==='mail')renderView();return [];}
  const result=await api(provider==='gmail'?'/api/integrations/gmail/messages':'/api/integrations/icloud-mail/messages');
  state.mailMessages=result.messages||[];state.mailLoaded=true;
  if(rerender&&state.view==='mail')renderView();
  return state.mailMessages;
}
function openIcloudMailModal() {
  openModal('iCloud Mail 연결','<div class="inline-note">Apple ID 비밀번호 대신 Apple 계정에서 만든 앱 전용 암호를 사용해요. 메일은 읽기 전용으로 표시합니다.</div><form id="icloud-mail-connect-form" class="form-grid" style="margin-top:14px"><div class="form-field full"><label for="icloud-mail-email">iCloud 이메일</label><input class="control" id="icloud-mail-email" name="email" type="email" required placeholder="name@icloud.com"></div><div class="form-field full"><label for="icloud-mail-password">앱 전용 암호</label><input class="control" id="icloud-mail-password" name="appPassword" type="password" required autocomplete="off" placeholder="xxxx-xxxx-xxxx-xxxx"></div><div class="form-field full form-actions"><button class="btn" type="button" data-action="modal-close">취소</button><button class="btn btn-primary" type="submit">메일 연결</button></div></form>',{type:'icloud-mail-connect'});
}
function renderMail() {
  const provider=state.mailProvider,connected=provider==='gmail'?Boolean(state.data.integrations.gmail):Boolean(state.data.integrations.icloudMail);
  const messages=state.mailMessages||[];
  const tabs='<div class="action-row"><button class="btn '+(provider==='gmail'?'btn-primary':'')+'" data-action="mail-provider-gmail">Gmail '+(state.data.integrations.gmail?'✓':'')+'</button><button class="btn '+(provider==='icloud'?'btn-primary':'')+'" data-action="mail-provider-icloud">iCloud Mail '+(state.data.integrations.icloudMail?'✓':'')+'</button></div>';
  const rows=messages.length?'<div class="stack-list">'+messages.map(m=>'<button class="list-row" style="width:100%;text-align:left" type="button" data-action="open-mail-message" data-id="'+attr(m.id)+'"><span class="status-pill '+(m.unread?'warning':'')+'">'+(m.unread?'안 읽음':'메일')+'</span><div class="list-row-main"><div class="list-row-title">'+esc(m.subject||'(제목 없음)')+'</div><div class="list-row-sub">'+esc(m.from||'보낸 사람 미상')+' · '+esc(m.date?new Date(m.date).toLocaleString('ko-KR',{dateStyle:'short',timeStyle:'short'}):'날짜 미상')+'</div><p class="panel-subtitle">'+esc(m.snippet||'미리보기 없음')+'</p></div><span>›</span></button>').join('')+'</div>':emptyState(connected?'표시할 메일이 없어요.':'메일 계정을 연결해 주세요.',connected?'새로고침하거나 다른 메일함을 선택해 보세요.':'연결 후 최근 메일을 이 탭에서 확인할 수 있어요.',provider==='gmail'?'Gmail 연결':'iCloud Mail 연결',provider==='gmail'?'connect-gmail':'connect-icloud-mail');
  return pageHeading('mail','<button class="btn" data-action="mail-refresh">↻ 새로고침</button><button class="btn btn-primary" data-action="'+(provider==='gmail'?'connect-gmail':'connect-icloud-mail')+'">'+(connected?'계정 다시 연결':provider==='gmail'?'Gmail 연결':'iCloud Mail 연결')+'</button>')+'<div class="dashboard-grid">'+panel('메일함','메일은 외부 계정에서 실시간으로 불러오며 INFOtype 파일 저장소에 복사하지 않아요.',tabs+'<div class="toolbar"><span class="status-pill">'+(connected?'연결됨':'연결 필요')+' · '+messages.length+'개 메일</span><span class="panel-subtitle">최근 메일 미리보기</span></div>'+rows,{span:'span-12'})+panel('개인정보와 권한','메일은 읽기 전용으로 연결됩니다.', '<div class="security-item"><span class="security-icon">G</span><div class="security-copy"><strong>Gmail</strong><p>Google OAuth · 읽기 전용 권한</p></div><span class="status-pill '+(state.data.integrations.gmail?'success':'warning')+'">'+(state.data.integrations.gmail?'연결됨':'미연결')+'</span></div><div class="security-item"><span class="security-icon">✉</span><div class="security-copy"><strong>iCloud Mail</strong><p>IMAP SSL · 앱 전용 암호</p></div><span class="status-pill '+(state.data.integrations.icloudMail?'success':'warning')+'">'+(state.data.integrations.icloudMail?'연결됨':'미연결')+'</span></div><div class="inline-note">메일 본문 전체와 첨부 파일은 자동 저장하지 않아요. 이 화면은 최근 메일 목록과 미리보기 정보만 요청합니다.</div>',{span:'span-12'})+'</div>';
}
async function loadGoogleFiles() { await navigate('files');await loadDriveFiles(true); }
function openCalendarFeed() {
  openModal('Apple 캘린더 구독',`<div class="inline-note">아래 구독 URL을 복사한 뒤 iPhone 또는 Mac의 캘린더 앱에서 ‘캘린더 추가 → 구독 캘린더’를 선택해 붙여 넣으세요. 주소를 아는 사람은 일정에 접근할 수 있으니 공유하지 마세요.</div><div class="form-field" style="margin-top:14px"><label for="calendar-feed-url">개인 구독 URL</label><input class="control" id="calendar-feed-url" readonly value="불러오는 중…"></div><div class="form-actions"><button class="btn btn-danger" type="button" data-action="rotate-calendar-feed">구독 주소 재발급</button><button class="btn btn-primary" type="button" data-action="copy-calendar-feed">주소 복사</button></div>`,{type:'calendar-feed'});
  api('/api/calendar/feed-token').then(data=>{const input=$('#calendar-feed-url');if(input)input.value=data.url;}).catch(e=>toast(e.message,'error'));
}
function openNavModal() {
  openModal('메뉴',`<div class="stack-list">${Object.entries(NAV).map(([key,v])=>`<button class="list-row" style="width:100%;text-align:left" type="button" data-nav="${key}"><div class="list-row-main"><div class="list-row-title">${esc(v[0])}</div><div class="list-row-sub">${esc(v[1])}</div></div><span>→</span></button>`).join('')}</div>`,{type:'nav'});
}
async function submitForm(form) {
  const fd=new FormData(form);const obj=Object.fromEntries(fd.entries());const id=form.dataset.id||'';
  switch(form.id){
    case 'task-form': {
      obj.completed=fd.has('completed');obj.project_id=obj.project_id||null;obj.assessment_id=obj.assessment_id||null;
      if(!obj.start_time)obj.start_time=null;
      if(id)await api(`/api/tasks/${id}`,{method:'PATCH',body:obj});else await api('/api/tasks',{method:'POST',body:obj});
      state.scheduleDate=obj.due_date;await refreshData({silent:true});closeModal();toast(id?'일정을 수정했어요.':'일정을 저장했어요.','success');break;
    }
    case 'project-form': {
      obj.due_date=obj.due_date||null;obj.progress=Number(obj.progress||0);
      if(id)await api(`/api/projects/${id}`,{method:'PATCH',body:obj});else await api('/api/projects',{method:'POST',body:obj});
      await refreshData({silent:true});closeModal();toast('프로젝트를 저장했어요.','success');break;
    }
    case 'project-log-form': {
      obj.progress=Number(obj.progress);await api(`/api/projects/${id}/logs`,{method:'POST',body:obj});await refreshData({silent:true});closeModal();toast('오늘의 프로젝트 기록을 저장했어요.','success');break;
    }
    case 'assessment-form': {
      obj.report_required=fd.has('report_required');obj.deadline=obj.deadline||null;obj.score=obj.score===''?null:Number(obj.score);obj.weight=Number(obj.weight||0);obj.progress=Number(obj.progress||0);
      if(id)await api(`/api/assessments/${id}`,{method:'PATCH',body:obj});else await api('/api/assessments',{method:'POST',body:obj});
      await refreshData({silent:true});closeModal();toast('수행평가를 저장했어요.','success');break;
    }
    case 'grade-form': {
      obj.school_year=Number(obj.school_year);obj.semester=Number(obj.semester);obj.written_score=Number(obj.written_score);obj.performance_score=Number(obj.performance_score);obj.written_weight=Number(obj.written_weight);obj.performance_weight=Number(obj.performance_weight);
      if(obj.written_weight+obj.performance_weight!==100){toast('필기와 수행 비율의 합계가 100%가 되도록 입력해 주세요.','error');return;}
      await api('/api/grades',{method:'POST',body:obj});await refreshData({silent:true});closeModal();toast('성적을 계산해 저장했어요.','success');break;
    }
    case 'timetable-form': {
      obj.weekday=Number(form.dataset.weekday);obj.period=Number(form.dataset.period);obj.start_time=obj.start_time||null;obj.end_time=obj.end_time||null;
      await api('/api/timetable',{method:'POST',body:obj});await refreshData({silent:true});closeModal();toast('시간표를 저장했어요.','success');break;
    }
    case 'neis-form': {
      obj.schoolGrade=obj.schoolGrade||'';obj.schoolClass=obj.schoolClass||'';await api('/api/settings/neis',{method:'POST',body:obj});await refreshData({silent:true});closeModal();toast('학교 연결 설정을 저장했어요.','success');break;
    }
    case 'preferences-form': {
      obj.defaultSchoolYear=Number(obj.defaultSchoolYear);obj.defaultSemester=Number(obj.defaultSemester);await api('/api/settings',{method:'PATCH',body:obj});await refreshData({silent:true});toast('기본 설정을 저장했어요.','success');break;
    }
    case 'daily-kakao-form': {
      obj.dailyKakao=fd.has('dailyKakao');await api('/api/settings',{method:'PATCH',body:obj});await refreshData({silent:true});toast('알림 설정을 저장했어요.','success');break;
    }
    case 'apple-source-form': {
      await api('/api/calendar/apple-source',{method:'POST',body:obj});
      await refreshData({silent:true});closeModal();await loadAppleEvents(datePlus(-14),datePlus(60),false);
      toast('Apple 구독 캘린더를 연결했어요.','success');renderView();break;
    }
    case 'icloud-connect-form': {
      const result=await api('/api/calendar/icloud/connect',{method:'POST',body:obj});
      await refreshData({silent:true});closeModal();state.data.integrations.appleCalDav=true;
      toast(`${result.calendars?.length||0}개 Apple 캘린더를 찾았어요. 표시할 캘린더를 선택해 주세요.`,'success');
      await openAppleCalendarSettings();break;
    }
    case 'icloud-select-form': {
      const urls=fd.getAll('calendarUrl');if(!urls.length){toast('하나 이상의 캘린더를 선택해 주세요.','error');return;}
      const result=await api('/api/calendar/icloud/select',{method:'POST',body:{urls}});
      await loadAppleEvents(datePlus(-14),datePlus(60),false);await refreshData({silent:true});closeModal();
      toast(`${result.selected}개 캘린더를 선택했어요.`,'success');break;
    }
    case 'icloud-mail-connect-form': {
      const result=await api('/api/integrations/icloud-mail',{method:'POST',body:obj});
      await refreshData({silent:true});closeModal();state.mailProvider='icloud';await loadMail('icloud',true);toast('iCloud Mail을 연결했어요.','success');break;
    }
    case 'file-upload-form': await uploadForm(form);break;
    case 'assessment-upload-form': {
      const f=[...(form.querySelector('input[type=file]')?.files||[])];if(!f.length){toast('첨부할 파일을 선택해 주세요.','error');return;}
      if(!state.data.integrations.google){toast('수행평가 자료를 Drive에 저장하려면 Google Drive를 먼저 연결해 주세요.','error');location.href='/api/integrations/google/start';return;}
      try {for(const file of f){const uploadData=new FormData();uploadData.append('file',file);uploadData.append('assessment_id',id);await api('/api/integrations/google/upload',{method:'POST',body:uploadData});}await loadDriveFiles(false);closeModal();toast(f.length+'개 자료를 Google Drive에 저장했어요.','success');}
      catch(e){toast(e.message,'error');}break;
    }
    case 'calendar-import-form': {
      const file=fd.get('calendar');if(!file||!file.size){toast('.ics 파일을 선택해 주세요.','error');return;}
      const body=new FormData();body.append('calendar',file);const result=await api('/api/calendar/import.ics',{method:'POST',body});await refreshData({silent:true});closeModal();toast(`${result.imported}개 일정을 가져왔어요.`,'success');break;
    }
  }
}

// Global events use delegation so newly rendered cards remain interactive.
document.addEventListener('click',async(e)=>{
  const nav=e.target.closest('[data-nav]');if(nav){e.preventDefault();closeModal();await navigate(nav.dataset.nav);return;}
  const button=e.target.closest('[data-action]');if(!button)return;const action=button.dataset.action,id=button.dataset.id;
  try {
    switch(action){
      case 'modal-close':closeModal();break;
      case 'open-task':openTaskModal();break;
      case 'open-tomorrow-task':openTaskModal(null,datePlus(1));break;
      case 'open-selected-date-task':openTaskModal(null,state.calendarSelected);break;
      case 'edit-task':{const t=state.data.tasks.find(x=>x.id===id);if(t)openTaskModal(t);break;}
      case 'toggle-task':{const t=state.data.tasks.find(x=>x.id===id);if(t){await api(`/api/tasks/${id}`,{method:'PATCH',body:{completed:!t.completed}});await refreshData({silent:true});}break;}
      case 'delete-task':if(confirm('이 일정을 삭제할까요?')){await api(`/api/tasks/${id}`,{method:'DELETE'});await refreshData({silent:true});toast('일정을 삭제했어요.','success');}break;
      case 'schedule-today':state.scheduleDate=dateKST();renderView();break;
      case 'add-weekly-schedule':openWeeklyScheduleModal(String(button.dataset.date||dateKST()));break;
      case 'edit-weekly-schedule':{const entry=(state.weeklySchedule||[]).find(x=>x.id===id);if(entry)openWeeklyScheduleModal(entry.date,entry);break;}
      case 'delete-weekly-schedule':if(confirm('이 주의 고정 일정을 삭제할까요?')){await api('/api/weekly-schedule/'+encodeURIComponent(id),{method:'DELETE'});const from=nextMondayDate();await loadWeeklySchedule(from,datePlusDaysFrom(from,6));renderView();toast('주간 일정에서 삭제했어요.','success');}break;
      case 'schedule-set-date':state.scheduleDate=String(button.dataset.date||dateKST());renderView();loadAppleEvents(datePlusDaysFrom(state.scheduleDate,-14),datePlusDaysFrom(state.scheduleDate,60),false).catch(()=>{});break;
      case 'schedule-fill':{const date=$('#schedule-date')?.value||state.scheduleDate;const result=await api('/api/tasks/schedule-fill',{method:'POST',body:{date}});await refreshData({silent:true});toast(result.message,result.scheduled?'success':'');break;}
      case 'open-project':openProjectModal();break;
      case 'edit-project':{const p=state.data.projects.find(x=>x.id===id);if(p)openProjectEdit(p);break;}
      case 'project-log':{const p=state.data.projects.find(x=>x.id===id);if(p)openProjectLog(p);break;}
      case 'delete-project':if(confirm('프로젝트와 프로젝트 기록을 삭제할까요? 파일은 보관함에 남아요.')){await api(`/api/projects/${id}`,{method:'DELETE'});await refreshData({silent:true});closeModal();toast('프로젝트를 삭제했어요.','success');}break;
      case 'open-assessment':openAssessmentModal();break;
      case 'edit-assessment':{const a=state.data.assessments.find(x=>x.id===id);if(a)openAssessmentModal(a);break;}
      case 'assessment-progress':{const a=state.data.assessments.find(x=>x.id===id);if(a) {await api(`/api/assessments/${id}`,{method:'PATCH',body:{progress:Math.min(100,Number(a.progress)+10)}});await refreshData({silent:true});}break;}
      case 'assessment-upload':{const a=state.data.assessments.find(x=>x.id===id);if(a)openAssessmentUpload(a);break;}
      case 'assessment-submit':{const a=state.data.assessments.find(x=>x.id===id);if(!a)break;let attached=state.data.files.some(f=>f.assessment_id===id);if(!attached&&state.data.integrations.google){try{const d=await api('/api/integrations/google/files');attached=d.files.some(f=>f.assessmentId===id);}catch{}}if(a.report_required&&!attached){toast('보고서 필수 항목이에요. 먼저 파일을 첨부해 주세요.','error');openAssessmentUpload(a);break;}if(confirm('이 수행평가를 제출 완료로 처리할까요?')){await api(`/api/assessments/${id}`,{method:'PATCH',body:{status:'submitted',progress:100}});await refreshData({silent:true});toast('제출 완료로 처리했어요.','success');}break;}
      case 'delete-assessment':if(confirm('수행평가를 삭제할까요? 첨부 파일은 보관함에 남아요.')){await api(`/api/assessments/${id}`,{method:'DELETE'});await refreshData({silent:true});closeModal();toast('수행평가를 삭제했어요.','success');}break;
      case 'open-grade':openGradeModal();break;
      case 'delete-grade':if(confirm('이 과목 성적 기록을 삭제할까요?')){await api(`/api/grades/${id}`,{method:'DELETE'});await refreshData({silent:true});toast('성적을 삭제했어요.','success');}break;
      case 'open-timetable':openTimetableModal(Number(button.dataset.weekday),Number(button.dataset.period));break;
      case 'delete-timetable':if(confirm('이 교시를 삭제할까요?')){await api(`/api/timetable/${id}`,{method:'DELETE'});await refreshData({silent:true});closeModal();toast('시간표를 삭제했어요.','success');}break;
      case 'open-neis-settings':openNeisModal();break;
      case 'fetch-neis-timetable':await fetchNeis('timetable');break;
      case 'fetch-meal':await fetchNeis('meal');break;
      case 'fetch-next-school-week':await fetchNextSchoolWeek();break;
      case 'upload-files':if(!state.data.integrations.google){location.href='/api/integrations/google/start';break;}if(state.view!=='files')await navigate('files');setTimeout(()=>$('#file-input')?.click(),30);break;
      case 'preview-file':{const f=state.data.files.find(x=>x.id===id);if(f)await previewFile(f);break;}
      case 'delete-file':if(confirm('이 파일을 영구 삭제할까요?')){await api(`/api/files/${id}`,{method:'DELETE'});await refreshData({silent:true});closeModal();toast('파일을 삭제했어요.','success');}break;
      case 'calendar-prev':state.calendarMonth=new Date(state.calendarMonth.getFullYear(),state.calendarMonth.getMonth()-1,1);renderView();loadAppleEvents(datePlusDaysFrom(`${state.calendarMonth.getFullYear()}-${String(state.calendarMonth.getMonth()+1).padStart(2,'0')}-01`,-14),datePlusDaysFrom(`${state.calendarMonth.getFullYear()}-${String(state.calendarMonth.getMonth()+1).padStart(2,'0')}-01`,60),true).catch(()=>{});break;
      case 'calendar-next':state.calendarMonth=new Date(state.calendarMonth.getFullYear(),state.calendarMonth.getMonth()+1,1);renderView();loadAppleEvents(datePlusDaysFrom(`${state.calendarMonth.getFullYear()}-${String(state.calendarMonth.getMonth()+1).padStart(2,'0')}-01`,-14),datePlusDaysFrom(`${state.calendarMonth.getFullYear()}-${String(state.calendarMonth.getMonth()+1).padStart(2,'0')}-01`,60),true).catch(()=>{});break;
      case 'calendar-today':state.calendarMonth=new Date(new Date().getFullYear(),new Date().getMonth(),1);state.calendarSelected=dateKST();renderView();loadAppleEvents(datePlus(-14),datePlus(60),true).catch(()=>{});break;
      case 'select-calendar-date':state.calendarSelected=button.dataset.date;renderView();break;
      case 'export-ics':location.href='/api/calendar/export.ics';break;
      case 'import-ics':openModal('캘린더 가져오기',`<form id="calendar-import-form" class="dropzone" enctype="multipart/form-data"><span class="dropzone-icon">▦</span><h3>Apple 캘린더 또는 다른 앱의 .ics 파일</h3><p>가져온 일정은 INFOtype에 새 할 일로 추가돼요.</p><input name="calendar" type="file" accept=".ics,text/calendar" required><div class="form-actions"><button class="btn" type="button" data-action="modal-close">취소</button><button class="btn btn-primary" type="submit">가져오기</button></div></form>`,{type:'calendar-import'});break;
      case 'calendar-feed':openCalendarFeed();break;
      case 'apple-calendar-settings':await openAppleCalendarSettings();break;
      case 'apple-source-connect':openAppleSourceModal();break;
      case 'disconnect-apple-source':if(confirm('공개 캘린더 구독 연결을 해제할까요? 이미 가져온 일정은 INFOtype에 남아 있어요.')){await api('/api/calendar/apple-source',{method:'DELETE',body:{}});await refreshData({silent:true});await loadAppleEvents(datePlus(-14),datePlus(60),false);toast('공개 캘린더 연결을 해제했어요.','success');}break;
      case 'apple-calendar-sync':{button.disabled=true;try{const r=await api('/api/calendar/icloud/sync',{method:'POST',body:{}});state.appleCalendarSync=r;await refreshData({silent:true});await loadAppleEvents(datePlus(-14),datePlus(60),false);toast(r.message||'Apple 캘린더 동기화를 완료했어요.','success');if(state.currentModal==='icloud-select')await openAppleCalendarSettings();else renderView();}finally{button.disabled=false;}break;}
      case 'disconnect-apple-calendar':if(confirm('Apple 캘린더 연결을 해제할까요? INFOtype의 일정은 삭제되지 않아요.')){await api('/api/calendar/icloud/connect',{method:'DELETE',body:{}});state.appleEvents=[];state.appleCalendarConnected=false;await refreshData({silent:true});closeModal();toast('Apple 캘린더 연결을 해제했어요.','success');}break;
      case 'copy-calendar-feed':{const input=$('#calendar-feed-url');if(input){await navigator.clipboard.writeText(input.value);toast('구독 URL을 복사했어요.','success');}break;}
      case 'rotate-calendar-feed':if(confirm('기존 Apple 캘린더 구독 주소는 더 이상 작동하지 않아요. 주소를 재발급할까요?')){const r=await api('/api/calendar/feed-token/rotate',{method:'POST',body:{}});const input=$('#calendar-feed-url');if(input)input.value=r.url;toast('구독 주소를 재발급했어요.','success');}break;
      case 'refresh-drive-files':await loadDriveFiles(true);toast('Google Drive 목록을 새로고침했어요.','success');break;
      case 'preview-drive-file':await previewDriveFile(id);break;
      case 'delete-drive-file':if(confirm('Google Drive 원본 파일을 영구 삭제할까요?')){await api('/api/integrations/google/files/'+encodeURIComponent(id),{method:'DELETE'});await loadDriveFiles(true);toast('Drive에서 파일을 삭제했어요.','success');}break;
      case 'mail-provider-gmail':state.mailProvider='gmail';await loadMail('gmail',true);break;
      case 'mail-provider-icloud':state.mailProvider='icloud';await loadMail('icloud',true);break;
      case 'mail-refresh':await loadMail(state.mailProvider,true);toast('메일함을 새로고침했어요.','success');break;
      case 'connect-gmail':location.href='/api/integrations/gmail/start';break;
      case 'disconnect-gmail':if(confirm('Gmail 연결을 해제할까요?')){await api('/api/integrations/gmail',{method:'DELETE'});await refreshData({silent:true});await loadMail('gmail',true);toast('Gmail 연결을 해제했어요.','success');}break;
      case 'connect-icloud-mail':openIcloudMailModal();break;
      case 'disconnect-icloud-mail':if(confirm('iCloud Mail 연결을 해제할까요?')){await api('/api/integrations/icloud-mail',{method:'DELETE'});await refreshData({silent:true});await loadMail('icloud',true);toast('iCloud Mail 연결을 해제했어요.','success');}break;
      case 'open-mail-message':{const m=state.mailMessages.find(x=>x.id===id);if(m){const url=state.mailProvider==='gmail'?'https://mail.google.com/mail/u/0/#all/'+encodeURIComponent(m.id):'';if(state.mailProvider==='gmail'){try{const detail=await api('/api/integrations/gmail/messages/'+encodeURIComponent(m.id));openModal(m.subject||'메일 보기','<div class="security-item"><div class="security-copy"><strong>'+esc(detail.from||m.from||'보낸 사람 미상')+'</strong><p>'+esc(detail.date||m.date||'')+'</p></div></div><div class="inline-note" style="white-space:pre-wrap;margin-top:12px;max-height:55vh;overflow:auto">'+esc(detail.body||detail.snippet||m.snippet||'본문이 비어 있어요.')+'</div><div class="form-actions"><a class="btn btn-primary" href="'+url+'" target="_blank" rel="noopener">Gmail에서 열기</a></div>',{wide:true});}catch(e){toast(e.message,'error');}}else{openModal(m.subject||'메일 보기','<div class="security-item"><div class="security-copy"><strong>'+esc(m.from||'보낸 사람 미상')+'</strong><p>'+esc(m.date||'')+'</p></div></div><div class="inline-note" style="white-space:pre-wrap;margin-top:12px">'+esc(m.snippet||'미리보기가 없어요.')+'</div><p class="form-help">iCloud Mail은 현재 목록 미리보기만 표시합니다.</p>',{wide:true});}}break;}
      case 'connect-google':location.href='/api/integrations/google/start';break;
      case 'google-files':await loadGoogleFiles();break;
      case 'import-google-file':await previewDriveFile(id);break;
      case 'disconnect-google':if(confirm('Google Drive 연결을 해제할까요? 이미 보관함에 복사한 파일은 남아요.')){await api('/api/integrations/google',{method:'DELETE'});await refreshData({silent:true});toast('Google Drive 연결을 해제했어요.','success');}break;
      case 'connect-kakao':location.href='/api/integrations/kakao/start';break;
      case 'test-kakao':{button.disabled=true;const r=await api('/api/integrations/kakao/test',{method:'POST',body:{}});toast('카카오톡 나와의 채팅으로 테스트 메시지를 보냈어요.','success');button.disabled=false;break;}
      case 'disconnect-kakao':if(confirm('카카오톡 연결을 해제할까요?')){await api('/api/integrations/kakao',{method:'DELETE'});await refreshData({silent:true});toast('카카오톡 연결을 해제했어요.','success');}break;
      case 'add-passkey':await registerPasskey();break;
      case 'delete-passkey':if(confirm('이 패스키를 삭제할까요? 마지막 패스키는 삭제할 수 없어요.')){await api(`/api/security/passkeys/${id}`,{method:'DELETE'});await refreshData({silent:true});toast('패스키를 삭제했어요.','success');}break;
      case 'logout':if(confirm('로그아웃할까요?')){await api('/api/auth/logout',{method:'POST',body:{}});showAuth();toast('로그아웃했어요.');}break;
      case 'mobile-menu':openNavModal();break;
      default:break;
    }
  }catch(err){toast(err.message||'작업을 완료할 수 없습니다.','error');}
});

document.addEventListener('submit',async e=>{
  const form=e.target;
  if(form.id!=='weekly-schedule-form')return;
  e.preventDefault();
  const data=Object.fromEntries(new FormData(form).entries()),id=form.dataset.id;
  const url=id?'/api/weekly-schedule/'+encodeURIComponent(id):'/api/weekly-schedule';
  await api(url,{method:id?'PATCH':'POST',body:data});
  const from=nextMondayDate();await loadWeeklySchedule(from,datePlusDaysFrom(from,6));
  closeModal();renderView();toast(id?'주간 일정을 수정했어요.':'주간 일정을 추가했어요.','success');
});
$('#register-account').addEventListener('click',firstTimeRegister);
$('#setup-secret-input').addEventListener('keydown',e=>{if(e.key==='Enter')firstTimeRegister();});
$('#passkey-login').addEventListener('click',passkeyLogin);
$('#modal-close').addEventListener('click',closeModal);
modalBackdrop.addEventListener('click',e=>{if(e.target===modalBackdrop&&state.currentModal!=='passkey-required')closeModal();});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!modalBackdrop.hidden&&state.currentModal!=='passkey-required')closeModal();});
$('#refresh-app').addEventListener('click',()=>refreshData().then(()=>toast('정보를 새로고침했어요.','success')).catch(()=>{}));
$('#mobile-menu').addEventListener('click',()=>openNavModal());
$('#global-search').addEventListener('input',e=>{state.search=e.target.value;applySearch();});

view.addEventListener('change',e=>{
  if(e.target.id!=='drive-file-filter')return;
  const q=($('#drive-file-search')?.value||'').toLowerCase();let files=[...(state.driveFiles||[])];
  if(e.target.value!=='all')files=files.filter(f=>driveFileKind(f)===e.target.value);
  files=files.filter(f=>f.name.toLowerCase().includes(q));
  const area=$('#drive-file-grid-area');if(area)area.innerHTML=files.length?'<div class="stack-list">'+files.map(f=>'<div class="list-row"><div class="list-row-main"><div class="list-row-title">'+esc(f.name)+'</div><div class="list-row-sub">'+bytesLabel(f.size)+'</div></div><button class="btn btn-sm" data-action="preview-drive-file" data-id="'+attr(f.id)+'">미리보기</button><a class="btn btn-sm" href="/api/integrations/google/files/'+encodeURIComponent(f.id)+'/content" download>다운로드</a></div>').join('')+'</div>':emptyState('검색 결과가 없어요','검색어 또는 파일 종류를 바꿔 보세요.');
});
view.addEventListener('input',e=>{
  if(e.target.id!=='drive-file-search')return;
  const q=e.target.value.toLowerCase(),kind=$('#drive-file-filter')?.value||'all';let files=[...(state.driveFiles||[])];
  if(kind!=='all')files=files.filter(f=>driveFileKind(f)===kind);
  files=files.filter(f=>f.name.toLowerCase().includes(q));
  const area=$('#drive-file-grid-area');if(area)area.innerHTML=files.length?'<div class="stack-list">'+files.map(f=>'<div class="list-row"><div class="list-row-main"><div class="list-row-title">'+esc(f.name)+'</div><div class="list-row-sub">'+bytesLabel(f.size)+'</div></div><button class="btn btn-sm" data-action="preview-drive-file" data-id="'+attr(f.id)+'">미리보기</button><a class="btn btn-sm" href="/api/integrations/google/files/'+encodeURIComponent(f.id)+'/content" download>다운로드</a></div>').join('')+'</div>':emptyState('검색 결과가 없어요','검색어 또는 파일 종류를 바꿔 보세요.');
});
view.addEventListener('change',async(e)=>{
  if(e.target.id==='schedule-date'){state.scheduleDate=e.target.value||dateKST();loadAppleEvents(datePlusDaysFrom(state.scheduleDate,-14),datePlusDaysFrom(state.scheduleDate,60),false).catch(()=>{});renderView();}
  if(e.target.id==='grade-year'||e.target.id==='grade-semester'){
    const year=Number($('#grade-year').value),semester=Number($('#grade-semester').value);await api('/api/settings',{method:'PATCH',body:{defaultSchoolYear:year,defaultSemester:semester}});state.data.settings.defaultSchoolYear=year;state.data.settings.defaultSemester=semester;renderView();
  }
  if(e.target.id==='file-filter'||e.target.id==='file-sort'){
    let files=[...state.data.files];if(e.target.id==='drive-file-filter'){const q=($('#drive-file-search')?.value||'').toLowerCase();let files=[...(state.driveFiles||[])];if(e.target.value!=='all')files=files.filter(f=>driveFileKind(f)===e.target.value);files=files.filter(f=>f.name.toLowerCase().includes(q));const area=$('#drive-file-grid-area');if(area)area.innerHTML=files.length?'<div class="stack-list">'+files.map(f=>'<div class="list-row"><div class="list-row-main"><div class="list-row-title">'+esc(f.name)+'</div><div class="list-row-sub">'+bytesLabel(f.size)+'</div></div><button class="btn btn-sm" data-action="preview-drive-file" data-id="'+attr(f.id)+'">미리보기</button><a class="btn btn-sm" href="/api/integrations/google/files/'+encodeURIComponent(f.id)+'/content" download>다운로드</a></div>').join('')+'</div>':emptyState('검색 결과가 없어요','검색어 또는 파일 종류를 바꿔 보세요.');return;}else if(e.target.id==='file-filter')state.fileFilter=e.target.value;else state.fileSort=e.target.value;
    if(state.fileFilter&&state.fileFilter!=='all')files=files.filter(f=>fileKind(f)===state.fileFilter);
    if(state.fileSort==='name')files.sort((a,b)=>a.original_name.localeCompare(b.original_name));else if(state.fileSort==='size')files.sort((a,b)=>b.size-a.size);else files.sort((a,b)=>b.created_at.localeCompare(a.created_at));
    const area=$('#file-grid-area');if(area)area.innerHTML=files.length?`<div class="file-grid">${files.map(fileCard).join('')}</div>`:emptyState('해당 유형의 파일이 없어요','필터를 바꾸거나 새 파일을 업로드해 보세요.');
  }
});

document.addEventListener('submit',async(e)=>{
  const form=e.target;if(!form.matches('form'))return;e.preventDefault();
  try {
    if(form.id==='file-upload-form'){await uploadForm(form);return;}
    await submitForm(form);
  }catch(err){toast(err.message||'저장에 실패했어요.','error');}
});

modalBody.addEventListener('input',e=>{
  if(e.target.id==='written-weight'||e.target.id==='performance-weight'){
    const ww=Number($('#written-weight')?.value||0),pw=Number($('#performance-weight')?.value||0);const el=$('#weight-helper');if(el){el.textContent=`현재 합계: ${ww+pw}%${ww+pw===100?' · 저장할 수 있어요.':' · 합계가 100%여야 저장할 수 있어요.'}`;el.style.borderColor=ww+pw===100?'#d8eadf':'#eedada';}
  }
});
const fileInputListener=(input)=>{
  if(!input)return;input.addEventListener('change',()=>{const wrap=input.closest('.dropzone');if(wrap&&input.files.length){const label=wrap.querySelector('h3');if(label)label.textContent=`${input.files.length}개 파일 선택됨`;}});
};
fileInputListener($('#file-input'));
document.addEventListener('change',e=>{if(e.target.matches('input[type=file]')){const wrap=e.target.closest('.dropzone');if(wrap&&e.target.files.length){const label=wrap.querySelector('h3');if(label)label.textContent=`${e.target.files.length}개 파일 선택됨`;}}});
const dropzone = $('#view');
dropzone.addEventListener('dragover',e=>{const dz=e.target.closest('.dropzone');if(dz){e.preventDefault();dz.classList.add('is-dragover');}});
dropzone.addEventListener('dragleave',e=>{const dz=e.target.closest('.dropzone');if(dz&&!dz.contains(e.relatedTarget))dz.classList.remove('is-dragover');});
dropzone.addEventListener('drop',e=>{const dz=e.target.closest('.dropzone'),input=dz?.querySelector('input[type=file][name="files"]');if(!dz||!input)return;e.preventDefault();dz.classList.remove('is-dragover');if(e.dataTransfer.files.length){input.files=e.dataTransfer.files;const title=dz.querySelector('h3');if(title)title.textContent=`${input.files.length}개 파일 선택됨`;}});
window.addEventListener('hashchange',()=>{const key=location.hash.slice(1);if(NAV[key]&&key!==state.view){state.view=key;renderView();}});

(async function init(){
  try { await getCsrf(); await loadData(); }
  catch(e) { if(e.message.includes('로그인이 필요'))showAuth();else{showAuth();console.error(e);} }
})();
