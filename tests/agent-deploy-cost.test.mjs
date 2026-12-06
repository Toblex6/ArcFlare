import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import { loadTypescript } from './fixtures/load-typescript.mjs';

const { prepareAgentDeployment, registrationCost, feeEstimateOf } = loadTypescript('src/lib/agents/deployCost.ts', { 'node:crypto': crypto });
const NOW = Date.now();
const fee = (networkFee = '0.01') => ({ medium: { networkFee, maxFee: '10' }, callGasLimit: '100000', verificationGasLimit: '200000', preVerificationGas: '50000' });
function setup() {
  let row, estimate = fee(), loseWalletResponse = false, loseRegisterResponse = false, failSave = false;
  const counts = { sets: 0, wallets: 0, registrations: 0, estimates: 0 };
  const requests = [], provider = new Map();
  const copy = (v) => v === undefined ? undefined : structuredClone(v);
  const matches = (where) => row && Object.entries(where).every(([k, v]) => k === 'deployment' ? JSON.stringify(row[k]) === JSON.stringify(v.equals) : row[k] === v);
  const store = {
    findFirst: async ({ where }) => matches(where) ? copy(row) : null,
    create: async ({ data }) => { if (row) throw Object.assign(new Error('duplicate'), { code: 'P2002' }); row = { ...copy(data), createdAt: new Date(NOW) }; return copy(row); },
    update: async ({ data }) => { if (failSave) { failSave = false; throw new Error('synthetic persistence failure'); } Object.assign(row, copy(data)); return copy(row); },
    updateMany: async ({ where, data }) => { if (!matches(where)) return { count: 0 }; Object.assign(row, copy(data)); return { count: 1 }; },
  };
  const once = (args, type, data) => {
    requests.push({ type, args: copy(args) });
    if (!provider.has(args.idempotencyKey)) { counts[type]++; provider.set(args.idempotencyKey, data); }
    return { data: copy(provider.get(args.idempotencyKey)) };
  };
  const circle = {
    createWalletSet: async (args) => once(args, 'sets', { walletSet: { id: 'set-1' } }),
    createWallets: async (args) => { const result = once(args, 'wallets', { wallets: [{ id: 'wallet-1', address: '0xowner' }, { id: 'wallet-2', address: '0xvalidator' }] }); if (loseWalletResponse) { loseWalletResponse = false; throw new Error('lost wallet response'); } return result; },
    // Real SDK shape: TrimDataResponse<EstimateTransactionFee> => response.data is the fee data.
    estimateContractExecutionFee: async (args) => { counts.estimates++; requests.push({ type: 'estimate', args: copy(args) }); return { data: copy(estimate) }; },
    createContractExecutionTransaction: async (args) => { const result = once(args, 'registrations', { id: 'tx-1' }); if (loseRegisterResponse) { loseRegisterResponse = false; throw new Error('lost register response'); } return result; },
  };
  const args = { store, circle, merchantId: 'merchant-a', key: 'stable-reference', now: NOW,
    input: { agentName: 'Test agent', metadataUri: 'ipfs://test' }, network: { identityRegistryAddress: 'mainnet-registry', circleBlockchain: 'ARC' } };
  return { store, circle, counts, requests, run: (extra = {}) => prepareAgentDeployment({ ...args, ...extra }), row: () => copy(row),
    setFee: (v) => { estimate = v; }, loseWallet: () => { loseWalletResponse = true; }, loseRegister: () => { loseRegisterResponse = true; }, failSave: () => { failSave = true; } };
}
const confirmation = (result) => ({ confirmed: true, quoteId: result.quote.quoteId });

test('reads fee data from the real SDK response and tolerated legacy wrappers', () => {
  const data = fee();
  assert.equal(feeEstimateOf({ data }), data);
  assert.equal(feeEstimateOf({ data: { feeEstimate: data } }), data);
  assert.equal(feeEstimateOf({ data: { data } }), data);
  assert.equal(feeEstimateOf(undefined), undefined);
});

