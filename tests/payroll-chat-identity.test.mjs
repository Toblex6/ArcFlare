// Offline only: transpile pure helper / isolated auth selector, never routes,
// Prisma, dotenv, wallet SDKs or a real fetch implementation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const source = read('../src/lib/payrollChatIdentity.ts');
const exports = ['classifyPayrollSession', 'selectPayrollAccount', 'payrollDraftKey', 'validatePayrollDraft', 'loadPayrollDraft', 'savePayrollDraft'];
const compiled = ts.transpileModule(source.replace(/export /g, '') + `\nreturn { ${exports.join(',')} };`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const { classifyPayrollSession, selectPayrollAccount, payrollDraftKey, validatePayrollDraft, loadPayrollDraft, savePayrollDraft } = new Function(compiled)();
const merchant = { kind: 'merchant', id: 'merchant-1', name: 'Same business', walletAddress: `0x${'ab'.repeat(20)}` };
const consumer = { kind: 'consumer', id: 'consumer-1', name: 'Personal', walletAddress: `0x${'cd'.repeat(20)}` };
const active = (account) => ({ state: 'active', account });
const missing = { state: 'missing' };
const contractor = { name: 'Contractor', address: `0x${'ef'.repeat(20)}`, amount: 2, frequency: 'weekly', intervalDays: 14 };
const draft = { contractors: [contractor], schedule: 'monthly', scheduleIntervalDays: 30 };
function storage() {
  const values = new Map();
  return { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), values };
}

test('same business name cannot share drafts; keys use stable ID and account type', () => {
  const other = { ...merchant, id: 'merchant-2' };
  assert.notEqual(payrollDraftKey(merchant), payrollDraftKey(other));
  assert.notEqual(payrollDraftKey(merchant), payrollDraftKey({ ...merchant, kind: 'consumer' }));
  assert.equal(payrollDraftKey(merchant), payrollDraftKey({ ...merchant, name: 'Renamed', walletAddress: consumer.walletAddress }));
  assert.match(payrollDraftKey(merchant), /v2:merchant:merchant-1$/);
});

test('switching accounts resets absent drafts, and cannot overwrite before hydration', () => {
  const s = storage();
  const a = payrollDraftKey(merchant), b = payrollDraftKey(consumer);
  assert.equal(savePayrollDraft(() => s, a, null, draft), false);
  assert.equal(s.values.size, 0);
  assert.equal(savePayrollDraft(() => s, a, a, draft), true);
  assert.equal(savePayrollDraft(() => s, b, a, draft), false);
  assert.deepEqual(loadPayrollDraft(() => s, b), { contractors: [], schedule: null, scheduleIntervalDays: null });
  assert.deepEqual(loadPayrollDraft(() => s, a), draft);
});

test('hydrate before save preserves an existing draft instead of writing initial empty state', () => {
  const s = storage(), key = payrollDraftKey(merchant);
  s.setItem(key, JSON.stringify(draft));
  const empty = validatePayrollDraft(null);
  assert.equal(savePayrollDraft(() => s, key, null, empty), false);
  const loaded = loadPayrollDraft(() => s, key);
  assert.deepEqual(loaded, draft);
  assert.equal(savePayrollDraft(() => s, key, key, loaded), true);
  assert.deepEqual(JSON.parse(s.getItem(key)), draft);
});

test('legacy name/wallet drafts are never imported', () => {
  const s = storage();
  s.setItem('flarehq:payroll-chat:v1:merchant:Same business', JSON.stringify(draft));
  assert.deepEqual(loadPayrollDraft(() => s, payrollDraftKey(merchant)).contractors, []);
});

test('malformed draft entries, amounts, addresses, cadence and intervals are rejected', () => {
  for (const change of [{ address: '0x123' }, { name: '' }, { amount: 0 }, { amount: -1 }, { amount: Infinity }, { amount: NaN }, { amount: '2' }, { frequency: 'hourly' }, { intervalDays: 0 }, { intervalDays: -2 }, { intervalDays: 1.5 }, { intervalDays: Infinity }, { intervalDays: null }]) {
    assert.deepEqual(validatePayrollDraft({ contractors: [{ ...contractor, ...change }] }).contractors, []);
  }
  assert.deepEqual(validatePayrollDraft({ ...draft, schedule: 'yearly', scheduleIntervalDays: -1 }), { contractors: [contractor], schedule: null, scheduleIntervalDays: null });
  const s = storage(); s.setItem('bad', '{');
  assert.deepEqual(loadPayrollDraft(() => s, 'bad'), validatePayrollDraft(null));
});

test('storage access, parsing, and quota exceptions never escape', () => {
  const throwing = () => { throw new Error('Storage unavailable'); };
  const s = { getItem: throwing, setItem: throwing };
  assert.deepEqual(loadPayrollDraft(throwing, 'k'), validatePayrollDraft(null));
  assert.deepEqual(loadPayrollDraft(() => s, 'k'), validatePayrollDraft(null));
  assert.equal(savePayrollDraft(throwing, 'k', 'k', draft), false);
  assert.equal(savePayrollDraft(() => s, 'k', 'k', draft), false);
});

