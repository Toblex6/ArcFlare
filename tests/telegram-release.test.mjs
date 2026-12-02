// Telegram /release: the selected worker's confirmation that releases a
// client-approved FlareHQ Job. Pure + mocked: no DB, RPC, Telegram API or
// funds. Run: npx tsx --test tests/telegram-release.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseReleaseArgs, redactPin, releaseSplit, runRelease, RELEASE_USAGE,
} from '../src/lib/telegram/releaseCommand.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const WORKER = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const PIN = '480317';

function job(overrides = {}) {
  return { id: 'cmjobid000000000000001', seq: 12, status: 'SUBMITTED', providerAddress: WORKER, budget: '1000000', ...overrides };
}

function deps({ session = { walletAddress: WORKER }, found = job(), route = { status: 200, data: { success: true, txHash: '0xabc', feeBps: 25 } } } = {}) {
  const calls = [];
  return {
    calls,
    getSession: async () => session,
    findJob: async () => found,
    explorerTxUrl: (h) => `https://explorer.arc.io/tx/${h}`,
    callRelease: async (input) => {
      calls.push(input);
      if (route instanceof Error) throw route;
      return typeof route === 'function' ? route(input) : route;
    },
  };
}

// Captures every console line written during fn().
async function captureConsole(fn) {
  const lines = [];
  const saved = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) {
    saved[k] = console[k];
    console[k] = (...args) => { lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); };
  }
  try { return { result: await fn(), lines }; } finally { Object.assign(console, saved); }
}

test('parseReleaseArgs: job id, bare or pin= PIN, malformed PIN flagged', () => {
  assert.deepEqual(parseReleaseArgs(['job12']), { jobRef: 'job12', pinSupplied: false, pinMalformed: false });
  assert.deepEqual(parseReleaseArgs(['job12', '1234']), { jobRef: 'job12', pin: '1234', pinSupplied: true, pinMalformed: false });
  assert.deepEqual(parseReleaseArgs(['job12', 'pin=123456']), { jobRef: 'job12', pin: '123456', pinSupplied: true, pinMalformed: false });
  assert.equal(parseReleaseArgs(['job12', '12a4']).pinMalformed, true);
  assert.equal(parseReleaseArgs(['job12', '1234', 'extra']).pinMalformed, true);
  assert.equal(parseReleaseArgs([]).jobRef, undefined);
  assert.match(RELEASE_USAGE, /\/release <jobId> \[PIN\]/);
});

test('releaseSplit matches FlareHQEscrow: fee = amount * 25 / 10000', () => {
  assert.deepEqual(releaseSplit('1000000'), { gross: 1000000n, fee: 2500n, net: 997500n });
  assert.deepEqual(releaseSplit('10000'), { gross: 10000n, fee: 25n, net: 9975n });
  assert.equal(releaseSplit('0'), null);
  assert.equal(releaseSplit('abc'), null);
  const sol = read('contracts/FlareHQEscrow.sol');
  assert.match(sol, /FEE_BPS = 25;/);
  assert.match(sol, /\(amount \* FEE_BPS\) \/ BPS_DENOMINATOR/);
});

test('wrong user is rejected before the release route is called', async () => {
  const d = deps({ session: { walletAddress: OTHER } });
  const text = await runRelease(d, 'tg1', 'job12', PIN);
  assert.match(text, /Only the worker selected for job12/);
  assert.equal(d.calls.length, 0);

  const unassigned = deps({ found: job({ providerAddress: null }) });
  assert.match(await runRelease(unassigned, 'tg1', 'job12'), /Only the worker selected/);
  assert.equal(unassigned.calls.length, 0);

  // The route's own provider check (403) maps to the same reply.
  const routeDenied = deps({ route: { status: 403, data: { success: false, error: 'Only the selected provider can accept release.' } } });
  assert.match(await runRelease(routeDenied, 'tg1', 'job12'), /Only the worker selected for job12/);
});

test('no session, unknown job', async () => {
  assert.match(await runRelease(deps({ session: null }), 'tg1', 'job12'), /\/start first/);
  assert.match(await runRelease(deps({ found: null }), 'tg1', 'job99'), /Job job99 not found/);
});

