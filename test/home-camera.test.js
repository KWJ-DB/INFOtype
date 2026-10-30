// @ts-check
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Client, pool, resetDatabase, startServer } from './helpers.js';

/** @type {import('node:http').Server} */
let server;
/** @type {string} */
let base;

before(async () => {
  await resetDatabase();
  ({ server, base } = await startServer());
});

after(async () => {
  server.close();
  await pool.end();
});

test('home camera pairing is authenticated, account-scoped, and exchanges one offer/answer', async () => {
  const anonymous = new Client(base);
  assert.equal((await anonymous.post('/api/home-camera/rooms', {})).status, 401);

  const station = new Client(base);
  const userId = await station.login();
  const phone = new Client(base);
  await phone.login(userId);
  const otherAccount = new Client(base);
  await otherAccount.login();

  const created = await station.post('/api/home-camera/rooms', {});
  assert.equal(created.status, 201);
  assert.match(created.data.roomId, /^[A-Za-z0-9_-]{30,}$/);
  assert.match(created.data.joinCode, /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/);

  assert.equal((await otherAccount.post('/api/home-camera/rooms/join', { joinCode: created.data.joinCode })).status, 404);
  const joined = await phone.post('/api/home-camera/rooms/join', { joinCode: created.data.joinCode });
  assert.equal(joined.status, 200);
  assert.equal(joined.data.roomId, created.data.roomId);

  const offer = { type: 'offer', sdp: 'v=0\\r\\no=- 1 1 IN IP4 127.0.0.1\\r\\ns=-\\r\\nt=0 0' };
  assert.equal((await station.post(`/api/home-camera/rooms/${created.data.roomId}/messages`, {
    side: 'station', type: 'offer', payload: offer,
  })).status, 201);
  const receivedOffer = await phone.get(`/api/home-camera/rooms/${created.data.roomId}/messages?side=camera&after=0`);
  assert.equal(receivedOffer.status, 200);
  assert.deepEqual(receivedOffer.data.messages.map((item) => item.payload), [offer]);

  const answer = { type: 'answer', sdp: 'v=0\\r\\no=- 2 2 IN IP4 127.0.0.1\\r\\ns=-\\r\\nt=0 0' };
  assert.equal((await phone.post(`/api/home-camera/rooms/${created.data.roomId}/messages`, {
    side: 'camera', type: 'answer', payload: answer,
  })).status, 201);
  const receivedAnswer = await station.get(`/api/home-camera/rooms/${created.data.roomId}/messages?side=station&after=1`);
  assert.equal(receivedAnswer.status, 200);
  assert.deepEqual(receivedAnswer.data.messages.map((item) => item.payload), [answer]);

  assert.equal((await otherAccount.get(`/api/home-camera/rooms/${created.data.roomId}/messages?side=station&after=0`)).status, 404);
  assert.equal((await station.del(`/api/home-camera/rooms/${created.data.roomId}`)).status, 200);
  assert.equal((await phone.get(`/api/home-camera/rooms/${created.data.roomId}/messages?side=camera&after=0`)).status, 404);
});

test('home camera signaling rejects malformed SDP messages', async () => {
  const station = new Client(base);
  await station.login();
  const created = await station.post('/api/home-camera/rooms', {});
  const path = `/api/home-camera/rooms/${created.data.roomId}/messages`;

  assert.equal((await station.post(path, { side: 'station', type: 'offer', payload: { type: 'offer' } })).status, 400);
  assert.equal((await station.post(path, { side: 'station', type: 'candidate', payload: {} })).status, 400);
  assert.equal((await station.post(path, { side: 'camera', type: 'answer', payload: { type: 'answer', sdp: 'v=0' } })).status, 404);
});
