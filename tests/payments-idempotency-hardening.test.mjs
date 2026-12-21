// tests/payments-idempotency-hardening.test.mjs
// Static regression checks for the payments idempotency / SSRF / precision
// hardening (no network, no DB, no funds).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

test('payroll/run requires a merchant-scoped Idempotency-Key and rejects foreign replays', () => {
  const s = read('src/app/api/payroll/run/route.ts');
  assert.ok(s.includes("headers.get('idempotency-key')"), 'reads Idempotency-Key header');
  assert.ok(s.includes('Idempotency-Key header (1-120 chars) is required'), 'missing key rejected');
  assert.ok(s.includes(".update(`${merchant.id}:${rawIdemKey}`)"), 'idempotency ref binds merchant id');
  assert.ok(s.includes('existing.merchantId !== merchant.id'), 'foreign batch replay refused');
  assert.ok(s.includes("'Idempotency key already in use.'"), 'foreign replay responses are 409');
  assert.ok(s.includes('winner.merchantId !== merchant.id'), 'concurrent winner also tenant-checked');
  assert.ok(s.includes('winnerToken.address.toLowerCase() !== token.address.toLowerCase()'), 'concurrent replay checks token');
});

test('payroll/run validates webhook SSRF at creation and sends pinned HTTPS', () => {
  const s = read('src/app/api/payroll/run/route.ts');
  assert.ok(s.includes('assertSafeTargetUrl(normalizedWebhookUrl)'), 'validated before batch transfer');
  assert.ok(s.includes('Invalid webhookUrl:'), 'unsafe URL returns 400');
  assert.ok(s.includes('buildPinnedHttpsRequestOptions'), 'dispatch pins validated address');
  assert.ok(!s.includes('fetch(webhookUrl'), 'raw fetch(webhookUrl) removed');
  assert.ok(s.includes("void dispatchPayrollWebhook("), 'dispatch uses safe helper');
});

test('payroll/run uses exact parseUnits arithmetic (no float rounding to base units)', () => {
  const s = read('src/app/api/payroll/run/route.ts');
  assert.ok(s.includes('parseUnits(String(r.amount), token.decimals)'), 'recipient amounts parsed exactly');
  assert.ok(!s.includes('BigInt(Math.round(parseFloat'), 'float rounding removed');
  assert.ok(s.includes('amountMicros: totalMicros'), 'spend gate uses exact units');
});

test('cctp/transfer requires an Idempotency-Key scoped to the caller and dedupes bridges', () => {
  const s = read('src/app/api/cctp/transfer/route.ts');
  assert.ok(s.includes('Idempotency-Key header (1-120 chars) is required'), 'missing key rejected');
  assert.ok(s.includes('Idempotency-Key'), 'header contract present');
  assert.ok(s.includes('senderAddress.toLowerCase()}:${rawIdempotencyKey}'), 'key scoped by authenticated wallet');
  assert.ok(s.includes('prior.fingerprint !== requestFingerprint'), 'same key different payload refused');
  assert.ok(s.includes('IDEMPOTENCY_KEY_CONFLICT'), 'conflict code returned');
  assert.ok(s.includes('replayed: true'), 'replay returns original reference');
  const keyCheck = s.indexOf('Idempotency-Key header');
  const start = s.indexOf('startBridge({');
  assert.ok(keyCheck !== -1 && start !== -1 && keyCheck < start, 'key required before startBridge');
  assert.ok(s.includes('bridgeIdempotency.set(idempotencyScope'), 'reference cached after start');
});

test('treasury credit fails closed when the destBefore baseline read fails', () => {
  const s = read('src/app/api/agents/[id]/treasury/credit/route.ts');
  assert.ok(s.includes('let destBefore: bigint'), 'baseline cannot default to 0n');
  assert.ok(s.includes('could not read destination USDC balance'), 'RPC baseline failure returns 502');
  assert.ok(!s.includes('let destBefore = 0n'), 'silent 0n fallback removed');
  assert.ok(s.includes('parseUnits(amountStr, 6)'), 'amount parsed exactly');
});

test('payroll callers send fresh Idempotency-Key headers', () => {
  const page = read('src/app/payroll/page.tsx');
  assert.ok(page.includes("'Idempotency-Key'"), 'payroll page sends header');
  assert.ok(page.includes('idempotencyKeyRef'), 'payroll page reuses key across retry');
  const chat = read('src/lib/payrollChatRun.ts');
  assert.ok(chat.includes('"Idempotency-Key"'), 'payroll chat sends header');
  const brain = read('src/app/api/agent/brain/route.ts');
  assert.ok(brain.includes('"Idempotency-Key": randomUUID()'), 'brain payroll/bridge sends header');
  assert.ok(brain.includes('fromChain: input.sourceChain'), 'route_cross_chain sends fromChain');
  assert.ok(brain.includes('recipient: input.destinationAddress'), 'route_cross_chain sends recipient');
  assert.ok(!brain.includes('senderSCA: process.env.AGENT_OWNER_WALLET_ADDRESS'), 'legacy cross-chain field removed');
});