test('provisions first, estimates exact wallet-specific mainnet register call, no spend before confirmation', async () => {
  const s = setup(); const result = await s.run();
  assert.equal(result.needsConfirmation, true); assert.equal(result.quote.estimatedCostUSDC, '0.012500');
  assert.equal(result.quote.capUSDC, '0.100000'); assert.equal(s.counts.registrations, 0);
  assert.deepEqual(s.requests.map(r => r.type), ['sets', 'wallets', 'estimate']);
  assert.deepEqual(s.requests[2].args, { source: { walletId: 'wallet-1' }, contractAddress: 'mainnet-registry', abiFunctionSignature: 'register(string)', abiParameters: ['ipfs://test'] });
});
test('over cap and exactly at cap never submit registration', async () => {
  for (const value of ['0.09', '0.08']) {
    const s = setup(); s.setFee(fee(value)); const result = await s.run();
    assert.equal(result.quote.underCap, false);
    await assert.rejects(s.run({ confirmation: confirmation(result) }), /cap/);
    assert.equal(s.counts.registrations, 0);
  }
});
test('confirmed deployment submits once, freezes payload, repeats never create wallets or a second registration', async () => {
  const s = setup(); const result = await s.run(); const confirm = confirmation(result);
  const first = await s.run({ confirmation: confirm, input: { agentName: 'changed', metadataUri: 'changed' } });
  const second = await s.run({ confirmation: confirm });
  assert.equal(first.txId, second.txId); assert.equal(s.counts.wallets, 1); assert.equal(s.counts.sets, 1); assert.equal(s.counts.registrations, 1);
  const sent = s.requests.find(r => r.type === 'registrations').args;
  assert.equal(sent.walletId, 'wallet-1'); assert.equal(sent.contractAddress, 'mainnet-registry'); assert.deepEqual(sent.abiParameters, ['ipfs://test']);
});
test('no confirmation, stale quote, foreign quote, expired quote and fee increase submit nothing', async () => {
  for (const kind of ['unchecked', 'foreign', 'expired', 'increase', 'lower-cap']) {
    const s = setup(); const result = await s.run(); const confirm = confirmation(result);
    const extra = { confirmation: confirm };
    if (kind === 'unchecked') confirm.confirmed = false;
    if (kind === 'foreign') confirm.quoteId = 'different';
    if (kind === 'expired') extra.now = NOW + 120001;
    if (kind === 'increase') s.setFee(fee('0.02'));
    if (kind === 'lower-cap') extra.cap = '0.01';
    await assert.rejects(s.run(extra)); assert.equal(s.counts.registrations, 0);
  }
  const s = setup(); await assert.rejects(s.run({ confirmation: { confirmed: true } }), /Estimate/); assert.equal(s.counts.wallets, 0);
});
test('bounded gas-price increase under the cap still submits once after confirmation', async () => {
  const s = setup(); const result = await s.run(); const confirm = confirmation(result);
  s.setFee(fee('0.0125')); // +25% buffered estimate, still under cap
  const first = await s.run({ confirmation: confirm });
  assert.ok(first.txId); assert.equal(s.counts.registrations, 1);
});

