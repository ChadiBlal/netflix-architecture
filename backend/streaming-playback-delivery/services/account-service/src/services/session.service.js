// Active sessions live in Redis (design slide "REDIS - Active Sessions"):
//   key    session:user:<userId>      type HASH      TTL 30 min (SESSION_TTL_SECONDS), renewed on every login / refresh
//   fields user_id, status, and one field "sid:<sessionId>" per device holding JSON { sid, device, ip, createdAt, lastSeenAt }
//   e.g.   HSET session:user:101 user_id 101 status active   /   EXPIRE session:user:101 1800
// PostgreSQL (refresh_token.session_id) stays the durable source of truth: if the Redis hash expires or
// Redis is down, sessions are still enforced and still listed (just without device details).
const config = require('../config');
const cache = require('../redis');
const { tx } = require('../db');
const { HttpError } = require('../utils/errors');
const tokens = require('../repositories/tokens.repo');

const key = (userId) => `session:user:${userId}`;
const field = (sid) => `sid:${sid}`;

async function write(userId, sid, data) {
  try {
    await cache.redis.multi()
      .hset(key(userId), 'user_id', String(userId), 'status', 'active', field(sid), JSON.stringify(data))
      .expire(key(userId), config.sessionTtlSeconds)
      .exec();
  } catch { /* Redis is optional */ }
}

async function readAll(userId) {
  try {
    const h = await cache.redis.hgetall(key(userId));
    return Object.entries(h).filter(([f]) => f.startsWith('sid:')).map(([, v]) => JSON.parse(v));
  } catch { return []; }
}

async function create(userId, sid, meta) {
  const now = new Date().toISOString();
  await write(userId, sid, { sid, device: meta.device, ip: meta.ip, createdAt: now, lastSeenAt: now });
}

// Called on every refresh: keeps the Redis hash alive and updates lastSeenAt.
async function touch(userId, sid, meta) {
  const s = (await readAll(userId)).find((x) => x.sid === sid) || { sid, createdAt: new Date().toISOString() };
  await write(userId, sid, { ...s, device: meta.device ?? s.device, ip: meta.ip ?? s.ip, lastSeenAt: new Date().toISOString() });
}

async function list(userId, currentSid) {
  const found = await readAll(userId);
  // Postgres is authoritative for which sessions are alive.
  const alive = new Map((await tokens.activeSessions(userId)).map((r) => [r.sessionId, r]));
  const out = found.filter((s) => alive.has(s.sid));
  for (const [sid, r] of alive) if (!out.some((s) => s.sid === sid)) out.push({ sid, createdAt: r.createdAt });
  return out
    .map((s) => ({ ...s, current: s.sid === currentSid }))
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
}

// Kills a session: refresh tokens revoked, Redis field removed, and its access tokens denylisted.
async function revoke(userId, sid) {
  await tx((c) => tokens.revokeSession(userId, sid, c));
  try { await cache.redis.hdel(key(userId), field(sid)); } catch { /* Redis is optional */ }
  await cache.set(`deny:sid:${sid}`, '1', config.accessTtlSeconds);
}

async function revokeOne(userId, sid) {
  if (!(await list(userId)).some((s) => s.sid === sid)) throw new HttpError(404, 'Session not found', 'not_found');
  await revoke(userId, sid);
}

async function revokeAll(userId, exceptSid) {
  for (const s of await list(userId, exceptSid)) if (s.sid !== exceptSid) await revoke(userId, s.sid);
}

// Removes the whole hash (used when the account is deleted).
const clear = (userId) => cache.del(key(userId));

module.exports = { create, touch, list, revoke, revokeOne, revokeAll, clear };
