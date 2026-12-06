// Safe offline: node --test tests/payroll-chat-run.test.mjs
// Transpile only the dependency-free orchestration module; never import routes,
// Prisma, wallet code, dotenv, or a real fetch implementation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/payrollChatRun.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source.replace(/export /g, '') + '\nreturn { runPayrollChat };', {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const { runPayrollChat } = new Function(compiled)();
const contractors = [
  { name: 'Alice', address: `0x${'ab'.repeat(20)}`, amount: 2 },
  { name: 'Bob', address: `0x${'cd'.repeat(20)}`, amount: 3 },
];
const proof = 'synthetic-test-proof';
const challenge = { success: false, code: 'STEP_UP_REQUIRED', error: 'This action needs your payment PIN.' };
const initialized = (reference) => ({ success: true, reference });
const settled = { success: true, arcTxHash: 'synthetic-transaction' };

function setup(replies, pin = proof) {
  const calls = [];
  const prompts = [];
  return {
    calls, prompts,
    deps: {
      fetch: async (url, init) => {
        calls.push({ url, init });
        assert.ok(replies.length, 'Unexpected extra request');
        const data = replies.shift();
        if (data instanceof Error) throw data;
        return { ok: data.httpOk ?? data.success === true, json: async () => data };
      },
      requestPin: async (options) => { prompts.push(options); return pin; },
    },
  };
}

for (const stage of ['initialize', 'settle']) {
  test(`consumer ${stage} PIN challenge retries exactly that request and continues once`, async () => {
    const replies = stage === 'initialize'
      ? [challenge, initialized('first'), settled, initialized('second'), settled]
      : [initialized('first'), challenge, settled, initialized('second'), settled];
    const s = setup(replies);
    const run = await runPayrollChat('consumer', contractors, s.deps);
    assert.equal(run.ok, true);
    assert.match(run.summary, /Payroll complete.*2\/2.*5.00 USDC/);
    assert.equal(s.prompts.length, 1);
    assert.equal(s.calls.length, 5);
    const challenged = stage === 'initialize' ? 0 : 1;
    assert.equal(s.calls[challenged].url, s.calls[challenged + 1].url);
    assert.equal(s.calls[challenged].init.body, s.calls[challenged + 1].init.body);
    assert.equal(s.calls[challenged].init.headers['x-consumer-pin'], undefined);
    for (const call of s.calls.slice(challenged + 1)) {
      assert.equal(call.init.headers['x-consumer-pin'], proof);
      assert.ok(!call.init.body.includes(proof));
      assert.ok(!call.url.includes(proof));
    }
    assert.ok(!JSON.stringify(run).includes(proof));
  });
}

test('settle challenge on second recipient never reinitializes or repays the first', async () => {
  const s = setup([initialized('first'), settled, initialized('second'), challenge, settled]);
  const run = await runPayrollChat('consumer', contractors, s.deps);
  assert.equal(run.ok, true);
  assert.deepEqual(s.calls.map((c) => [c.url, JSON.parse(c.init.body).reference]), [
    ['/api/payments/initialize', undefined], ['/api/payments/settle', 'first'],
    ['/api/payments/initialize', undefined], ['/api/payments/settle', 'second'],
    ['/api/payments/settle', 'second'],
  ]);
});

test('cancelling PIN does not retry or attempt later recipients', async () => {
  const s = setup([challenge], null);
  const run = await runPayrollChat('consumer', contractors, s.deps);
  assert.equal(run.ok, false);
  assert.equal(s.calls.length, 1);
  assert.equal(s.prompts.length, 1);
  assert.match(run.summary, /Payroll not completed.*0\/2/);
  assert.match(run.summary, /Payment PIN cancelled/);
  assert.match(run.results[1].status, /NOT ATTEMPTED/);
  assert.doesNotMatch(run.summary, /✅ Payroll complete/);
});

for (const code of ['STEP_UP_FAILED', 'STEP_UP_LOCKED', 'STEP_UP_REQUIRED']) {
  test(`${code} after PIN is terminal, with real failure text and no retry loop`, async () => {
    const s = setup([initialized('first'), challenge, { success: false, code, error: 'Authorization refused by server.' }]);
    const run = await runPayrollChat('consumer', contractors, s.deps);
    assert.equal(run.ok, false);
    assert.equal(s.calls.length, 3);
    assert.equal(s.prompts.length, 1);
    assert.match(run.summary, /Authorization refused by server/);
    assert.match(run.results[1].status, /NOT ATTEMPTED/);
  });
}

test('later PIN challenge after one successful retry does not open another prompt', async () => {
  const s = setup([challenge, initialized('first'), settled, challenge]);
  const run = await runPayrollChat('consumer', contractors, s.deps);
  assert.equal(s.calls.length, 4);
  assert.equal(s.prompts.length, 1);
  assert.equal(run.ok, false);
  assert.match(run.summary, /partially completed.*1\/2.*2.00 USDC/);
});

