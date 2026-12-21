// Real production handlers/helpers, explicit in-memory dependencies only.
// No dotenv, Prisma client, database, wallet SDK, RPC or outbound email.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as jose from 'jose';
import { readFileSync } from 'node:fs';
import { loadTypescript } from './fixtures/load-typescript.mjs';

const file = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
function setup(options = {}) {
  const logs = [], sent = [], resetCodes = [], limits = [], migrations = [];
  const password = crypto.randomBytes(24).toString('hex');
  const key = crypto.randomBytes(32);
  const merchant = { id: 'merchant-a', email: 'owner@example.test', businessName: 'Example',
    passwordHash: 'synthetic-password-hash', verified: true, active: true, sessionVersion: 3, walletProvider: 'EXTERNAL', ...options.merchant };
  let rows = [], count = 0, failSend = false, failDb = false, deny = null;
  const matches = (row, where) => Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object') {
      if ('gt' in v) return +row[k] > +v.gt;
      if ('gte' in v) return +row[k] >= +v.gte;
      if ('lt' in v) return row[k] < v.lt;
    }
    return row[k] === v;
  });
  const otpDb = {
    create: async ({ data }) => { if (failDb) throw new Error(password); const row = { id: `otp-${++count}`, attempts: 0, consumedAt: null, createdAt: new Date(), ...data }; rows.push(row); return row; },
    findMany: async ({ where }) => { if (failDb) throw new Error(password); return rows.filter((r) => matches(r, where)).slice(-1).map((r) => ({ ...r })); },
    update: async ({ where }) => { const row = rows.find((r) => matches(r, where)); if (!row) throw new Error('Missing row'); row.attempts++; return { attempts: row.attempts }; },
    delete: async ({ where }) => { rows = rows.filter((r) => !matches(r, where)); },
    deleteMany: async ({ where }) => { if (failDb) throw new Error(password); const before = rows.length; rows = rows.filter((r) => !matches(r, where)); return { count: before - rows.length }; },
  };
  class MockResponse extends Response {
    cookies = { values: new Map(), set: (name, value, opts) => { this.cookies.values.set(name, { value, ...opts }); } };
    static json(body, init) { return new MockResponse(JSON.stringify(body), init); }
  }
  const stubs = {
    'node:crypto': crypto, jose,
    '@/lib/publicOrigin': loadTypescript('src/lib/publicOrigin.ts', {}),
    'next/server': { NextResponse: MockResponse },
    '@/lib/prisma': { prisma: { consumerEmailOtp: otpDb, merchant: {
      findUnique: async ({ where }) => matches(merchant, where) ? { ...merchant } : null,
      findMany: async ({ where }) => merchant.email.toLowerCase() === where.email.equals.toLowerCase() ? [{ ...merchant }] : [],
      update: async ({ where, data }) => { if (!matches(merchant, where)) throw new Error('Missing row'); for (const [k, v] of Object.entries(data)) merchant[k] = v?.increment ? (merchant[k] ?? 0) + v.increment : v; return { ...merchant }; },
      updateMany: async ({ where, data }) => { if (!matches(merchant, where)) return { count: 0 }; for (const [k, v] of Object.entries(data)) merchant[k] = v?.increment ? (merchant[k] ?? 0) + v.increment : v; return { count: 1 }; },
    } } },
    '@/lib/auth/secrets': { requireJwtSecret: () => { if (options.missingSecret) throw new Error('Missing signing config'); return key; }, tryJwtSecret: () => key },
    '@/lib/ratelimit': { checkRateLimit: async () => ({ allowed: true }), checkMerchantLoginLimit: async (_req, scope, account) => { limits.push({ scope, account }); return !deny || !deny(scope, account); } },
    bcryptjs: { default: { compare: async (candidate) => candidate === password, hash: async () => 'synthetic-new-hash' } },
    '@/lib/merchant/walletMigration': { ensureMerchantMainnetWallet: async () => { migrations.push(true); return { migrated: false }; } },
    '@/lib/wallets/upgradeGuards': { WALLET_UPGRADED_MESSAGE: 'Upgraded' },
    '@/lib/email': { generateVerificationCode: () => String(crypto.randomInt(100000, 1000000)), sendPasswordResetEmail: async (_email, _businessName, code) => { resetCodes.push(code); },
      sendConsumerOtpEmail: async (email, code, purpose) => { if (failSend) throw new Error(code); sent.push({ email, code, purpose }); } },
  };
  const compile = (path) => loadTypescript(path, { ...stubs, ...Object.fromEntries(Object.entries(stubs).map(([k, v]) => [k.replace('@/', '@/src/'), v])) }, {
    console: Object.fromEntries(['log', 'error', 'warn', 'debug', 'info'].map((k) => [k, (...args) => logs.push(args)])),
  });
  const otp = compile('src/lib/auth/consumerOtp.ts'); stubs['@/lib/auth/consumerOtp'] = otp;
  stubs['@/lib/auth/merchantEmail'] = compile('src/lib/auth/merchantEmail.ts');
  stubs['@/lib/auth/verificationCodes'] = loadTypescript('src/lib/auth/verificationCodes.ts', { 'node:crypto': crypto });
  const proofs = loadTypescript('src/lib/auth/merchantLoginCode.ts', stubs, { process: { env: { NODE_ENV: 'production', NEXT_PUBLIC_BASE_URL: 'https://example.test' } } }); stubs['@/lib/auth/merchantLoginCode'] = proofs;
  const { POST } = compile('src/app/api/merchant/login/route.ts');
  const { resolveMerchant } = compile('src/lib/middleware/withMerchantAuth.ts');
  const forgot = compile('src/app/api/merchant/forgot-password/route.ts');
  const reset = compile('src/app/api/merchant/reset-password/route.ts');
  const request = (body, cookies = {}, headers = {}) => ({ url: 'https://example.test/api/merchant/login',
    headers: new Headers(headers), cookies: { get: (name) => cookies[name] ? { value: cookies[name] } : undefined }, json: async () => body });
  const post = (body, cookies, headers) => POST(request(body, cookies, headers));
  const login = (cookies) => post({ email: merchant.email, password }, cookies);
  const challengeCookies = (response) => ({ [proofs.MERCHANT_CHALLENGE_COOKIE]: response.cookies.values.get(proofs.MERCHANT_CHALLENGE_COOKIE)?.value });
  const verify = (response, code = sent.at(-1)?.code, rememberDevice = true) => post({ action: 'verify', code, rememberDevice }, challengeCookies(response));
  return { POST, merchant, logs, sent, resetCodes, limits, migrations, otp, proofs, request, post, login, challengeCookies, verify, resolveMerchant, forgot, reset,
    expiredDevice: () => new jose.SignJWT({ sessionVersion: merchant.sessionVersion }).setProtectedHeader({ alg: 'HS256' }).setSubject(merchant.id).setAudience('merchant-login-device').setIssuedAt().setExpirationTime(1).sign(key),
    rows: () => rows, failSend: () => { failSend = true; }, failDb: () => { failDb = true; }, setDeny: (v) => { deny = v; },
    privateValues: () => [password, ...sent.map((v) => v.code)],
  };
}
function noSession(response) { assert.equal(response.cookies.values.has('merchant_token'), false); }

