import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Client, pool, resetDatabase, startServer } from './helpers.js';
let server, base;
const realFetch = globalThis.fetch;
before(async () => { await resetDatabase(); ({ server, base } = await startServer()); });
after(async () => { globalThis.fetch = realFetch; delete process.env.GEMINI_API_KEY; server.close(); await pool.end(); });
test('시험지: photos → Gemini → a test kept and listed', async () => {
  const c = new Client(base); await c.login();
  const img = 'data:image/jpeg;base64,' + Buffer.from('x').toString('base64');
  assert.equal((await c.post('/api/quiz', { images: [img] })).status, 400, 'no key yet');
  process.env.GEMINI_API_KEY = 'test-key';
  let sentBody = null;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      sentBody = JSON.parse(opts.body);
      const quiz = { title: '광합성 응용', subject: '생명과학', concepts: ['명반응'], questions: [
        { type: 'essay', q: '설명하라', svg: '<svg><script>x</script></svg>', answer: '답', rubric: ['요소'], explain: '해설', concept: '명반응' },
        { type: 'mc', q: '그림은 엽록체이다. 옳은 것은?', svg: '<svg viewBox="0 0 400 260" xmlns="http://www.w3.org/2000/svg"><circle cx="50" cy="50" r="20" fill="none" stroke="#000"/></svg>', choices: ['a', 'b', 'c', 'd', 'e'], answer: 2, explain: '해설', concept: '명반응' },
      ] };
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(quiz) }] } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return realFetch(url, opts);
  };
  const r = await c.post('/api/quiz', { images: [img], subject: '생명과학', mc: 1, short: 0, essay: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.questions[0].type, 'mc', 'objective first');
  assert.equal(sentBody.contents[0].parts[0].inline_data.mime_type, 'image/jpeg');
  const list = await c.get('/api/quizzes');
  assert.equal(list.data.length, 1);
  assert.equal((await c.get(`/api/quizzes/${r.data.id}`)).data.title, '광합성 응용');
  assert.ok(r.data.questions[0].svg.startsWith('<svg'), 'a drawing kept');
  assert.equal(r.data.questions[1].svg, undefined, 'a script dropped');
  // the subject adds up: a review test with no new photos uses what was learnt before
  assert.equal((await c.post('/api/quiz', { images: [], subject: '물리학' })).status, 400);
  const again = await c.post('/api/quiz', { images: [], subject: '생명과학', mc: 1, short: 0, essay: 0 });
  assert.equal(again.status, 200);
  assert.match(sentBody.contents[0].parts.at(-1).text, /누적 개념[\s\S]*명반응/);
});
