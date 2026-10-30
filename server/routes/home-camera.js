// @ts-check
import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { notFound, badRequest } from '../lib/errors.js';

const router = Router();
const rooms = new Map();
const CODE_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const ROOM_TTL_MS = 30 * 60 * 1000;
const ROOM_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_EVENTS = 24;

function makeCode() {
  const bytes = randomBytes(8);
  return Array.from(bytes, (value) => CODE_CHARS[value % CODE_CHARS.length]).join('');
}

function pruneRooms() {
  const now = Date.now();
  for (const [id, room] of rooms) {
    if (now - room.lastActivity > ROOM_TTL_MS || now - room.createdAt > ROOM_MAX_AGE_MS) rooms.delete(id);
  }
}

function ownRoom(req) {
  pruneRooms();
  const room = rooms.get(String(req.params.roomId));
  if (!room || room.userId !== String(req.session.userId)) throw notFound('카메라 연결이 만료됐어요. 라즈베리파이에서 새 연결 코드를 만들어 주세요.');
  return room;
}

router.post('/rooms', (req, res) => {
  pruneRooms();
  const userId = String(req.session.userId);
  // A user has one active home-station pairing at a time.
  for (const [id, room] of rooms) if (room.userId === userId) rooms.delete(id);
  let joinCode = '';
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = makeCode();
    if (![...rooms.values()].some((room) => room.joinCode === candidate)) {
      joinCode = candidate;
      break;
    }
  }
  if (!joinCode) throw badRequest('연결 코드를 만들지 못했어요. 다시 눌러 주세요.');
  const roomId = randomBytes(24).toString('base64url');
  rooms.set(roomId, {
    roomId,
    userId,
    joinCode,
    createdAt: Date.now(),
    lastActivity: Date.now(),
    sequence: 0,
    events: [],
    cameraJoined: false,
  });
  res.status(201).json({ roomId, joinCode, expiresInMs: ROOM_TTL_MS });
});

router.post('/rooms/join', (req, res) => {
  pruneRooms();
  const joinCode = String(req.body?.joinCode ?? '').trim().toUpperCase();
  if (!/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/.test(joinCode)) throw badRequest('연결 코드를 8자리로 입력해 주세요.');
  const room = [...rooms.values()].find((candidate) => candidate.joinCode === joinCode);
  if (!room || room.userId !== String(req.session.userId)) throw notFound('연결 코드를 찾지 못했어요. 라즈베리파이와 같은 INFOtype 계정으로 로그인했는지 확인해 주세요.');
  room.cameraJoined = true;
  room.lastActivity = Date.now();
  res.json({ roomId: room.roomId });
});

router.get('/rooms/:roomId/messages', (req, res) => {
  const room = ownRoom(req);
  const side = String(req.query.side ?? '');
  if (side !== 'station' && side !== 'camera') throw badRequest('잘못된 연결 구분이에요.');
  // The iPhone's polling is a lightweight heartbeat; station polling alone must not
  // keep a camera pairing alive after the phone has closed the clock page.
  if (side === 'camera') room.lastActivity = Date.now();
  const after = Math.max(0, Number(req.query.after) || 0);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    cursor: room.sequence,
    messages: room.events.filter((event) => event.id > after && event.from !== side),
  });
});

router.post('/rooms/:roomId/messages', (req, res) => {
  const room = ownRoom(req);
  const side = req.body?.side;
  const type = req.body?.type;
  const payload = req.body?.payload;
  if (side !== 'station' && side !== 'camera') throw badRequest('잘못된 연결 구분이에요.');
  if (side === 'camera' && !room.cameraJoined) throw notFound('아이폰이 연결 코드를 먼저 입력해야 해요.');
  if (type !== 'offer' && type !== 'answer') throw badRequest('지원하지 않는 연결 메시지예요.');
  if (!payload || typeof payload.sdp !== 'string' || payload.sdp.length > 180_000 || !['offer', 'answer'].includes(payload.type)) {
    throw badRequest('연결 정보 형식이 올바르지 않아요.');
  }
  if (payload.type !== type) throw badRequest('연결 메시지 종류가 일치하지 않아요.');
  const event = { id: ++room.sequence, from: side, type, payload, createdAt: Date.now() };
  room.events.push(event);
  if (room.events.length > MAX_EVENTS) room.events.splice(0, room.events.length - MAX_EVENTS);
  room.lastActivity = Date.now();
  res.status(201).json({ id: event.id });
});

router.delete('/rooms/:roomId', (req, res) => {
  const room = ownRoom(req);
  rooms.delete(room.roomId);
  res.json({ ok: true });
});

export default router;