test('not approved by the client is rejected', async () => {
  const d = deps({ route: { status: 409, data: { success: false, error: 'The client must approve the submission first.' } } });
  const text = await runRelease(d, 'tg1', 'job12');
  assert.match(text, /client hasn't approved your delivery for job12 yet/);

  for (const status of ['OPEN', 'SELECTED', 'FUNDED', 'DISPUTED', 'REFUNDED', 'CANCELLED']) {
    const early = deps({ found: job({ status }) });
    const reply = await runRelease(early, 'tg1', 'job12');
    assert.ok(reply.startsWith('job12 '), `${status}: ${reply}`);
    assert.equal(early.calls.length, 0, `${status} must not reach the route`);
  }
});

test('PIN required, wrong PIN, locked and rate limit', async () => {
  const required = deps({ route: { status: 403, data: { success: false, code: 'STEP_UP_REQUIRED', error: 'This action needs your payment PIN.' } } });
  assert.match(await runRelease(required, 'tg1', 'job12'), /needs your payment PIN\. Send \/release job12 <PIN>/);
  assert.equal(required.calls[0].pin, undefined);

  const wrong = deps({ route: { status: 403, data: { success: false, code: 'STEP_UP_FAILED', remainingAttempts: 3 } } });
  assert.match(await runRelease(wrong, 'tg1', 'job12', '1111'), /Wrong payment PIN\. 3 attempts left/);

  const locked = deps({ route: { status: 423, data: { success: false, code: 'STEP_UP_LOCKED' } } });
  assert.match(await runRelease(locked, 'tg1', 'job12', PIN), /locked for 15 minutes/);

  const limited = deps({ route: { status: 429, data: { error: 'Too many requests' } } });
  assert.match(await runRelease(limited, 'tg1', 'job12', PIN), /Too many attempts/);
});

test('success: PIN forwarded once, net amount and fee shown', async () => {
  const d = deps();
  const text = await runRelease(d, 'tg1', 'job12', PIN);
  assert.equal(d.calls.length, 1);
  assert.deepEqual(d.calls[0], { telegramUserId: 'tg1', walletAddress: WORKER, jobId: 'cmjobid000000000000001', pin: PIN });
  assert.match(text, /Payment released for job12\./);
  assert.match(text, /You received 0\.997500 USDC \(1\.000000 USDC minus the 0\.25% fee of 0\.002500 USDC\)/);
  assert.match(text, /https:\/\/explorer\.arc\.io\/tx\/0xabc/);
  assert.ok(!text.includes(PIN));
});

test('already released', async () => {
  const done = deps({ found: job({ status: 'COMPLETED' }) });
  assert.match(await runRelease(done, 'tg1', 'job12'), /already released/);
  assert.equal(done.calls.length, 0);
  const replay = deps({ route: { status: 200, data: { success: true, replayed: true } } });
  assert.match(await runRelease(replay, 'tg1', 'job12'), /already released/);
});

test('PIN never appears in replies or console output, even in errors', async () => {
  const scenarios = [
    deps(),
    deps({ route: new Error(`upstream echoed x-consumer-pin=${PIN}`) }),
    deps({ route: { status: 500, data: { error: `bad header ${PIN}` } } }),
    deps({ route: { status: 403, data: { code: 'STEP_UP_FAILED', remainingAttempts: 1 } } }),
  ];
  const { result, lines } = await captureConsole(() => Promise.all(scenarios.map((d) => runRelease(d, 'tg1', 'job12', PIN))));
  for (const reply of result) assert.ok(!reply.includes(PIN), reply);
  assert.ok(lines.every((l) => !l.includes(PIN)), lines.join('\n'));
  assert.equal(redactPin(`a ${PIN} b ${PIN}`, PIN), 'a [redacted] b [redacted]');
});

test('webhook deletes the PIN message, rejects malformed PINs and logs nothing sensitive', async () => {
  process.env.TELEGRAM_WEBHOOK_SECRET = 'test-secret';
  process.env.TELEGRAM_BOT_TOKEN = 'test-token';
  const { POST } = await import('../src/app/api/telegram/webhook/route.ts');
  const { NextRequest } = await import('next/server');
  const savedFetch = globalThis.fetch;
  const sent = [];
  let deleteOk = true;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push({ method: String(url).split('/').pop(), body });
    const ok = String(url).endsWith('/deleteMessage') ? deleteOk : true;
    return new Response(JSON.stringify({ ok }), { status: ok ? 200 : 400 });
  };
  const update = (id, text) => new NextRequest('http://internal/api/telegram/webhook', {
    method: 'POST',
    headers: { 'x-telegram-bot-api-secret-token': 'test-secret', 'content-type': 'application/json' },
    body: JSON.stringify({ update_id: id, message: { message_id: 77, from: { id: 555 }, chat: { id: 555 }, text } }),
  });
  try {
    // Malformed PIN: never reaches the handler (no DB), message still deleted.
    const { lines } = await captureConsole(async () => {
      await POST(update(990001, '/release job12 98a7'));
      deleteOk = false;
      await POST(update(990002, '/release job12 98a7x'));
    });
    const deletes = sent.filter((s) => s.method === 'deleteMessage');
    assert.equal(deletes.length, 2);
    assert.deepEqual(deletes[0].body, { chat_id: 555, message_id: 77 });
    const replies = sent.filter((s) => s.method === 'sendMessage').map((s) => s.body.text);
    assert.match(replies[0], /PIN is 4 to 6 digits/);
    assert.ok(!replies[0].includes('delete it from this chat yourself'));
    assert.match(replies[1], /couldn't delete your message with your PIN\. Please delete it/);
    for (const r of replies) assert.ok(!r.includes('98a7'), r);
    assert.ok(lines.every((l) => !l.includes('98a7')), lines.join('\n'));

    // No job id: usage, nothing to delete.
    sent.length = 0;
    await POST(update(990003, '/release'));
    assert.equal(sent.filter((s) => s.method === 'deleteMessage').length, 0);
    assert.match(sent.find((s) => s.method === 'sendMessage').body.text, /Usage: \/release <jobId> \[PIN\]/);
  } finally {
    globalThis.fetch = savedFetch;
  }
});

test('wiring: real release route, unchanged step-up gate, menu and help list /release', () => {
  const webhook = read('src/app/api/telegram/webhook/route.ts');
  assert.match(webhook, /case '\/release'/);
  assert.match(webhook, /deleteMessage/);
  assert.match(webhook, /redactPin\(String\(circleMessage\), sensitivePin\)/);
  const confirmBranch = webhook.slice(webhook.indexOf("case '/confirm'"), webhook.indexOf("case '/cancel'"));
  assert.ok(confirmBranch.includes('sensitivePin = /^\\d{4,6}$/.test'));
  assert.match(confirmBranch, /deleteUserMessage\(chatId, message\.message_id\)/);
  assert.ok(confirmBranch.indexOf('deleteUserMessage') < confirmBranch.indexOf('handleConfirmWithdraw'));
  assert.match(confirmBranch, /couldn't delete your message with your PIN/);

  const bot = read('src/lib/telegram/botHandlers.ts');
  assert.match(bot, /export async function handleRelease/);
  assert.match(bot, /@\/app\/api\/flarehq-jobs\/\[id\]\/release\/route/);
  assert.match(bot, /headers\[CONSUMER_PIN_HEADER\] = releasePin/);
  assert.match(bot, /`\/release <jobId> \[PIN\]/);

  const route = read('src/app/api/flarehq-jobs/[id]/release/route.ts');
  assert.match(route, /requireFlareHQJobActor\(req, job\.providerAddress\)/);
  assert.match(route, /requireConsumerStepUpForActor\(req, auth\.actor, "consumer\.escrow-act"\)/);
  assert.match(route, /The client must approve the submission first\./);
  assert.ok(route.indexOf('escrow.findUnique') < route.indexOf('const stepUp = await requireConsumerStepUpForActor'), 'client approval is checked before step-up');

  const stepUp = read('src/lib/auth/consumerStepUp.ts');
  assert.match(stepUp, /checkRateLimit\(req, "withdraw"\)/);
  assert.match(stepUp, /MAX_CONSUMER_PIN_ATTEMPTS = 5/);

  assert.match(read('scripts/telegram-commands.mjs'), /command: 'release'/);
});