test('non-PIN failure preserves successful receipts, real error, and successful-only total', async () => {
  const s = setup([initialized('first'), settled, initialized('second'), { success: false, error: 'Insufficient USDC balance.' }]);
  const run = await runPayrollChat('consumer', contractors, s.deps);
  assert.equal(run.ok, false);
  assert.equal(s.prompts.length, 0);
  assert.match(run.summary, /partially completed.*1\/2.*2.00 USDC/);
  assert.match(run.summary, /Bob: FAILED — Insufficient USDC balance/);
});

test('zero successes is not complete and each actual failure is visible', async () => {
  const s = setup([{ success: false, error: 'First rejected.' }, { success: false, error: 'Second rejected.' }]);
  const run = await runPayrollChat('consumer', contractors, s.deps);
  assert.equal(run.ok, false);
  assert.match(run.summary, /Payroll not completed.*0\/2.*0.00 USDC/);
  assert.match(run.summary, /First rejected/);
  assert.match(run.summary, /Second rejected/);
});

test('transport failure is never automatically replayed', async () => {
  const s = setup([initialized('first'), new Error('Finality unknown; check payment reference.')]);
  const run = await runPayrollChat('consumer', contractors.slice(0, 1), s.deps);
  assert.equal(s.calls.length, 2);
  assert.equal(s.prompts.length, 0);
  assert.equal(run.ok, false);
  assert.match(run.summary, /Finality unknown/);
});

test('new run never retains previous run PIN', async () => {
  const s = setup([challenge, initialized('first'), settled, initialized('second'), settled]);
  await runPayrollChat('consumer', contractors.slice(0, 1), s.deps);
  await runPayrollChat('consumer', contractors.slice(1), s.deps);
  assert.equal(s.calls[3].init.headers['x-consumer-pin'], undefined);
});

function batch(statuses, overrides = {}) {
  return {
    success: true, status: 'COMPLETED', recipientCount: 2,
    successCount: statuses.filter((s) => s === 'SUCCESS').length,
    totalAmount: 5, batchRef: 'offline-batch',
    results: statuses.map((status, i) => ({ status, label: contractors[i].name, amount: contractors[i].amount, error: status === 'FAILED' ? 'Recipient rejected.' : undefined })),
    ...overrides,
  };
}

for (const [status, statuses, heading, total] of [
  ['COMPLETED', ['SUCCESS', 'SUCCESS'], 'Payroll complete', '5.00'],
  ['PARTIAL_FAILURE', ['SUCCESS', 'FAILED'], 'Payroll partially completed', '2.00'],
  ['FAILED', ['FAILED', 'FAILED'], 'Payroll not completed', '0.00'],
  ['AWAITING_SIGNATURES', ['PENDING_SIGNATURE', 'PENDING_SIGNATURE'], 'Payroll not completed', '0.00'],
]) {
  test(`merchant ${status} reports actual outcomes, not HTTP success or attempted total`, async () => {
    const s = setup([batch(statuses, { status })]);
    const run = await runPayrollChat('merchant', contractors, s.deps);
    assert.equal(run.ok, status === 'COMPLETED');
    assert.ok(run.summary.includes(`${heading} —`));
    assert.ok(run.summary.includes(`${total} USDC`));
    if (status === 'PARTIAL_FAILURE' || status === 'FAILED') assert.match(run.summary, /Recipient rejected/);
    if (status === 'AWAITING_SIGNATURES') assert.match(run.summary, /PENDING — wallet approval required/);
    assert.equal(s.calls.length, 1);
  });
}

test('merchant PIN challenge resumes exactly the same batch once', async () => {
  const s = setup([challenge, batch(['SUCCESS', 'SUCCESS'])]);
  const run = await runPayrollChat('merchant', contractors, s.deps);
  assert.equal(run.ok, true);
  assert.equal(s.calls.length, 2);
  assert.equal(s.prompts.length, 1);
  assert.equal(s.calls[0].init.body, s.calls[1].init.body);
  assert.equal(s.calls[1].init.headers['x-consumer-pin'], proof);
});

for (const overrides of [
  { results: [] }, { successCount: 1 }, { recipientCount: 3 }, { status: 'PROCESSING' },
]) {
  test(`merchant incomplete evidence cannot claim completion (${Object.keys(overrides)[0]})`, async () => {
    const s = setup([batch(['SUCCESS', 'SUCCESS'], overrides)]);
    const run = await runPayrollChat('merchant', contractors, s.deps);
    assert.equal(run.ok, false);
    assert.doesNotMatch(run.summary, /✅ Payroll complete/);
  });
}

test('merchant API rejection surfaces actual failure without misleading wallet connection error', async () => {
  const s = setup([{ success: false, error: 'Spend limit rejected.' }]);
  await assert.rejects(runPayrollChat('merchant', contractors, s.deps), /Spend limit rejected/);
  assert.equal(s.calls.length, 1);
});