test('serialization allowlists draft fields, never auth or PIN state', () => {
  const s = storage();
  savePayrollDraft(() => s, 'k', 'k', { ...draft, pin: 'synthetic-sensitive-marker', auth: 'synthetic-sensitive-marker', contractors: [{ ...contractor, pin: 'synthetic-sensitive-marker' }] });
  assert.doesNotMatch(s.getItem('k'), /synthetic-sensitive-marker|"pin"|"auth"/);
});

test('both sessions without a hint require a chooser; one session selects only itself', () => {
  assert.deepEqual(selectPayrollAccount(null, active(merchant), active(consumer)), { kind: 'choose', accounts: [merchant, consumer] });
  assert.deepEqual(selectPayrollAccount(null, active(merchant), missing), { kind: 'selected', account: merchant });
  assert.deepEqual(selectPayrollAccount(null, missing, active(consumer)), { kind: 'selected', account: consumer });
  assert.equal(selectPayrollAccount(null, missing, missing).kind, 'blocked');
});

for (const account of [merchant, consumer]) {
  test(`${account.kind} hint selects only matching active session; missing never falls back`, () => {
    assert.deepEqual(selectPayrollAccount(account.kind, active(merchant), active(consumer)), { kind: 'selected', account });
    const result = selectPayrollAccount(account.kind, account.kind === 'merchant' ? missing : active(merchant), account.kind === 'consumer' ? missing : active(consumer));
    assert.equal(result.kind, 'blocked');
    assert.match(result.message, new RegExp(`Sign in as ${account.kind}`));
  });
}

test('unknown or empty hints fail closed', () => {
  for (const hint of ['', 'admin', 'MERCHANT']) assert.equal(selectPayrollAccount(hint, active(merchant), active(consumer)).kind, 'blocked');
});

test('consumer 409/503 and transport failures are not signed-out and cannot select merchant', () => {
  for (const status of [409, 503, 500, 0]) {
    const session = classifyPayrollSession('consumer', status, {});
    assert.equal(session.state, 'error');
    assert.match(session.message, /retry/i);
    assert.equal(selectPayrollAccount(null, active(merchant), session).kind, 'blocked');
    assert.equal(selectPayrollAccount('consumer', active(merchant), session).kind, 'blocked');
    assert.equal(selectPayrollAccount('merchant', active(merchant), session).kind, 'selected');
  }
  for (const status of [401, 403]) assert.equal(classifyPayrollSession('consumer', status, {}).state, 'missing');
});

test('session profile must supply stable ID and valid wallet; names are honest fallbacks', () => {
  const data = { success: true, account: { id: consumer.id, walletAddress: consumer.walletAddress } };
  assert.deepEqual(classifyPayrollSession('consumer', 200, data), active({ ...consumer, name: 'Flow account' }));
  assert.equal(classifyPayrollSession('consumer', 200, { ...data, account: { walletAddress: consumer.walletAddress } }).state, 'error');
  assert.equal(classifyPayrollSession('consumer', 200, { ...data, account: { id: consumer.id } }).state, 'error');
});

const page = read('../src/app/payroll-chat/page.tsx');
const route = read('../src/app/api/merchant/payroll-assistant/route.ts');
test('page wires keyed reset, hydration guard, explicit account requests and full wallet display', () => {
  assert.match(page, /PayrollWorkspace key=\{payrollDraftKey\(selection.account\)\}/);
  assert.match(page, /if \(hydratedKey !== accountKey\) return/);
  assert.match(page, /savePayrollDraft\(\(\) => localStorage, accountKey, hydratedKey/);
  assert.match(page, /account: identity.kind/);
  assert.match(page, /\?account=\$\{identity.kind\}&vaultAddress=/);
  assert.match(page, /contractor\(s\) from \$\{vaultAddress\}/);
  assert.match(page, /Merchant vault · \{identity.name\} · \{vaultAddress\}/);
  assert.match(page, /Personal wallet · \{identity.name\} · \{vaultAddress\}/);
  assert.match(read('../src/components/DashboardSidebar.tsx'), /\/payroll-chat\?account=merchant/);
  assert.match(read('../src/app/consumer/page.tsx'), /router.push\("\/payroll-chat\?account=consumer"\)/);
});

const ast = ts.createSourceFile('route.ts', route, ts.ScriptTarget.Latest, true);
const resolver = ast.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === 'resolveCaller');
const resolverCode = ts.transpileModule(`${resolver.getText(ast)}\nreturn resolveCaller;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
test('assistant resolves only selected matching auth; invalid/missing hints never try any auth', async () => {
  for (const allowed of [true, false]) {
    const calls = [];
    const resolve = new Function('resolveMerchant', 'resolveConsumerSession', resolverCode)(
      async () => { calls.push('merchant'); return allowed ? { id: merchant.id } : null; },
      async () => { calls.push('consumer'); return allowed ? consumer.walletAddress : null; },
    );
    for (const kind of ['merchant', 'consumer', null, 'invalid']) {
      calls.length = 0;
      const result = await resolve({}, kind);
      assert.deepEqual(calls, kind === 'merchant' || kind === 'consumer' ? [kind] : []);
      assert.equal(result?.type ?? null, allowed && (kind === 'merchant' || kind === 'consumer') ? kind : null);
    }
  }
  assert.match(route, /resolveCaller\(req, body.account\)/);
  assert.match(route, /resolveCaller\(req, req.nextUrl.searchParams.get\('account'\)\)/);
});