test('malformed fee or explicitly invalid SCA overhead fails closed', async () => {
  for (const value of [{ medium: { networkFee: '0.01' } }, fee('-1'), fee('NaN'), fee('0'), { ...fee(), verificationGasLimit: '0' }]) {
    const s = setup(); s.setFee(value); await assert.rejects(s.run()); assert.equal(s.counts.registrations, 0);
  }
});
test('ERC-4337 gas sum is included even if networkFee under-reports first transaction overhead', () => {
  assert.equal(registrationCost({ ...fee('0.000001'), medium: { networkFee: '0.000001', maxFee: '100' } }).estimatedCostUSDC, '0.043750');
});
test('missing SCA overhead uses one million register gas at maxFee with a 2x buffer', () => {
  const quote = registrationCost({ medium: { maxFee: '10' } });
  assert.equal(quote.estimatedCostUSDC, '0.020000');
  assert.equal(quote.capUSDC, '0.100000');
  assert.equal(quote.underCap, true);
  assert.equal(quote.assumedGasLimit, '1000000');
  assert.equal(quote.bufferPercent, 100);
  assert.equal(quote.includesFirstTransactionOverhead, false);
  assert.equal(quote.estimationMethod, 'conservative-register-gas');
});
test('fallback retains larger network fee or partial SCA gas budgets rather than underestimating', () => {
  assert.equal(registrationCost({ medium: { networkFee: '0.03', maxFee: '10' } }).estimatedCostUSDC, '0.060000');
  const quote = registrationCost({ medium: { maxFee: '10' }, callGasLimit: '2000000' });
  assert.equal(quote.assumedGasLimit, '2000000');
  assert.equal(quote.estimatedCostUSDC, '0.040000');
  assert.equal(registrationCost({ medium: { maxFee: '10' }, callGasLimit: '100000' }).estimatedCostUSDC, '0.020000');
});
test('fallback rounds fractional micro-USDC upward and blocks at the default cap', () => {
  assert.equal(registrationCost({ medium: { maxFee: '0.000000001' } }).estimatedCostUSDC, '0.000001');
  for (const maxFee of ['50', '51']) {
    assert.equal(registrationCost({ medium: { maxFee } }).underCap, false);
  }
});
test('fallback rejects malformed gas prices, explicit bad gas fields, fees and caps', () => {
  for (const maxFee of [undefined, '', 'NaN', '-1', '0', 10, '1e2']) {
    assert.throws(() => registrationCost({ medium: { maxFee } }));
  }
  for (const field of ['callGasLimit', 'verificationGasLimit', 'preVerificationGas']) {
    for (const value of ['0', '-1', '1.5', 'NaN', 100]) {
      assert.throws(() => registrationCost({ medium: { maxFee: '10' }, [field]: value }));
    }
  }
  for (const networkFee of ['0', '-1', 'NaN', {}]) {
    assert.throws(() => registrationCost({ medium: { maxFee: '10', networkFee } }));
  }
  for (const cap of ['', '0', '-1', 'NaN', null]) {
    assert.throws(() => registrationCost({ medium: { maxFee: '10' } }, cap));
  }
  assert.throws(() => registrationCost(undefined));
});
test('complete SCA estimates retain the existing overhead-aware 25 percent path', () => {
  const quote = registrationCost(fee());
  assert.equal(quote.estimatedCostUSDC, '0.012500');
  assert.equal(quote.includesFirstTransactionOverhead, true);
  assert.equal(quote.estimationMethod, 'smart-wallet-gas');
  assert.equal(quote.bufferPercent, 25);
  assert.equal(quote.assumedGasLimit, undefined);
});
test('neither estimate type nor sponsorship flags establish the payment source', () => {
  for (const estimate of [fee(), { medium: { maxFee: '10' } }]) {
    for (const sponsored of [true, false]) {
      const quote = registrationCost({ ...estimate, sponsored, gasStationEnabled: sponsored });
      assert.equal(quote.paymentSource, 'unverified');
      assert.match(quote.paymentSourceEvidence, /does not establish wallet-paid fees or Gas Station sponsorship/);
    }
  }
});
test('fallback quote requires explicit owner confirmation before one mocked submission', async () => {
  const s = setup(); s.setFee({ medium: { maxFee: '10' } });
  const result = await s.run();
  assert.equal(result.quote.estimatedCostUSDC, '0.020000');
  assert.equal(s.counts.registrations, 0);
  await assert.rejects(s.run({ confirmation: { quoteId: result.quote.quoteId, confirmed: false } }));
  const confirmed = await s.run({ confirmation: confirmation(result) });
  assert.equal(confirmed.txId, 'tx-1');
  assert.equal(s.counts.estimates, 2);
  assert.equal(s.counts.registrations, 1);
});
test('fallback cap, expiry, stale consent and refreshed price failures submit nothing', async () => {
  for (const kind of ['at-cap', 'above-cap', 'increase', 'malformed-refresh', 'expired', 'foreign', 'lower-cap', 'invalid-cap']) {
    const s = setup(); s.setFee({ medium: { maxFee: kind === 'at-cap' ? '50' : kind === 'above-cap' ? '51' : '10' } });
    const result = await s.run();
    const extra = { confirmation: confirmation(result) };
    if (kind === 'increase') s.setFee({ medium: { maxFee: '20' } });
    if (kind === 'malformed-refresh') s.setFee({ medium: { maxFee: 'NaN' } });
    if (kind === 'expired') extra.now = NOW + 120001;
    if (kind === 'foreign') extra.confirmation.quoteId = 'foreign';
    if (kind === 'lower-cap') extra.cap = '0.02';
    if (kind === 'invalid-cap') extra.cap = 'NaN';
    await assert.rejects(s.run(extra));
    assert.equal(s.counts.registrations, 0, kind);
    assert.equal(s.counts.wallets, 1, kind);
  }
});
test('lost provisioning response retries same provider request and preserves one wallet set', async () => {
  const s = setup(); s.loseWallet(); await assert.rejects(s.run(), /lost wallet/); await s.run();
  assert.equal(s.counts.wallets, 1); assert.equal(s.counts.sets, 1);
});
test('lost registration response and persistence failure retry same provider idempotency key', async () => {
  for (const fail of ['loseRegister', 'failSave']) {
    const s = setup(); const result = await s.run(); s[fail]();
    await assert.rejects(s.run({ confirmation: confirmation(result) }));
    const retried = await s.run({ confirmation: confirmation(result) });
    assert.equal(retried.txId, 'tx-1'); assert.equal(s.counts.registrations, 1); assert.equal(s.counts.wallets, 1);
  }
});
test('concurrent confirmations and provisioning retries stay provider-idempotent', async () => {
  const s = setup(); const results = await Promise.allSettled([s.run(), s.run()]);
  const quote = s.row().deployment.quote;
  assert.ok(results.some(r => r.status === 'fulfilled'));
  await Promise.allSettled([s.run({ confirmation: { confirmed: true, quoteId: quote.quoteId } }), s.run({ confirmation: { confirmed: true, quoteId: quote.quoteId } })]);
  assert.equal(s.counts.registrations, 1); assert.equal(s.counts.wallets, 1); assert.equal(s.counts.sets, 1);
});
test('another merchant cannot confirm the existing deployment reference', async () => {
  const s = setup(); const result = await s.run();
  await assert.rejects(s.run({ merchantId: 'merchant-b', confirmation: confirmation(result) }), /Estimate/);
  assert.equal(s.counts.registrations, 0);
});
test('reload resumes a known provider transaction without new confirmation or submission', async () => {
  const s = setup(); const estimate = await s.run();
  await s.run({ confirmation: confirmation(estimate) });
  const resumed = await s.run({ now: NOW + 24 * 60 * 60 * 1000 });
  assert.equal(resumed.txId, 'tx-1'); assert.equal(s.counts.registrations, 1);
});
test('expired ambiguous submissions and aged provisioning fail closed without a second provider request', async () => {
  const provision = setup(); provision.loseWallet(); await assert.rejects(provision.run());
  await assert.rejects(provision.run({ now: NOW + 24 * 60 * 60 * 1000 }), /retry window elapsed/);
  assert.equal(provision.counts.wallets, 1); assert.equal(provision.counts.sets, 1);
  const submitted = setup(); const estimate = await submitted.run(); submitted.loseRegister();
  await assert.rejects(submitted.run({ confirmation: confirmation(estimate) }));
  await assert.rejects(submitted.run({ now: NOW + 120001, confirmation: confirmation(estimate) }), /pending recovery/);
  assert.equal(submitted.counts.registrations, 1);
});

