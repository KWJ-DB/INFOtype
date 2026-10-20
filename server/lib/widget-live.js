// @ts-check
/** A page for the phone or iPad that counts down in real time: the day's blocks are embedded and the clock does the rest. */

const json = (/** @type {unknown} */ v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(new RegExp('[\\u2028\\u2029]', 'g'), '');

const hm = (/** @type {number} */ x) => `${String(Math.floor((x % 1440) / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
const esc = (/** @type {string} */ t) => String(t).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] || c);

/** The state at `sec` seconds into the day, as ready-made HTML: the page shows it even where scripts do not run (the Apple Watch link viewer). */
function prerender(/** @type {{ date: string, blocks: { title: string, start: number, end: number }[] }} */ data, /** @type {number} */ sec) {
  const cur = data.blocks.find((b) => b.start * 60 <= sec && sec < b.end * 60);
  const up = data.blocks.filter((b) => b.start * 60 > sec);
  const rem = cur ? cur.end * 60 - sec : 0;
  const now = cur ? esc(cur.title) : '지금은 빈 시간';
  const left = cur ? `${Math.floor(rem / 60)}분<small>남음</small>` : '';
  const range = cur ? `${hm(cur.start)} – ${hm(cur.end)}` : up[0] ? `${hm(up[0].start)}에 ${esc(up[0].title)}` : '오늘 남은 일정이 없어요';
  const pct = cur ? Math.min(100, ((sec - cur.start * 60) / ((cur.end - cur.start) * 60)) * 100) : 0;
  const next = up.slice(0, 4).map((b, i) => `<span class="t${i ? '' : ' first'}">${hm(b.start)}</span><span class="n${i ? '' : ' first'}">${esc(b.title)}</span>`).join('');
  return { cls: cur ? 'now' : 'now idle', now, left, range, pct, next };
}

/**
 * @param {{ date: string, blocks: { title: string, start: number, end: number }[], lunch: string[], tasks: string[], events: string[] }} data
 */
export function livePage(data) {
  const t = new Date(Date.now() + 9 * 3600e3);
  const first = prerender(data, t.getUTCHours() * 3600 + t.getUTCMinutes() * 60 + t.getUTCSeconds());
  const cards = [
    data.lunch.length ? `<div class="card" style="--c:#ffd60a"><b>급식</b><span>${esc(data.lunch.join(', '))}</span></div>` : '',
    data.tasks.length ? `<div class="card" style="--c:#ff9f0a"><b>할 일</b><span>${data.tasks.length}개 · ${esc(data.tasks.slice(0, 3).join(', '))}</span></div>` : '',
    ...data.events.slice(0, 2).map((e) => `<div class="card" style="--c:#bf5af2"><b>학교</b><span>${esc(e)}</span></div>`),
  ].join('');
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="오늘">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"><meta name="theme-color" content="#0d0e12">
<title>오늘</title>
<noscript><meta http-equiv="refresh" content="30"></noscript>
<style>
@font-face{font-family:'Pretendard';font-weight:500;font-display:swap;src:url(/calendar/feed/Pretendard-Medium.woff2) format('woff2')}
@font-face{font-family:'Pretendard';font-weight:700;font-display:swap;src:url(/calendar/feed/Pretendard-Bold.woff2) format('woff2')}
*{box-sizing:border-box}html,body{margin:0;background:#0d0e12;color:#f2f2f7;font-family:'Pretendard','Apple SD Gothic Neo','Noto Sans KR',sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:520px;margin:0 auto;padding:max(28px,env(safe-area-inset-top)) 24px 40px}
.top{display:flex;justify-content:space-between;color:#8e8e93;font-weight:500;font-size:17px}.top b{color:#f2f2f7;font-variant-numeric:tabular-nums}
.now{margin-top:26px;font-size:44px;font-weight:700;color:#30d158;line-height:1.15;word-break:keep-all}.now.idle{color:#8e8e93;font-size:34px}
.left{margin-top:6px;font-size:56px;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:-1px}.left small{font-size:20px;color:#8e8e93;font-weight:500;margin-left:6px;letter-spacing:0}
.range{color:#8e8e93;font-size:17px;margin-top:2px}
.bar{height:12px;border-radius:6px;background:#1a1c23;margin-top:16px;overflow:hidden}.bar i{display:block;height:100%;background:#30d158;border-radius:6px;transition:width 1s linear}
.next{margin-top:26px;display:grid;grid-template-columns:76px 1fr;row-gap:10px;font-size:20px}.next .t{font-weight:700;color:#8e8e93;font-variant-numeric:tabular-nums}.next .t.first{color:#64d2ff}.next .n{color:#d1d1d6}.next .n.first{color:#f2f2f7;font-weight:700}
@media (max-width:260px){main{padding:10px 10px 20px}.top{font-size:13px}.now{margin-top:10px;font-size:26px}.now.idle{font-size:22px}.left{font-size:34px}.left small{font-size:13px}.range{font-size:12px}.bar{height:8px;margin-top:8px}.next{margin-top:12px;grid-template-columns:48px 1fr;font-size:14px;row-gap:6px}.card{margin-top:8px;padding:8px 10px;grid-template-columns:36px 1fr;font-size:13px}}
.card{margin-top:14px;background:#1a1c23;border-radius:16px;padding:14px 16px;display:grid;grid-template-columns:54px 1fr;gap:6px;font-size:18px;line-height:1.4;border-left:5px solid var(--c)}.card b{color:var(--c)}.card span,.next .n{word-break:keep-all;overflow-wrap:anywhere}
</style></head><body><main>
<div class="top"><span id="date">${data.date.slice(5).replace('-', '/')}</span><b id="clock">${hm(t.getUTCHours() * 60 + t.getUTCMinutes())}</b></div>
<div id="now" class="${first.cls}">${first.now}</div><div id="left" class="left">${first.left}</div><div id="range" class="range">${first.range}</div>
<div class="bar"><i id="bar" style="width:${first.pct}%"></i></div>
<div class="next" id="next">${first.next}</div><div id="cards">${cards}</div>
</main>
<script>
var D=${json(data)};
var f=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit'});
function kst(){var p={};f.formatToParts(new Date()).forEach(function(x){p[x.type]=x.value});return{date:p.year+'-'+p.month+'-'+p.day,h:+p.hour,m:+p.minute,s:+p.second}}
function hm(x){x=x%1440;return String(Math.floor(x/60)).padStart(2,'0')+':'+String(x%60).padStart(2,'0')}
function esc(t){return String(t).replace(/[&<>]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;'}[c]})}
var days=['일','월','화','수','목','금','토'];
function card(l,b,c){return '<div class="card" style="--c:'+c+'"><b>'+l+'</b><span>'+esc(b)+'</span></div>'}
var cards='';
if(D.lunch.length)cards+=card('급식',D.lunch.join(', '),'#ffd60a');
if(D.tasks.length)cards+=card('할 일',D.tasks.length+'개 · '+D.tasks.slice(0,3).join(', '),'#ff9f0a');
D.events.slice(0,2).forEach(function(e){cards+=card('학교',e,'#bf5af2')});
document.getElementById('cards').innerHTML=cards;
function tick(){
  var k=kst();
  if(k.date!==D.date){location.reload();return}
  var sec=k.h*3600+k.m*60+k.s,min=sec/60;
  var cur=D.blocks.filter(function(b){return b.start*60<=sec&&sec<b.end*60})[0];
  var up=D.blocks.filter(function(b){return b.start*60>sec});
  var d=new Date(D.date+'T12:00:00+09:00');
  document.getElementById('date').textContent=(d.getMonth()+1)+'/'+d.getDate()+' '+days[d.getDay()]+'요일';
  document.getElementById('clock').textContent=String(k.h).padStart(2,'0')+':'+String(k.m).padStart(2,'0')+':'+String(k.s).padStart(2,'0');
  var now=document.getElementById('now'),left=document.getElementById('left'),range=document.getElementById('range'),bar=document.getElementById('bar');
  if(cur){var rem=cur.end*60-sec;now.className='now';now.textContent=cur.title;left.innerHTML=Math.floor(rem/60)+':'+String(rem%60).padStart(2,'0')+'<small>남음</small>';range.textContent=hm(cur.start)+' – '+hm(cur.end);bar.style.width=Math.min(100,(sec-cur.start*60)/((cur.end-cur.start)*60)*100)+'%'}
  else{now.className='now idle';now.textContent='지금은 빈 시간';left.innerHTML='';range.textContent=up[0]?hm(up[0].start)+'에 '+up[0].title:'오늘 남은 일정이 없어요';bar.style.width='0'}
  document.getElementById('next').innerHTML=up.slice(0,4).map(function(b,i){return '<span class="t'+(i?'':' first')+'">'+hm(b.start)+'</span><span class="n'+(i?'':' first')+'">'+esc(b.title)+'</span>'}).join('');
}
tick();setInterval(tick,1000);
// Pick up changes to the schedule every few minutes.
setTimeout(function(){location.reload()},5*60*1000);
</script></body></html>`;
}
