// Billing on top of SUBSCRIPTION_PLAN, SUBSCRIPTION and PAYMENT.
//   subscription.status:  pending -> active -> (cancelled | expired)
//   payment.status:       success | failed        payment.method: card (simulated gateway)
// Cards are NEVER stored: POST /payment-methods validates the card and returns a short-lived signed
// token (15 min) that identifies brand/last4/expiry; subscribe() reads the token and charges the
// simulated gateway.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config');
const { tx } = require('../db');
const { HttpError } = require('../utils/errors');
const users = require('../repositories/users.repo');
const repo = require('../repositories/billing.repo');
const gateway = require('./gateway');
const entitlement = require('./entitlement.service');

// Different signing key from access tokens, so a card token can never be used as a login token.
const PM_SECRET = crypto.createHash('sha256').update(`${config.jwtSecret}:payment-method`).digest('hex');

// ---------------------------------------------------------------- helpers
const planView = (p) => p && ({
  code: p.code, name: p.name, priceCents: p.priceCents, currency: p.currency,
  maxStreams: p.maxStreams, maxResolution: p.maxResolution,
});

function subscriptionView(s) {
  if (!s) return { status: 'none' };
  return {
    id: s.id,
    status: s.status,
    plan: { code: s.planCode, name: s.planName, priceCents: s.priceCents, currency: s.currency,
            maxStreams: s.maxStreams, maxResolution: s.maxResolution },
    pendingPlan: null,
    cancelAtPeriodEnd: false,
    currentPeriodStart: s.startDate,
    currentPeriodEnd: s.endDate,
    nextBillingDate: null, // no automatic renewal: the subscription expires at end_date
    canceledAt: null,
  };
}

const paymentView = (i) => ({
  id: i.id, subscriptionId: i.subscriptionId, description: i.description, amountCents: i.amountCents,
  currency: i.currency, status: i.status, method: i.method, transactionRef: i.transactionRef, issuedAt: i.issuedAt,
});

function openMethodToken(userId, token) {
  try {
    const p = jwt.verify(token, PM_SECRET, { algorithms: ['HS256'] });
    if (p.typ !== 'pm' || p.sub !== String(userId)) throw new Error('wrong owner');
    return { brand: p.brand, last4: p.last4, expMonth: p.expMonth, expYear: p.expYear, holderName: p.holderName };
  } catch {
    throw new HttpError(400, 'Payment method is invalid or has expired. Please enter the card again.', 'invalid_payment_method');
  }
}

// ---------------------------------------------------------------- plans & subscription
const listPlans = async () => (await repo.listPlans()).map(planView);

async function getSubscription(userId) {
  return subscriptionView((await repo.liveSubscription(userId)) || (await repo.latestSubscription(userId)));
}

async function subscribe(userId, { planCode, paymentMethodId }) {
  const out = await tx(async (c) => {
    await users.lockById(userId, c);
    await repo.expireStale(userId, c);
    if (await repo.liveSubscription(userId, {}, c)) {
      throw new HttpError(409, 'You already have a subscription. Use PATCH to change plan.', 'already_subscribed');
    }
    const plan = await repo.planByCode(planCode, c);
    if (!plan) throw new HttpError(404, 'Plan not found', 'plan_not_found');
    if (!paymentMethodId) throw new HttpError(400, 'Add a payment method first', 'no_payment_method');
    const method = openMethodToken(userId, paymentMethodId);

    const charge = await gateway.charge({ method, amountCents: plan.priceCents });
    const sub = await repo.insertSubscription(userId, plan.id, plan.durationDays, 'pending', c);
    const payment = await repo.insertPayment({
      subscriptionId: sub.id, amount: plan.priceCents / 100, method: 'card',
      status: charge.ok ? 'success' : 'failed',
      transactionRef: charge.ok ? charge.reference : `failed_${crypto.randomBytes(10).toString('hex')}`,
    }, c);
    await repo.setStatus(sub.id, charge.ok ? 'active' : 'cancelled', c);
    if (!charge.ok) return { failed: { reason: charge.reason, paymentId: payment.id } }; // commit the failed payment, then report
    return { paymentId: payment.id };
  });
  if (out.failed) {
    throw new HttpError(402, `Payment failed: ${out.failed.reason}`, 'payment_failed', out.failed);
  }
  await entitlement.invalidate(userId);
  const payment = await repo.paymentById(userId, out.paymentId);
  return { subscription: await getSubscription(userId), payment: paymentView(payment) };
}

// Plan changes apply immediately (simulated: no extra charge).
async function changePlan(userId, planCode) {
  await tx(async (c) => {
    await users.lockById(userId, c);
    const sub = await repo.liveSubscription(userId, { lock: true }, c);
    if (!sub) throw new HttpError(404, 'No active subscription', 'no_subscription');
    const plan = await repo.planByCode(planCode, c);
    if (!plan) throw new HttpError(404, 'Plan not found', 'plan_not_found');
    if (plan.id === sub.planId) throw new HttpError(409, 'You are already on this plan', 'same_plan');
    await repo.setPlan(sub.id, plan.id, c);
  });
  await entitlement.invalidate(userId);
  return { change: 'changed', subscription: await getSubscription(userId) };
}

// Cancelling ends the subscription immediately (status = cancelled).
async function cancel(userId) {
  await tx(async (c) => {
    await users.lockById(userId, c);
    const sub = await repo.liveSubscription(userId, { lock: true }, c);
    if (!sub) throw new HttpError(404, 'No active subscription', 'no_subscription');
    await repo.setStatus(sub.id, 'cancelled', c);
  });
  await entitlement.invalidate(userId);
  return getSubscription(userId);
}

// ---------------------------------------------------------------- payment methods (stateless)
const listMethods = async () => []; // cards are not stored, see header comment

async function addMethod(userId, { number, expMonth, expYear, holderName }) {
  const card = { brand: gateway.brandOf(number), last4: number.slice(-4), expMonth, expYear, holderName };
  const id = jwt.sign({ typ: 'pm', ...card }, PM_SECRET, { subject: String(userId), expiresIn: 900, algorithm: 'HS256' });
  return { id, ...card, isDefault: true }; // card number and CVC are discarded
}

// ---------------------------------------------------------------- payments
async function listPayments(userId, limit, offset) {
  return (await repo.listPayments(userId, limit, offset)).map(paymentView);
}
async function getPayment(userId, id) {
  const i = await repo.paymentById(userId, id);
  if (!i) throw new HttpError(404, 'Payment not found', 'not_found');
  return paymentView(i);
}

// ---------------------------------------------------------------- background job
// Marks subscriptions whose end_date has passed as expired.
const processExpirations = () => repo.expireStale();

module.exports = {
  listPlans, getSubscription, subscribe, changePlan, cancel,
  listMethods, addMethod, listPayments, getPayment, processExpirations,
};