test('HTTP failure cannot be treated as a successful payment', async () => {
  const s = setup([{ success: true, httpOk: false, error: 'Service unavailable.' }]);
  await assert.rejects(runPayrollChat('merchant', contractors, s.deps), /Service unavailable/);
});

test('run snapshot is unchanged while PIN dialog is open', async () => {
  const mutable = contractors.map((c) => ({ ...c }));
  const s = setup([challenge, initialized('first'), settled, initialized('second'), settled]);
  s.deps.requestPin = async () => { mutable[1].amount = 999; return proof; };
  await runPayrollChat('consumer', mutable, s.deps);
  assert.equal(JSON.parse(s.calls[3].init.body).amount, 3);
});

const page = readFileSync(new URL('../src/app/payroll-chat/page.tsx', import.meta.url), 'utf8');
test('page renders shared PIN dialog in both shells and only schedules a fully successful run', () => {
  assert.match(page, /import \{ useSecurePinDialog \} from "@\/components\/SecurePinDialog"/);
  assert.equal((page.match(/\{pinDialog\}/g) || []).length, 2);
  assert.match(page, /await runPayrollChat\([\s\S]*?\{ fetch, requestPin \}\)/);
  assert.match(page, /if \(run\.ok && schedule && vaultAddress\)/);
  assert.doesNotMatch(page, /friendlyWalletError/);
  assert.match(page, /if \(!input\.trim\(\) \|\| sendingRef\.current\) return/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|console\./);
});

const pageAst = ts.createSourceFile('page.tsx', page, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let sendHandler;
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(pageAst) === 'handleSend') sendHandler = node.initializer;
  ts.forEachChild(node, visit);
}
visit(pageAst);
assert.ok(sendHandler && ts.isArrowFunction(sendHandler));
const handlerCode = ts.transpileModule(`return (${sendHandler.getText(pageAst)});`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

function setupPage(run) {
  const messages = [];
  const receipts = [];
  const sending = [];
  const lock = { current: false };
  let runCalls = 0;
  let scheduleCalls = 0;
  const deps = {
    input: 'run payroll', sendingRef: lock, hydratedKey: 'consumer:test', accountKey: 'consumer:test',
    addMessage: (role, text) => messages.push({ role, text }),
    setInput: () => {}, setSending: (value) => sending.push(value),
    extractPartialAdd: () => null, setPendingAdd: () => {}, pendingAdd: null,
    fetch: async (url) => {
      assert.equal(url, '/api/merchant/payroll-assistant');
      return { ok: true, json: async () => ({ success: true, intent: { type: 'run_payroll' } }) };
    },
    contractors, schedule: 'weekly', vaultAddress: contractors[0].address, messages: [],
    parsePayrollCommand: () => ({ type: 'run_payroll' }), identity: { kind: 'consumer' },
    runPayrollChat: async (...args) => { runCalls++; return run(...args); },
    requestPin: async () => proof,
    setReceipts: (update) => receipts.push(...update([])),
    registerSchedules: async () => { scheduleCalls++; return 2; },
  };
  const send = new Function(...Object.keys(deps), handlerCode)(...Object.values(deps));
  return { send, messages, receipts, sending, lock, counts: () => ({ runCalls, scheduleCalls }) };
}

test('page preserves partial receipts, shows real run summary, and skips automatic scheduling', async () => {
  const results = [{ label: 'Alice', amount: 2, status: 'SUCCESS' }, { label: 'Bob', amount: 3, status: 'FAILED — Balance too low.' }];
  const s = setupPage(async () => ({ ok: false, results, summary: 'Payroll partially completed — Balance too low.' }));
  await s.send();
  assert.deepEqual(s.receipts, results);
  assert.ok(s.messages.some((m) => m.text === 'Payroll partially completed — Balance too low.'));
  assert.deepEqual(s.counts(), { runCalls: 1, scheduleCalls: 0 });
  assert.deepEqual(s.sending, [true, false]);
  assert.equal(s.lock.current, false);
});

test('page displays actual thrown run error and releases busy lock', async () => {
  const s = setupPage(async () => { throw new Error('Payment PIN locked. Try later.'); });
  await s.send();
  assert.ok(s.messages.some((m) => m.text === 'Payment PIN locked. Try later.'));
  assert.deepEqual(s.counts(), { runCalls: 1, scheduleCalls: 0 });
  assert.equal(s.lock.current, false);
});

test('concurrent page submit cannot run a second batch while PIN or execution is pending', async () => {
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const s = setupPage(() => pending);
  const first = s.send();
  await s.send();
  finish({ ok: true, results: [], summary: 'Confirmed test run.' });
  await first;
  assert.deepEqual(s.counts(), { runCalls: 1, scheduleCalls: 1 });
  assert.equal(s.lock.current, false);
});
