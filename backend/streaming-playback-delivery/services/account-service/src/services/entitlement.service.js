// "Is this user allowed to stream, and at what quality?"
// Cached in Redis under  entitlement:<userId>  (JSON, TTL 60 s). The Streaming service reads this key
// directly, or calls GET /api/users/me/entitlement.
const config = require('../config');
const cache = require('../redis');
const billing = require('../repositories/billing.repo');

const key = (userId) => `entitlement:${userId}`;

async function get(userId) {
  const cached = await cache.get(key(userId));
  if (cached) return { ...JSON.parse(cached), cached: true };

  const sub = await billing.liveSubscription(userId); // active and end_date not passed
  let ent = { entitled: false, status: 'none', plan: null, maxStreams: 0, maxResolution: null, periodEnd: null };
  if (sub) {
    ent = {
      entitled: true,
      status: sub.status,
      plan: sub.planCode,
      maxStreams: sub.maxStreams,
      maxResolution: sub.maxResolution,
      periodEnd: sub.endDate,
    };
  }
  await cache.set(key(userId), JSON.stringify(ent), config.entitlementCacheSeconds);
  return { ...ent, cached: false };
}

const invalidate = (userId) => cache.del(key(userId));

module.exports = { get, invalidate };
