import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Client, pool, resetDatabase, startServer } from './helpers.js';
let server, base;
const realFetch = globalThis.fetch;
before(async () => { await resetDatabase(); ({ server, base } = await startServer()); });
after(async () => { globalThis.fetch = realFetch; delete process.env.GEMINI_API_KEY; server.close(); await pool.end(); });
async function made(c, path, body) {
  const r = await c.post(path, body);
  if (r.status !== 202) return r;
  for (let i = 0; i < 50; i += 1) { await new Promise((ok) => setTimeout(ok, 50)); const j = await c.get(`/api/quiz/jobs/${r.data.job}`); if (j.data.status === 'done') return { status: 200, data: j.data.result }; if (j.data.status === 'error') return { status: 400, data: j.data }; }
  return { status: 504 };
}

test('시험지: photos → Gemini → a test kept and listed', async () => {
  const c = new Client(base); await c.login();
  const img = 'data:image/jpeg;base64,' + Buffer.from('x').toString('base64');
  assert.equal((await made(c, '/api/quiz', { images: [img] })).status, 400, 'no key yet');
  process.env.GEMINI_API_KEY = 'test-key';
  let sentBody = null;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      sentBody = JSON.parse(opts.body);
      if (sentBody.contents[0].parts.at(-1).text.includes('백지 테스트를 만들 거야')) {
        const sheet = { title: '광합성', subject: '생명과학', concepts: ['명반응'], pages: [{ image: 1, frame: '<svg viewBox="0 0 1000 500" xmlns="http://www.w3.org/2000/svg"><line x1="0" y1="100" x2="1000" y2="100" stroke="#000" stroke-width="3"/></svg>', boxes: [[100, 100, 150, 400], [300, 120, 340, 500]] }] };
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(sheet) }] } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      const quiz = { title: '광합성 응용', subject: '생명과학', concepts: ['명반응'], questions: [
        { type: 'essay', q: '설명하라', svg: '<svg><script>x</script></svg>', answer: '답', rubric: ['요소'], explain: '해설', concept: '명반응' },
        { type: 'mc', q: '그림은 엽록체이다. 옳은 것은?', svg: '<svg viewBox="0 0 400 260" xmlns="http://www.w3.org/2000/svg"><circle cx="50" cy="50" r="20" fill="none" stroke="#000"/></svg>', choices: ['a', 'b', 'c', 'd', 'e'], answer: 2, explain: '해설', concept: '명반응' },
      ] };
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(quiz) }] } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return realFetch(url, opts);
  };
  const r = await made(c, '/api/quiz', { images: [img], subject: '생명과학', mc: 1, short: 0, essay: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.questions[0].type, 'mc', 'objective first');
  assert.equal(sentBody.contents[0].parts[0].inline_data.mime_type, 'image/jpeg');
  const list = await c.get('/api/quizzes');
  assert.equal(list.data.length, 1);
  assert.equal((await c.get(`/api/quizzes/${r.data.id}`)).data.title, '광합성 응용');
  assert.ok(r.data.questions[0].svg.startsWith('<svg'), 'a drawing kept');
  // filed: a 자료함 print with a barcode and a 할 일 for today with it
  assert.ok(r.data.code, 'barcode');
  const mat = await pool.query(`SELECT code, title FROM materials WHERE id=$1`, [r.data.material_id]);
  assert.equal(mat.rows[0].code, r.data.code);
  const task = await pool.query(`SELECT title, material_id FROM tasks WHERE id=$1`, [r.data.task_id]);
  assert.equal(task.rows[0].material_id, r.data.material_id);
  assert.match(task.rows[0].title, /시험지/);
  assert.equal((await c.get(`/api/quizzes/${r.data.id}`)).data.code, r.data.code);
  assert.equal(r.data.questions[1].svg, undefined, 'a script dropped');
  // the subject adds up: a review test with no new photos uses what was learnt before
  assert.equal((await made(c, '/api/quiz', { images: [], subject: '물리학' })).status, 400);
  const again = await made(c, '/api/quiz', { images: [], subject: '생명과학', mc: 1, short: 0, essay: 0 });
  assert.equal(again.status, 200);
  assert.match(sentBody.contents[0].parts.at(-1).text, /누적 개념[\s\S]*명반응/);
  // notes alone, nothing else chosen: the model decides how many and how hard
  const auto = await made(c, '/api/quiz', { images: [img] });
  assert.equal(auto.status, 200);
  assert.match(sentBody.contents[0].parts.at(-1).text, /네가 정해/);
  // 백지 테스트: the outline kept, the content as the key
  const blank = await made(c, '/api/quiz/blank', { images: [img] });
  assert.equal(blank.status, 200, JSON.stringify(blank.data));
  assert.equal(blank.data.type, 'blank');
  assert.equal(blank.data.pages[0].boxes.length, 2);
  assert.ok(blank.data.pages[0].image.startsWith('data:image/jpeg'), 'the photo itself kept');
  assert.match(blank.data.pages[0].frame, /<line/, 'the AI frame kept');
  assert.ok((await c.get('/api/quizzes')).data.some((x) => x.type === 'blank'));
});
