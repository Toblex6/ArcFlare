// tests/public-discovery-headers-legal.test.mjs
// Offline checks for Group 4: public discovery/procurement fixture filtering,
// private-field stripping, security headers, and .env.example mainnet pins.
// Run: npx tsx --test tests/public-discovery-headers-legal.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTestFixtureAgent } from '../src/lib/agents/publicAgentVisibility.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

test('isTestFixtureAgent identifies seeded test/E2E fixtures but keeps real agents', () => {
  assert.equal(isTestFixtureAgent({ ownerNode: 'test', name: 'ProviderB-highTrust-abc', circleWalletId: null, merchantId: null }), true);
  assert.equal(isTestFixtureAgent({ ownerNode: 'harness', name: 'tg-accept-listings-agent', circleWalletId: null }), true);
  assert.equal(isTestFixtureAgent({ ownerNode: '0xAgenticNodeOperatorDefaultAddress', name: 'ProviderC-lowTrust-1', circleWalletId: null }), true);
  assert.equal(isTestFixtureAgent({ ownerNode: '0xAgenticNodeOperatorDefaultAddress', name: 'ClientA-abc', circleWalletId: 'fake-wallet' }), true);
  assert.equal(isTestFixtureAgent({ ownerNode: '0xAgenticNodeOperatorDefaultAddress', name: 'unlabelled', circleWalletId: null }), true);
  assert.equal(isTestFixtureAgent({ ownerNode: '0x' + 'a'.repeat(40), name: 'Real Agent', circleWalletId: 'uuid-1' }), false);
  // Legitimate deploys that use the placeholder ownerNode still carry a Circle wallet.
  assert.equal(isTestFixtureAgent({ ownerNode: '0xAgenticNodeOperatorDefaultAddress', name: 'Job14 Verifier Agent', circleWalletId: 'uuid-2', merchantId: 'm1' }), false);
});

test('discover and card endpoints hide fixture agents', () => {
  const discover = read('src/app/api/agents/discover/route.ts');
  assert.ok(discover.includes('isTestFixtureAgent'));
  assert.ok(discover.includes('agents.filter((a: any) => !isTestFixtureAgent(a))'));
  const card = read('src/app/api/agents/[id]/card/route.ts');
  assert.ok(card.includes('isTestFixtureAgent(agent)'));
  assert.ok(card.includes('Agent not available for discovery'));
  assert.ok(!card.includes('merchantId: agent.merchantId'), 'card must not expose merchantId');
});

test('public procurement listing filters fixtures and strips private fields; mine=1 is session scoped', () => {
  const s = read('src/app/api/procurement/route.ts');
  assert.ok(s.includes('isTestFixtureAgent(p.clientAgent)'));
  assert.ok(s.includes('merchantId: _merchantId'));
  assert.ok(s.includes('clientSCA: _clientSCA'));
  assert.ok(s.includes('clientAgentId: _clientAgentId'));
  assert.ok(s.includes('resolveMerchant(req)'));
  assert.ok(s.includes('authentication required for mine=1'));
  assert.ok(s.includes('where.merchantId = merchant.id'));
  assert.ok(s.includes('clientAgent: { select: { ownerNode: true, name: true, circleWalletId: true, merchantId: true } }'));
  const jobs = read('src/app/jobs/page.tsx');
  assert.ok(jobs.includes('&mine=1'), 'jobs page requests owner-scoped postings');
  assert.ok(!jobs.includes('p.merchantId'), 'jobs page must not depend on public merchantId');
});

test('next.config disables poweredBy and sets baseline security headers', () => {
  const s = read('next.config.mjs');
  assert.ok(s.includes('poweredByHeader: false'));
  assert.ok(s.includes("key: 'X-Content-Type-Options', value: 'nosniff'"));
  assert.ok(s.includes("key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin'"));
  assert.ok(s.includes("key: 'Permissions-Policy'"));
  assert.ok(s.includes("key: 'Strict-Transport-Security'"));
  assert.ok(s.includes("frame-ancestors 'none'"), 'clickjacking protection retained');
});

test('.env.example mainnet contract examples point to current Safe-owned deployments', () => {
  const s = read('.env.example');
  assert.ok(s.includes('JOB_ESCROW_CONTRACT_ADDRESS=0x065D6F3aaD2D493FC6a8cB4aE8911bBccc707AD6'));
  assert.ok(s.includes('SPEND_LIMIT_CONTRACT_ADDRESS=0x22d53B06c58B0306EbAbf0E8c31Ddac889f2e989'));
  assert.ok(s.includes('PAYROLL_CONTRACT_ADDRESS=0x5a425dD4FEc5F70E78774534926533556DE49A15'));
  assert.ok(!s.includes('0x017F4616d2ed07E3Ed4A5d8B2355ab4A19f5fC65'));
  assert.ok(!s.includes('0xF9DA48a0165aA4D15F9db7431C1bA5E10513CEFE'));
  assert.ok(!s.includes('0x456E10375715A06509D86B9851F1e4Ef6F9F6B8B'));
});
