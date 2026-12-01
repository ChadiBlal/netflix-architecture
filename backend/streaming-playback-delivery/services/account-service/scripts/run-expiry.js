// Manually run the expiry job once:  npm run expire
// (marks every ACTIVE subscription whose end_date has passed as EXPIRED)
const { pool } = require('../src/db');
const { redis } = require('../src/redis');
const billing = require('../src/services/billing.service');

(async () => {
  const n = await billing.processExpirations();
  console.log(`Expired ${n} subscription(s)`);
  await pool.end();
  redis.disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
