// Safe offline: node --test tests/consumer-spending.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/consumerSpending.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(
  source.replace(/export /g, '') + '\nreturn { summarizeSpending, spendingReply, SPENDING_ROW_LIMIT };',
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;
const { summarizeSpending, spendingReply, SPENDING_ROW_LIMIT } = new Function(compiled)();

const ME = `0x${'11'.repeat(20)}`;
const OTHER = `0x${'22'.repeat(20)}`;
const NOW = new Date('2026-12-06T12:00:00Z');

test('sums only the caller\'s settled outgoing payments this month', () => {
  const s = summarizeSpending([
    { senderEmail: ME, amount: '2.5', currency: 'USDC', status: 'SUCCESS', timestamp: new Date('2026-12-01T00:00:01Z') },
    { senderEmail: ME, amount: 1.25, currency: 'USDC', status: 'COMPLETED', timestamp: new Date('2026-12-05T10:00:00Z') },
    { senderEmail: ME, amount: 3, currency: 'EURC', status: 'SUCCESS', timestamp: new Date('2026-12-03T10:00:00Z') },
    // excluded: other sender, failed status, prior month, unparseable amount
    { senderEmail: OTHER, amount: 99, currency: 'USDC', status: 'SUCCESS', timestamp: new Date('2026-12-04T10:00:00Z') },
    { senderEmail: ME, amount: 50, currency: 'USDC', status: 'FAILED', timestamp: new Date('2026-12-04T10:00:00Z') },
    { senderEmail: ME, amount: 40, currency: 'USDC', status: 'SUCCESS', timestamp: new Date('2026-11-30T23:59:59Z') },
    { senderEmail: ME, amount: 'not-a-number', currency: 'USDC', status: 'SUCCESS', timestamp: new Date('2026-12-04T10:00:00Z') },
  ], ME, NOW);

  assert.equal(s.monthLabel, 'December 2026');
  assert.equal(s.totals.USDC, '3.750000');
  assert.equal(s.totals.EURC, '3.000000');
  assert.equal(s.count, 3);
});

test('no rows yields an honest empty reply', () => {
  const s = summarizeSpending([], ME, NOW);
  assert.equal(s.count, 0);
  assert.match(spendingReply(s), /No completed outgoing payments were found in your payment history for December 2026/);
});

test('reply states the real totals and correct pluralisation', () => {
  const one = summarizeSpending([
    { senderEmail: ME, amount: 0.01, currency: 'USDC', status: 'SUCCESS', timestamp: new Date('2026-12-06T05:00:00Z') },
  ], ME, NOW);
  assert.match(spendingReply(one), /0\.01 USDC across 1 completed outgoing payment in December 2026/);

  const many = summarizeSpending([
    { senderEmail: ME, amount: 1, currency: 'USDC', status: 'SUCCESS', timestamp: new Date('2026-12-02T05:00:00Z') },
    { senderEmail: ME, amount: 1, currency: 'USDC', status: 'SUCCESS', timestamp: new Date('2026-12-03T05:00:00Z') },
  ], ME, NOW);
  assert.match(spendingReply(many), /2\.00 USDC across 2 completed outgoing payments/);
});

test('UTC boundaries exclude future rows, invalid dates, and other months', () => {
  const row = { senderEmail: ME, amount: 1, currency: 'USDC', status: 'SUCCESS' };
  const s = summarizeSpending([
    { ...row, timestamp: '2026-12-01T00:00:00Z' },
    { ...row, timestamp: NOW },
    { ...row, timestamp: '2026-12-06T12:00:01Z' },
    { ...row, timestamp: '2027-01-01T00:00:00Z' },
    { ...row, timestamp: 'invalid' },
  ], ME, NOW);
  assert.equal(s.count, 2);
  assert.equal(s.totals.USDC, '2.000000');
});

test('filters unsupported/missing currencies, pending rows, non-positive and non-finite amounts', () => {
  const row = { senderEmail: ME, amount: 1, currency: 'USDC', status: 'SUCCESS', timestamp: NOW };
  const excluded = [
    { currency: 'BTC' }, { currency: null }, { status: 'PENDING' },
    { amount: 0 }, { amount: -1 }, { amount: Infinity }, { amount: null },
    { senderEmail: null },
  ];
  assert.equal(summarizeSpending(excluded.map((r) => ({ ...row, ...r })), ME, NOW).count, 0);
});

test('case-insensitive ownership and micro-unit precision remain visible', () => {
  const wallet = `0x${'aB'.repeat(20)}`;
  const s = summarizeSpending([
    { senderEmail: wallet.toLowerCase(), amount: '0.000001', currency: 'usdc', status: 'settled', timestamp: NOW },
    { senderEmail: wallet.toUpperCase(), amount: '0.000002', currency: 'USDC', status: 'EXECUTED', timestamp: NOW },
  ], wallet, NOW);
  assert.equal(s.totals.USDC, '0.000003');
  assert.match(spendingReply(s), /0\.000003 USDC/);
  assert.match(spendingReply(s), /completed recorded outgoing payments, including wallet funding/);
  assert.match(spendingReply(s), /Swaps and gas fees are not included/);
});

test('unsafe finite payment amounts fail closed rather than overflowing the total', () => {
  const row = { senderEmail: ME, amount: 1e308, currency: 'USDC', status: 'SUCCESS', timestamp: NOW };
  assert.throws(() => summarizeSpending([row], ME, NOW), /No complete spending total/);
});