test('mixed-case legacy email supports lowercase login, forgot and reset without rewriting the row', async () => {
  const s = setup({ merchant: { email: 'Legacy.Owner@Example.Test' } });
  const response = await s.post({ email: '  LEGACY.OWNER@example.test ', password: s.privateValues()[0] });
  assert.equal(response.status, 200); assert.equal((await response.json()).requiresCode, true); noSession(response);
  const forgot = await s.forgot.POST(s.request({ email: 'legacy.owner@EXAMPLE.test' }));
  assert.equal(forgot.status, 200);
  // Controlled in-memory issuance; never outbound email or live credentials.
  const reset = await s.reset.POST(s.request({ email: 'LEGACY.OWNER@example.test', code: s.resetCodes.at(-1), newPassword: 'synthetic-new-password' }));
  assert.equal(reset.status, 200); assert.equal(s.merchant.email, 'Legacy.Owner@Example.Test');
});

test('new browser needs email code and performs no wallet work/session issuance', async () => {
  const s = setup({ merchant: { walletProvider: 'CIRCLE', circleWalletId: 'mock-wallet' } });
  const response = await s.login();
  assert.equal(response.status, 200); assert.equal((await response.json()).requiresCode, true); noSession(response);
  assert.equal(s.migrations.length, 0); assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].purpose, 'merchant-login'); assert.equal(s.rows()[0].purpose, 'MERCHANT_LOGIN');
  assert.equal(s.rows()[0].accountId, s.merchant.id);
  assert.ok(+s.rows()[0].expiresAt - Date.now() > 599000);
  assert.ok(/^\d{6}$/.test(s.sent[0].code));
  assert.ok(!JSON.stringify(s.rows()).includes(s.sent[0].code));
});
test('public-origin login works behind an internal proxy URL; foreign and spoofed origins fail', async () => {
  const s = setup();
  const req = s.request({ email: s.merchant.email, password: s.privateValues()[0] }, {}, { origin: 'https://example.test' });
  req.url = 'http://localhost:10000/api/merchant/login';
  const response = await s.POST(req);
  assert.equal(response.status, 200); assert.equal((await response.json()).requiresCode, true); noSession(response);
  for (const origin of ['https://foreign.test', 'null', 'https://example.test.foreign.test', 'https://example.test:444']) {
    const blocked = s.request({}, {}, { origin, 'x-forwarded-host': 'foreign.test', 'x-forwarded-proto': 'https' });
    blocked.url = req.url;
    const result = await s.POST(blocked);
    assert.equal(result.status, 403); noSession(result);
    assert.equal((await result.json()).errorCode, 'INVALID_REQUEST');
  }
  assert.equal(s.sent.length, 1);
});
test('origin guard preserves direct/local and absent-Origin clients, with no forwarded-host trust', () => {
  const { proofs } = setup();
  assert.equal(proofs.isMerchantLoginOrigin('http://localhost:3000', 'http://localhost:3000/api/merchant/login', { NODE_ENV: 'development' }), true);
  assert.equal(proofs.isMerchantLoginOrigin(null, 'http://localhost:10000/api/merchant/login'), true);
  assert.equal(proofs.isMerchantLoginOrigin('https://flarehq.xyz', 'http://localhost:10000/api/merchant/login', { NODE_ENV: 'production' }), true);
  assert.equal(proofs.isMerchantLoginOrigin('https://foreign.test', 'http://localhost:10000/api/merchant/login', { NODE_ENV: 'production' }), false);
});
test('legacy merchant addresses with uppercase letters still support password login', async () => {
  const s = setup({ merchant: { email: 'Owner@Example.test' } });
  assert.equal((await s.verify(await s.login())).status, 200);
});
test('correct code issues existing session shape and secure 30-day trusted cookie', async () => {
  const s = setup(); const response = await s.verify(await s.login());
  assert.equal(response.status, 200);
  const session = response.cookies.values.get('merchant_token'); assert.ok(!!session?.value);
  const claims = jose.decodeJwt(session.value);
  assert.equal(claims.merchantId, s.merchant.id); assert.equal(claims.sessionVersion, 3);
  const device = response.cookies.values.get(s.proofs.MERCHANT_DEVICE_COOKIE);
  assert.equal(device.httpOnly, true); assert.equal(device.secure, true); assert.equal(device.sameSite, 'lax');
  assert.equal(device.maxAge, 2592000); assert.equal(device.path, '/');
  assert.equal(response.cookies.values.get(s.proofs.MERCHANT_CHALLENGE_COOKIE).maxAge, 0);
});
test('trusted browser skips email but still needs the correct password', async () => {
  const s = setup(); const verified = await s.verify(await s.login());
  const cookies = { [s.proofs.MERCHANT_DEVICE_COOKIE]: verified.cookies.values.get(s.proofs.MERCHANT_DEVICE_COOKIE).value };
  assert.equal((await (await s.login(cookies)).json()).success, true); assert.equal(s.sent.length, 1);
  const rejected = await s.post({ email: s.merchant.email, password: 'wrong' }, cookies);
  assert.equal(rejected.status, 401); noSession(rejected);
});
for (const scenario of ['wrong', 'expired', 'wrong-account', 'wrong-purpose', 'exhausted']) {
  test(`${scenario} code cannot issue a session`, async () => {
    const s = setup(); const challenge = await s.login();
    if (scenario === 'expired') s.rows()[0].expiresAt = new Date(0);
    if (scenario === 'wrong-account') s.rows()[0].accountId = 'merchant-b';
    if (scenario === 'wrong-purpose') s.rows()[0].purpose = 'EMAIL_LOGIN';
    if (scenario === 'exhausted') s.rows()[0].attempts = 5;
    const response = await s.verify(challenge, scenario === 'wrong' ? 'invalid' : s.sent[0].code);
    assert.equal(response.status, 401); noSession(response);
  });
}
test('five incorrect attempts burn the code', async () => {
  const s = setup(); const challenge = await s.login();
  for (let i = 0; i < 5; i++) assert.equal((await s.verify(challenge, 'invalid')).status, 401);
  const response = await s.verify(challenge); assert.equal(response.status, 401); noSession(response);
});
test('single use, including concurrent correct-code claims', async () => {
  const s = setup(); const challenge = await s.login();
  const responses = await Promise.all([s.verify(challenge), s.verify(challenge)]);
  assert.equal(responses.filter((r) => r.status === 200).length, 1);
  assert.equal((await s.verify(challenge)).status, 401);
});
test('a concurrent fifth failure prevents a correct-code claim read before the lockout', async () => {
  const s = setup(); const challenge = await s.login(); s.rows()[0].attempts = 4;
  const responses = await Promise.all([s.verify(challenge, 'invalid'), s.verify(challenge)]);
  assert.equal(responses.filter((r) => r.status === 200).length, 0);
  for (const response of responses) noSession(response);
});
test('remember off clears trust and requires code next time', async () => {
  const s = setup(); const response = await s.verify(await s.login(), undefined, false);
  assert.equal(response.status, 200); assert.equal(response.cookies.values.get(s.proofs.MERCHANT_DEVICE_COOKIE).maxAge, 0);
  const next = await s.login(); assert.equal((await next.json()).requiresCode, true); noSession(next);
});
test('tampered, expired, foreign-account and pre-reset device proofs are rejected', async () => {
  const s = setup();
  const tokens = [
    'tampered', await s.proofs.signLoginProof({ id: 'merchant-b', sessionVersion: 3 }, 'device'),
    await s.proofs.signLoginProof({ id: s.merchant.id, sessionVersion: 2 }, 'device'),
    await s.expiredDevice(),
  ];
  for (const token of tokens) { const response = await s.login({ [s.proofs.MERCHANT_DEVICE_COOKIE]: token }); noSession(response); assert.equal((await response.json()).requiresCode, true); }
});
test('challenge proof cannot serve as a device proof or merchant session', async () => {
  const s = setup(); const challenge = await s.login(); const token = s.challengeCookies(challenge)[s.proofs.MERCHANT_CHALLENGE_COOKIE];
  assert.equal(await s.proofs.readLoginProof(token, 'device'), null);
  assert.equal(Object.hasOwn(jose.decodeJwt(token), 'merchantId'), false);
  assert.equal(await s.resolveMerchant(s.request({}, { merchant_token: token })), null);
});
test('existing merchant sessions continue working; forgot/reset preserves sessionVersion revocation', async () => {
  const s = setup(); const loggedIn = await s.verify(await s.login());
  const cookies = { merchant_token: loggedIn.cookies.values.get('merchant_token').value };
  assert.equal((await s.resolveMerchant(s.request({}, cookies))).id, s.merchant.id);
  const count = s.sent.length;
  assert.equal((await s.forgot.POST(s.request({ email: s.merchant.email }))).status, 200);
  assert.equal(s.sent.length, count); // Reset flow does not issue a login OTP.
  const response = await s.reset.POST(s.request({ email: s.merchant.email, code: s.resetCodes.at(-1), newPassword: 'synthetic-replacement' }));
  assert.equal(response.status, 200); assert.equal(s.merchant.sessionVersion, 4);
  assert.equal(await s.resolveMerchant(s.request({}, cookies)), null);
  assert.equal(s.merchant.resetCode, null);
});
test('password reset or deactivation invalidates an outstanding challenge', async () => {
  for (const change of ['reset', 'deactivate']) {
    const s = setup(); const challenge = await s.login();
    if (change === 'reset') s.merchant.sessionVersion++; else s.merchant.active = false;
    const response = await s.verify(challenge); assert.equal(response.status, 401); noSession(response);
  }
});
test('resend replaces prior code and challenge binding', async () => {
  const s = setup(); const first = await s.login();
  const resent = await s.post({ action: 'resend' }, s.challengeCookies(first));
  assert.equal(resent.status, 200); assert.equal(s.rows().length, 1);
  assert.equal((await s.verify(first)).status, 401); assert.equal((await s.verify(resent)).status, 200);
});
test('per-IP, per-account and cooldown limits fail closed before emailing', async () => {
  for (const scope of ['password', 'send', 'cooldown']) for (const byAccount of [false, true]) {
    if (scope === 'cooldown' && !byAccount) continue;
    const s = setup(); s.setDeny((kind, account) => kind === scope && !!account === byAccount);
    const response = await s.login(); assert.equal(response.status, 429); noSession(response); assert.equal(s.sent.length, 0);
  }
  const s = setup(); const challenge = await s.login(); s.setDeny((kind) => kind === 'verify' || kind === 'cooldown');
  assert.equal((await s.verify(challenge)).status, 429);
  assert.equal((await s.post({ action: 'resend' }, s.challengeCookies(challenge))).status, 429);
  assert.equal(s.sent.length, 1);
});
test('delivery and storage failures never issue sessions or print provider/ORM secrets', async () => {
  for (const failure of ['failSend', 'failDb']) {
    const s = setup(); s[failure](); const response = await s.login();
    assert.equal(response.status, 503); noSession(response); assert.equal(s.logs.length, 0);
    assert.equal(s.rows().length, 0);
    assert.deepEqual(await response.json(), { success: false, errorCode: 'CODE_SEND_FAILED', error: "We couldn't send your code. Please try again." });
  }
});
test('missing JWT config returns a sanitized service error without sending a code', async () => {
  const s = setup({ missingSecret: true }); const response = await s.login();
  assert.equal(response.status, 503); noSession(response);
  assert.equal((await response.json()).errorCode, 'LOGIN_UNAVAILABLE');
  assert.equal(s.sent.length, 0); assert.equal(s.rows().length, 0); assert.equal(s.logs.length, 0);
});
test('unavailable OTP table during verification rejects without a session or exception disclosure', async () => {
  const s = setup(); const challenge = await s.login(); s.failDb();
  const response = await s.verify(challenge);
  assert.equal(response.status, 401); noSession(response);
  const body = await response.text(); assert.equal(JSON.parse(body).errorCode, 'INVALID_CODE');
  assert.ok(s.privateValues().every((secret) => !body.includes(secret))); assert.equal(s.logs.length, 0);
});
test('credential, code, delivery and throttle failures have distinct safe messages', async () => {
  const s = setup();
  const wrong = await s.post({ email: s.merchant.email, password: 'wrong' });
  const wrongBody = await wrong.json(); assert.equal(wrongBody.errorCode, 'INVALID_CREDENTIALS');
  const challenge = await s.login(); const code = await s.verify(challenge, 'invalid');
  const codeBody = await code.json(); assert.equal(codeBody.errorCode, 'INVALID_CODE');
  s.failSend(); const send = await s.login(); const sendBody = await send.json();
  assert.equal(sendBody.errorCode, 'CODE_SEND_FAILED');
  s.setDeny(() => true); const limit = await s.login(); const limitBody = await limit.json();
  assert.equal(limitBody.errorCode, 'RATE_LIMITED'); assert.equal(limit.headers.get('Retry-After'), '60');
  assert.equal(new Set([wrongBody.error, codeBody.error, sendBody.error, limitBody.error]).size, 4);
  for (const response of [wrong, code, send, limit]) noSession(response);
});
test('unknown email, wrong password, inactive and unverified accounts share generic errors', async () => {
  const s = setup(); const wrong = await s.post({ email: s.merchant.email, password: 'wrong' });
  const unknown = await s.post({ email: 'missing@example.test', password: 'wrong' });
  const expected = await wrong.text(); assert.equal(await unknown.text(), expected);
  for (const field of ['active', 'verified']) { const blocked = setup({ merchant: { [field]: false } }); assert.equal(await (await blocked.login()).text(), expected); }
});
test('codes/passwords never appear in logs, JSON responses or persisted rows', async () => {
  const s = setup(); const first = await s.login(); const firstText = await first.text();
  const verified = await s.verify(first); const text = firstText + await verified.text() + JSON.stringify(s.logs) + JSON.stringify(s.rows());
  assert.ok(s.privateValues().every((secret) => !text.includes(secret)));
});
test('real email sender sanitizes provider errors, including thrown errors', async () => {
  const code = String(crypto.randomInt(100000, 1000000)); const logs = [];
  for (const throws of [false, true]) {
    const email = loadTypescript('src/lib/email.ts', { 'node:crypto': crypto, resend: { Resend: class {
      emails = { send: async () => { if (throws) throw new Error(code); return { error: { message: code } }; } };
    } } }, { process: { env: { RESEND_API_KEY: 'synthetic-test-key', RESEND_FROM_EMAIL: 'FlareHQ <signin@example.test>' } }, console: { error: (...args) => logs.push(args) } });
    let failed = false; try { await email.sendConsumerOtpEmail('owner@example.test', code, 'merchant-login'); } catch { failed = true; }
    assert.equal(failed, true); assert.ok(!JSON.stringify(logs).includes(code));
  }
});
test('missing email config loads safely and fails closed before constructing provider or sending', async () => {
  for (const env of [{}, { RESEND_API_KEY: 'synthetic-test-key' }, { RESEND_FROM_EMAIL: 'signin@example.test' }]) {
    let constructed = 0;
    const email = loadTypescript('src/lib/email.ts', { 'node:crypto': crypto, resend: { Resend: class {
      constructor() { constructed++; throw new Error('Provider should not be constructed'); }
    } } }, { process: { env } });
    assert.equal(constructed, 0);
    await assert.rejects(email.sendConsumerOtpEmail('owner@example.test', '123456', 'merchant-login'), /Sign-in email delivery unavailable/);
    assert.equal(constructed, 0);
  }
});
test('configured merchant delivery uses the configured sender and includes the sign-in code', async () => {
  const sent = []; const env = { RESEND_API_KEY: 'synthetic-test-key', RESEND_FROM_EMAIL: 'FlareHQ <signin@example.test>' };
  const email = loadTypescript('src/lib/email.ts', { 'node:crypto': crypto, resend: { Resend: class {
    emails = { send: async (body) => { sent.push(body); return { error: null }; } };
  } } }, { process: { env } });
  await email.sendConsumerOtpEmail('owner@example.test', '123456', 'merchant-login');
  assert.equal(sent.length, 1); assert.equal(sent[0].from, env.RESEND_FROM_EMAIL);
  assert.equal(sent[0].to, 'owner@example.test'); assert.match(sent[0].html, /Confirm your merchant sign-in/);
  assert.match(sent[0].html, /123456/);
});
test('actual in-memory rate limiter enforces 60s account cooldown across IPs and ignores API keys', async () => {
  let now = Date.now();
  const limiter = loadTypescript('src/lib/ratelimit.ts', { 'node:crypto': crypto, 'next/server': {} }, { process: { env: {} }, Date: class extends Date { static now() { return now; } } });
  const req = (ip, apiKey) => ({ headers: new Headers({ 'x-forwarded-for': ip, 'x-api-key': apiKey }) });
  assert.equal(await limiter.checkMerchantLoginLimit(req('a', 'one'), 'cooldown', 'account'), true);
  assert.equal(await limiter.checkMerchantLoginLimit(req('b', 'two'), 'cooldown', 'account'), false);
  now += 60001;
  assert.equal(await limiter.checkMerchantLoginLimit(req('b', 'two'), 'cooldown', 'account'), true);
  for (let i = 0; i < 10; i++) assert.equal(await limiter.checkMerchantLoginLimit(req(`spoof-${i}, edge`, `key-${i}`), 'password'), true);
  assert.equal(await limiter.checkMerchantLoginLimit(req('another-spoof, edge', 'rotated-key'), 'password'), false);
});
test('merchant auth telemetry is suppressed; UI exposes accessible code, resend and back controls', () => {
  const privacy = loadTypescript('src/lib/telemetryPrivacy.ts', {});
  assert.equal(privacy.filterPrivateEvent({ request: { url: 'https://example.test/api/merchant/login' } }), null);
  const ui = file('src/app/merchant/login/page.tsx');
  assert.match(ui, /Enter the 6-digit code we emailed you/); assert.match(ui, /autoComplete="one-time-code"/);
  assert.match(ui, /Remember this device/); assert.match(ui, /useState\(true\)/);
  assert.match(ui, /Back to password login/); assert.match(ui, /Resend code in/);
  assert.doesNotMatch(ui, /console\.|localStorage|sessionStorage/);
});
test('real login page switches from password form to code entry when API requests a challenge', async () => {
  const state = [], requests = [], redirects = []; let cursor = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState: (initial) => { const index = cursor++; if (!(index in state)) state[index] = initial;
      return [state[index], (value) => { state[index] = typeof value === 'function' ? value(state[index]) : value; }]; },
    useEffect: () => {}, Suspense: 'suspense', Fragment: 'fragment',
  };
  const page = loadTypescript('src/app/merchant/login/page.tsx', {
    react: { ...React, default: React }, 'next/image': { default: 'image' }, 'next/link': { default: 'link' },
    'next/navigation': { useRouter: () => ({ push: (path) => redirects.push(path) }), useSearchParams: () => new URLSearchParams() },
  }, { fetch: async (_url, init) => { requests.push(JSON.parse(init.body));
    return { json: async () => requests.length === 1 ? { success: true, requiresCode: true, resendAfter: 60 } : { success: true } }; } });
  const render = () => { cursor = 0; return page.default().props.children[0].type(); };
  const nodes = (node) => Array.isArray(node) ? node.flatMap(nodes) : node && typeof node === 'object' ? [node, ...nodes(node.props?.children)] : [];
  const find = (tree, predicate) => nodes(tree).find(predicate);
  let tree = render();
  find(tree, (n) => n.props.id === 'merchant-email').props.onChange({ target: { value: 'owner@example.test' } });
  find(tree, (n) => n.props.id === 'merchant-password').props.onChange({ target: { value: 'synthetic-password' } });
  tree = render(); await find(tree, (n) => n.type === 'form').props.onSubmit({ preventDefault() {} });
  tree = render();
  assert.equal(find(tree, (n) => n.props.id === 'merchant-password'), undefined);
  const code = find(tree, (n) => n.props.id === 'merchant-login-code');
  assert.ok(code); assert.equal(code.props.autoComplete, 'one-time-code');
  assert.equal(state[0].password, ''); assert.deepEqual(redirects, []);
  code.props.onChange({ target: { value: '123456' } });
  tree = render(); await find(tree, (n) => n.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.deepEqual(requests[1], { action: 'verify', code: '123456', rememberDevice: true });
  assert.deepEqual(redirects, ['/merchant/dashboard']);
});
