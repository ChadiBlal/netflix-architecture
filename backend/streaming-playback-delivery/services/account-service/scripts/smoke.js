// End-to-end smoke test. Start the service first, then:  npm run smoke
// BASE_URL defaults to the service itself; use http://localhost:8080 to test through Zuul.
const BASE = process.env.BASE_URL || 'http://localhost:5001';
let passed = 0, failed = 0;

async function call(method, path, { body, token } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
function check(name, cond, extra) {
  if (cond) { passed++; console.log(`  ok   ${name}`); }
  else { failed++; console.log(`  FAIL ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

(async () => {
  const email = `smoke+${Date.now()}@example.com`;
  const pw = 'correct-horse-9';
  const card = { cvc: '123', expMonth: 12, expYear: new Date().getUTCFullYear() + 2, holderName: 'Smoke Test' };
  let r;

  console.log('health / plans');
  r = await call('GET', '/api/users/health'); check('health 200', r.status === 200 && r.body.postgres === 'up', r.body);
  r = await call('GET', '/api/users/plans'); check('3 plans', r.body.plans?.length === 3, r.body);

  console.log('accounts');
  r = await call('POST', '/api/users/register', { body: { email, password: pw, fullName: 'Smoke Tester', country: 'ma' } });
  check('register 201', r.status === 201 && r.body.accessToken, r.body);
  let { accessToken: at, refreshToken: rt } = r.body;
  r = await call('POST', '/api/users/register', { body: { email, password: pw, fullName: 'Dup' } });
  check('duplicate email 409', r.status === 409, r.body);
  r = await call('POST', '/api/users/register', { body: { email: 'bad', password: '1' , fullName: ''} });
  check('validation 400', r.status === 400 && r.body.error.details.length >= 2, r.body);
  r = await call('POST', '/api/users/login', { body: { email, password: 'wrong-password' } });
  check('bad password 401', r.status === 401, r.body);
  r = await call('GET', '/api/users/me'); check('no token 401', r.status === 401);
  r = await call('GET', '/api/users/me', { token: at });
  check('me ok', r.status === 200 && r.body.user.email === email && r.body.user.fullName === 'Smoke Tester' && !r.body.user.passwordHash, r.body);

  console.log('profiles');
  r = await call('GET', '/api/users/me/profiles', { token: at });
  check('default profile exists', r.body.profiles?.length === 1, r.body);
  const firstProfile = r.body.profiles[0].id;
  r = await call('POST', '/api/users/me/profiles', { token: at, body: { name: 'Smoke' } });
  check('duplicate profile name 409', r.status === 409 && r.body.error.code === 'profile_name_taken', r.body);
  for (let i = 0; i < 4; i++) await call('POST', '/api/users/me/profiles', { token: at, body: { name: `P${i}`, isKids: i === 0 } });
  r = await call('POST', '/api/users/me/profiles', { token: at, body: { name: 'Sixth' } });
  check('6th profile 409', r.status === 409 && r.body.error.code === 'profile_limit', r.body);
  r = await call('DELETE', `/api/users/me/profiles/${firstProfile}`, { token: at });
  check('delete profile 204', r.status === 204);

  console.log('billing: no card / bad card / declined card');
  r = await call('GET', '/api/users/plans'); check('plans: Basic SD 799c', r.body.plans.find((p) => p.code === 'basic')?.priceCents === 799 && r.body.plans.find((p) => p.code === 'basic')?.maxResolution === 'SD', r.body);
  r = await call('GET', '/api/users/me/subscription', { token: at }); check('status none', r.body.subscription.status === 'none', r.body);
  r = await call('GET', '/api/users/me/entitlement', { token: at }); check('not entitled', r.body.entitlement.entitled === false, r.body);
  r = await call('POST', '/api/users/me/subscription', { token: at, body: { planCode: 'basic' } });
  check('subscribe w/o card 400', r.status === 400 && r.body.error.code === 'no_payment_method', r.body);
  r = await call('POST', '/api/users/me/payment-methods', { token: at, body: { ...card, number: '4242424242424241' } });
  check('bad luhn 400', r.status === 400, r.body);
  r = await call('POST', '/api/users/me/payment-methods', { token: at, body: { ...card, number: '4000 0000 0000 0002' } });
  check('validate declining card (token, no card stored)', r.status === 201 && r.body.paymentMethod.last4 === '0002' && !('token' in r.body.paymentMethod), r.body);
  const badCardId = r.body.paymentMethod.id;
  r = await call('POST', '/api/users/me/subscription', { token: at, body: { planCode: 'basic', paymentMethodId: 'garbage' } });
  check('invalid card token 400', r.status === 400 && r.body.error.code === 'invalid_payment_method', r.body);
  r = await call('POST', '/api/users/me/subscription', { token: at, body: { planCode: 'basic', paymentMethodId: badCardId } });
  check('declined -> 402', r.status === 402 && r.body.error.code === 'payment_failed', r.body);
  r = await call('GET', '/api/users/me/payments', { token: at });
  check('failed payment logged', r.body.payments.length === 1 && r.body.payments[0].status === 'failed', r.body);
  r = await call('GET', '/api/users/me/subscription', { token: at }); check('failed attempt leaves status none', r.body.subscription.status === 'none', r.body);
  r = await call('GET', '/api/users/me/payment-methods', { token: at }); check('no cards stored', r.body.paymentMethods.length === 0, r.body);

  console.log('billing: subscribe / change / cancel');
  r = await call('POST', '/api/users/me/payment-methods', { token: at, body: { ...card, number: '4242 4242 4242 4242' } });
  check('validate good card', r.status === 201 && r.body.paymentMethod.brand === 'visa', r.body);
  const goodCardId = r.body.paymentMethod.id;
  r = await call('GET', '/api/users/me', { token: goodCardId });
  check('card token is NOT usable as an access token', r.status === 401, r.body);
  r = await call('POST', '/api/users/me/subscription', { token: at, body: { planCode: 'basic', paymentMethodId: goodCardId } });
  check('subscribe 201', r.status === 201 && r.body.subscription.status === 'active' && r.body.payment.amountCents === 799 && r.body.payment.status === 'success', r.body);
  r = await call('POST', '/api/users/me/subscription', { token: at, body: { planCode: 'basic', paymentMethodId: goodCardId } });
  check('double subscribe 409', r.status === 409, r.body);
  r = await call('GET', '/api/users/me/entitlement', { token: at });
  check('entitled (basic, SD, 1 screen)', r.body.entitlement.entitled && r.body.entitlement.maxResolution === 'SD' && r.body.entitlement.maxStreams === 1, r.body);
  r = await call('GET', '/api/users/me/entitlement', { token: at });
  check('entitlement served from Redis cache', r.body.entitlement.cached === true, r.body);

  r = await call('PATCH', '/api/users/me/subscription', { token: at, body: { planCode: 'premium' } });
  check('change plan now', r.body.change === 'changed' && r.body.subscription.plan.code === 'premium', r.body);
  r = await call('GET', '/api/users/me/entitlement', { token: at });
  check('cache invalidated after change (4K, 4 screens)', r.body.entitlement.maxResolution === '4K' && r.body.entitlement.maxStreams === 4, r.body);
  r = await call('PATCH', '/api/users/me/subscription', { token: at, body: { planCode: 'premium' } });
  check('same plan 409', r.status === 409, r.body);
  r = await call('DELETE', '/api/users/me/subscription', { token: at });
  check('cancel', r.body.subscription.status === 'cancelled', r.body);
  r = await call('GET', '/api/users/me/entitlement', { token: at });
  check('no longer entitled after cancel', r.body.entitlement.entitled === false, r.body);
  r = await call('POST', '/api/users/me/subscription', { token: at, body: { planCode: 'standard', paymentMethodId: goodCardId } });
  check('can subscribe again', r.status === 201 && r.body.subscription.plan.code === 'standard', r.body);

  console.log('billing: expiry job (end_date in the past)');
  const billing = require('../src/services/billing.service');
  const { pool } = require('../src/db');
  const { redis } = require('../src/redis');
  await new Promise((res) => redis.status === 'ready' ? res() : redis.once('ready', res)); // wait for the script's own connection
  await pool.query("UPDATE subscription SET start_date = CURRENT_DATE - 31, end_date = CURRENT_DATE - 1 WHERE status = 'active' AND user_id = (SELECT user_id FROM users WHERE email = $1)", [email]);
  await redis.del(`entitlement:${(await call('GET', '/api/users/me', { token: at })).body.user.id}`);
  r = await call('GET', '/api/users/me/entitlement', { token: at });
  check('past end_date -> not entitled even before the job runs', r.body.entitlement.entitled === false, r.body);
  const n = await billing.processExpirations();
  check('expiry job expired 1 subscription', n >= 1, n);
  r = await call('GET', '/api/users/me/subscription', { token: at });
  check('status expired', r.body.subscription.status === 'expired', r.body);
  r = await call('POST', '/api/users/me/subscription', { token: at, body: { planCode: 'basic', paymentMethodId: goodCardId } });
  check('can re-subscribe after expiry', r.status === 201, r.body);

  console.log('payments');
  r = await call('GET', '/api/users/me/payments?limit=2', { token: at });
  check('pagination', r.body.payments.length === 2, r.body);
  r = await call('GET', `/api/users/me/payments/${r.body.payments[0].id}`, { token: at });
  check('payment detail', r.status === 200 && r.body.payment.transactionRef && r.body.payment.method === 'card', r.body);

  console.log('tokens / session security');
  r = await call('POST', '/api/users/refresh', { body: { refreshToken: rt } });
  check('refresh rotates', r.status === 200 && r.body.refreshToken !== rt, r.body);
  const rt2 = r.body.refreshToken; const at2 = r.body.accessToken;
  r = await call('POST', '/api/users/refresh', { body: { refreshToken: rt } });
  check('reusing old refresh token 401', r.status === 401);
  r = await call('POST', '/api/users/refresh', { body: { refreshToken: rt2 } });
  check('reuse detection revoked the whole family', r.status === 401);
  r = await call('POST', '/api/users/login', { body: { email, password: pw } });
  check('login', r.status === 200, r.body);
  const at3 = r.body.accessToken;
  r = await call('POST', '/api/users/logout', { token: at3, body: {} });
  check('logout 204', r.status === 204);
  r = await call('GET', '/api/users/me', { token: at3 });
  check('logged-out access token rejected (Redis denylist)', r.status === 401, r.body);
  r = await call('POST', '/api/users/login', { body: { email, password: pw } });
  const at4 = r.body.accessToken;
  console.log('active sessions (Redis)');
  r = await call('POST', '/api/users/login', { body: { email, password: pw } });
  const atB = r.body.accessToken; const sidB = r.body.sessionId;
  r = await call('GET', '/api/users/me/sessions', { token: at4 });
  check('2 active sessions, 1 current', r.body.sessions.length === 2 && r.body.sessions.filter((x) => x.current).length === 1, r.body);
  check('session has device info (from Redis)', r.body.sessions.every((x) => x.device && x.createdAt), r.body);
  r = await call('DELETE', `/api/users/me/sessions/${sidB}`, { token: at4 });
  check('revoke other session 204', r.status === 204);
  r = await call('GET', '/api/users/me', { token: atB });
  check('revoked session access token rejected', r.status === 401, r.body);
  r = await call('GET', '/api/users/me', { token: at4 });
  check('current session still valid', r.status === 200, r.body);
  r = await call('DELETE', `/api/users/me/sessions/${sidB}`, { token: at4 });
  check('revoking unknown session 404', r.status === 404, r.body);

  r = await call('POST', '/api/users/me/password', { token: at4, body: { currentPassword: 'nope-nope', newPassword: 'another-pass-1' } });
  check('wrong current password 403', r.status === 403, r.body);
  r = await call('POST', '/api/users/me/password', { token: at4, body: { currentPassword: pw, newPassword: 'another-pass-1' } });
  check('password changed 204', r.status === 204);
  r = await call('GET', '/api/users/me', { token: at4 });
  check('password change signed out all sessions', r.status === 401, r.body);
  r = await call('POST', '/api/users/login', { body: { email, password: 'another-pass-1' } });
  check('login with new password', r.status === 200, r.body);
  const at5 = r.body.accessToken;
  r = await call('DELETE', '/api/users/me', { token: at5, body: { password: 'another-pass-1' } });
  check('delete account 204', r.status === 204);
  r = await call('POST', '/api/users/login', { body: { email, password: 'another-pass-1' } });
  check('deleted account cannot login', r.status === 401);

  await pool.end(); redis.disconnect();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