test('large accumulated totals and repeated micro-units retain exact decimal formatting', () => {
  const row = { senderEmail: ME, currency: 'USDC', status: 'SUCCESS', timestamp: NOW };
  const s = summarizeSpending([
    ...Array.from({ length: 10 }, () => ({ ...row, amount: 1e9 })),
    ...Array.from({ length: 990 }, () => ({ ...row, amount: '0.000001' })),
  ], ME, NOW);
  assert.equal(s.totals.USDC, '10000000000.000990');
  assert.match(spendingReply(s), /10,000,000,000\.00099 USDC/);
  assert.doesNotMatch(spendingReply(s), /Infinity|NaN/);
});

test('large recorded decimal strings never pass through floating-point rounding', () => {
  const row = { senderEmail: ME, currency: 'USDC', status: 'SUCCESS', timestamp: NOW };
  const s = summarizeSpending([
    { ...row, amount: '9007199254.740991' },
    { ...row, amount: '0.000001' },
  ], ME, NOW);
  assert.equal(s.totals.USDC, '9007199254.740992');
});

test('sub-micro-unit amounts fail closed rather than rounding to a different amount', () => {
  const row = { senderEmail: ME, amount: '0.0000001', currency: 'USDC', status: 'SUCCESS', timestamp: NOW };
  assert.throws(() => summarizeSpending([row], ME, NOW), /No complete spending total/);
});

// Execute the real handler with inert injected dependencies. Never import
// Prisma, dotenv, wallet libraries, or a real transport in this offline suite.
const routeSource = readFileSync(new URL('../src/app/api/consumer/assistant/route.ts', import.meta.url), 'utf8');
const routeCompiled = ts.transpileModule(
  routeSource.replace(/^import .*;\r?\n/gm, '').replace(/export /g, '') + '\nreturn { POST };',
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;

function handler({ wallet = ME, rows = [] } = {}) {
  const queries = [];
  const unexpected = () => { throw new Error('Unexpected fund-moving dependency'); };
  const deps = {
    NextResponse: { json: (body, init) => ({ ...body, httpStatus: init?.status ?? 200 }) },
    checkRateLimit: async () => ({ allowed: true }),
    resolveConsumerSession: async () => wallet,
    CONSUMER_PIN_HEADER: 'x-consumer-pin',
    requireConsumerStepUp: unexpected,
    prisma: { paymentLog: { findMany: async (query) => { queries.push(query); return rows; } } },
    internalUrl: unexpected,
    filterRowsForNetwork: (records, network) => {
      assert.equal(network, 'mainnet');
      return records.filter((r) => !String(r.chain).toLowerCase().includes('testnet'));
    },
    getArcNetworkName: () => 'mainnet',
    summarizeSpending, spendingReply, SPENDING_ROW_LIMIT,
    process: { env: { GROQ_API_KEY: 'offline-placeholder' } },
    fetch: async (url) => {
      assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions');
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ action: 'spending', reply: 'DO NOT USE THIS INVENTED TOTAL: 999 USDC' }) } }] }) };
    },
  };
  return { ...new Function(...Object.keys(deps), routeCompiled)(...Object.values(deps)), queries };
}

test('handler uses authenticated ownership, bounded dates/network, and never the model total', async () => {
  const row = { senderEmail: ME, amount: 0.01, currency: 'USDC', status: 'SUCCESS', timestamp: new Date(), chain: 'Arc v1.0' };
  const h = handler({ rows: [row, { ...row, senderEmail: OTHER, amount: 99 }, { ...row, chain: 'Arc Testnet v1.0', amount: 88 }] });
  const result = await h.POST({ json: async () => ({ message: 'How much did I spend this month?', walletAddress: OTHER }) });
  assert.equal(result.success, true);
  assert.equal(result.action, null);
  assert.match(result.reply, /0\.01 USDC across 1 completed outgoing payment/);
  assert.doesNotMatch(result.reply, /999|99\.00|88\.00|\[amount\]/);
  const q = h.queries[0];
  assert.deepEqual(q.where.senderEmail, { equals: ME, mode: 'insensitive' });
  assert.ok(q.where.timestamp.gte instanceof Date);
  assert.ok(q.where.timestamp.lte instanceof Date);
  assert.equal(q.where.timestamp.gte.getUTCDate(), 1);
  assert.equal(q.take, SPENDING_ROW_LIMIT + 1);
  assert.deepEqual(Object.keys(q.select).sort(), ['amount', 'chain', 'currency', 'senderEmail', 'status', 'timestamp']);
});

test('unauthenticated caller cannot query payment history', async () => {
  const h = handler({ wallet: null });
  const result = await h.POST({ json: async () => ({ message: 'spending' }) });
  assert.equal(result.httpStatus, 401);
  assert.equal(h.queries.length, 0);
});

test('history cap fails closed instead of presenting a truncated total', async () => {
  const h = handler({ rows: Array.from({ length: SPENDING_ROW_LIMIT + 1 }, () => ({})) });
  const result = await h.POST({ json: async () => ({ message: 'spending' }) });
  assert.equal(result.httpStatus, 422);
  assert.equal(result.success, false);
  assert.equal(result.action, null);
  assert.match(result.error, /No complete spending total/);
  assert.equal(result.reply, undefined);
});