function routeFixture(s, controlled = true) {
  const db = { agentDeployIntent: s.store, merchant: { findUnique: async () => ({ walletAddress: '0xmerchant' }) } };
  const dependencies = {
    'next/server': { NextResponse: Response }, '@prisma/client': { PrismaClient: class { constructor() { return db; } } },
    '@/lib/circle/client': { createCircleClient: () => s.circle },
    viem: { createPublicClient: () => ({}), http: () => ({}), parseAbiItem: () => ({}), decodeEventLog: () => ({}) },
    '@/lib/config/network': { getArcChain: () => ({}), getNetworkConfig: () => ({ identityRegistryAddress: 'mainnet-registry', circleBlockchain: 'ARC' }), explorerTxUrl: () => '' },
    '@/src/lib/middleware/withMerchantAuth': { withMerchantAuth: handler => request => handler(request, { id: 'merchant-a' }) },
    '@/src/lib/agent-deploy-guard': { checkAgentDeployAllowed: () => ({ allowed: true }), releaseAgentDeployClaim() {}, normalizeAgentDeployIdempotencyKey: key => key.trim().slice(0, 120) },
    '@/lib/agents/deployCost': loadTypescript('src/lib/agents/deployCost.ts', { 'node:crypto': crypto }),
    '@/lib/wallet/verifyCallerControlsAddress': { verifyCallerControlsAddress: async () => controlled ? { type: 'merchant', id: 'merchant-a' } : null },
  };
  const { POST } = loadTypescript('src/app/api/agent/deploy/route.ts', dependencies, {
    process: { env: { CIRCLE_API_KEY: 'synthetic', CIRCLE_ENTITY_SECRET: 'synthetic' } }, console: { error() {}, warn() {} },
  });
  return body => POST(new Request('https://example.test/api/agent/deploy', { method: 'POST', body: JSON.stringify(body) }));
}
test('production route enforces owner control before provisioning', async () => {
  const s = setup(); const post = routeFixture(s, false);
  assert.equal((await post({ idempotencyKey: 'stable-reference' })).status, 403);
  assert.equal(s.counts.wallets, 0); assert.equal(s.counts.registrations, 0);
});
test('production route ignores a client-supplied cap and cannot submit an over-cap estimate', async () => {
  const s = setup(); s.setFee(fee('0.09')); const post = routeFixture(s);
  const result = await (await post({ idempotencyKey: 'stable-reference', cap: '999', confirmed: true })).json();
  assert.equal(result.needsConfirmation, true); assert.equal(result.quote.capUSDC, '0.100000');
  const response = await post({ idempotencyKey: 'stable-reference', action: 'register', quoteId: result.quote.quoteId, confirmed: true, cap: '999' });
  assert.equal(response.status, 400); assert.match((await response.json()).error, /cap/);
  assert.equal(s.counts.registrations, 0);
});
test('production route never returns provider exception details', async () => {
  const s = setup(); const sentinel = crypto.randomBytes(32).toString('hex');
  s.circle.createWalletSet = async () => { throw new Error(sentinel); };
  const response = await routeFixture(s)({ idempotencyKey: 'stable-reference' });
  assert.equal(response.status, 400); assert.equal((await response.text()).includes(sentinel), false);
});
