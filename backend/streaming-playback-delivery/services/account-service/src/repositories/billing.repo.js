// SUBSCRIPTION_PLAN, SUBSCRIPTION and PAYMENT tables (postgresql_schema.sql).
// Plan "code" used by the API is lower(plan_name); prices are NUMERIC dollars in the DB, cents in the API.
const { query } = require('../db');

const PLAN = `plan_id AS id, lower(plan_name) AS code, plan_name AS name, round(price * 100)::int AS price_cents,
              'USD'::text AS currency, max_screens AS max_streams, video_quality AS max_resolution, duration_days`;

// ---------- plans ----------
const listPlans = (c) => query(`SELECT ${PLAN} FROM subscription_plan ORDER BY price`, [], c);
const planByCode = async (code, c) =>
  (await query(`SELECT ${PLAN} FROM subscription_plan WHERE lower(plan_name) = lower($1)`, [code], c))[0];

// ---------- subscriptions ----------
const SUB_SELECT = `
  SELECT s.subscription_id AS id, s.user_id, s.plan_id, s.start_date, s.end_date, s.status,
         lower(p.plan_name) AS plan_code, p.plan_name AS plan_name, round(p.price * 100)::int AS price_cents,
         'USD'::text AS currency, p.max_screens AS max_streams, p.video_quality AS max_resolution
  FROM subscription s
  JOIN subscription_plan p ON p.plan_id = s.plan_id`;

// A subscription is "live" while it is active and its end_date has not passed.
const liveSubscription = async (userId, { lock = false } = {}, c) =>
  (await query(
    `${SUB_SELECT} WHERE s.user_id = $1 AND s.status = 'active' AND s.end_date >= CURRENT_DATE
     ${lock ? 'FOR UPDATE OF s' : ''}`, [userId], c))[0];

// Latest subscription that was actually paid (failed attempts are ignored).
const latestSubscription = async (userId, c) =>
  (await query(
    `${SUB_SELECT} WHERE s.user_id = $1
       AND EXISTS (SELECT 1 FROM payment pay WHERE pay.subscription_id = s.subscription_id AND pay.status = 'success')
     ORDER BY s.subscription_id DESC LIMIT 1`, [userId], c))[0];

const insertSubscription = async (userId, planId, durationDays, status, c) =>
  (await query(
    `INSERT INTO subscription (user_id, plan_id, start_date, end_date, status)
     VALUES ($1, $2, CURRENT_DATE, CURRENT_DATE + $3::int, $4) RETURNING subscription_id AS id`,
    [userId, planId, durationDays, status], c))[0];

const setStatus = (id, status, c) => query('UPDATE subscription SET status = $2 WHERE subscription_id = $1', [id, status], c);
const setPlan = (id, planId, c) => query('UPDATE subscription SET plan_id = $2 WHERE subscription_id = $1', [id, planId], c);

// Marks finished subscriptions as expired (one user, or everybody when userId is omitted).
const expireStale = async (userId, c) => {
  const res = await (c || require('../db').pool).query(
    `UPDATE subscription SET status = 'expired'
     WHERE status = 'active' AND end_date < CURRENT_DATE ${userId ? 'AND user_id = $1' : ''}`,
    userId ? [userId] : []);
  return res.rowCount;
};

// ---------- payments ----------
const PAY = `pay.payment_id AS id, pay.subscription_id, round(pay.amount * 100)::int AS amount_cents, 'USD'::text AS currency,
             pay.status, pay.method, pay.transaction_ref, pay.payment_date AS issued_at,
             p.plan_name || ' plan' AS description`;
const PAY_FROM = `FROM payment pay JOIN subscription s ON s.subscription_id = pay.subscription_id
                  JOIN subscription_plan p ON p.plan_id = s.plan_id`;

const insertPayment = async ({ subscriptionId, amount, method, status, transactionRef }, c) =>
  (await query(
    `INSERT INTO payment (subscription_id, amount, method, status, transaction_ref)
     VALUES ($1, $2, $3, $4, $5) RETURNING payment_id AS id`,
    [subscriptionId, amount, method, status, transactionRef], c))[0];

const listPayments = (userId, limit, offset, c) =>
  query(`SELECT ${PAY} ${PAY_FROM} WHERE s.user_id = $1 ORDER BY pay.payment_date DESC, pay.payment_id DESC LIMIT $2 OFFSET $3`,
    [userId, limit, offset], c);

const paymentById = async (userId, id, c) =>
  (await query(`SELECT ${PAY} ${PAY_FROM} WHERE s.user_id = $1 AND pay.payment_id = $2`, [userId, id], c))[0];

module.exports = {
  listPlans, planByCode,
  liveSubscription, latestSubscription, insertSubscription, setStatus, setPlan, expireStale,
  insertPayment, listPayments, paymentById,
};
