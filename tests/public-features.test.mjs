// Public-feature allowlist and the proxy that enforces it. Pure: no DB, RPC,
// network or funds. Run: npx tsx --test tests/public-features.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import {
  FEATURES, PUBLIC_FEATURES_ENV, enabledFeatures, featureForPath, isFeatureEnabled,
  isHrefHidden, isPathHidden, parseEnabledOptional,
} from '../src/lib/config/publicFeatures.ts';
import { config, proxy } from '../src/proxy.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function withEnv(value, fn) {
  const prior = process.env[PUBLIC_FEATURES_ENV];
  if (value === undefined) delete process.env[PUBLIC_FEATURES_ENV];
  else process.env[PUBLIC_FEATURES_ENV] = value;
  try { return fn(); } finally {
    if (prior === undefined) delete process.env[PUBLIC_FEATURES_ENV];
    else process.env[PUBLIC_FEATURES_ENV] = prior;
  }
}

test('env var name is the documented one', () => {
  assert.equal(PUBLIC_FEATURES_ENV, 'NEXT_PUBLIC_FLAREHQ_FEATURES');
  assert.match(read('src/lib/config/publicFeatures.ts'), /process\.env\.NEXT_PUBLIC_FLAREHQ_FEATURES/);
});

test('default exposes exactly the core (mainnet-proven) features', () => {
  const ids = enabledFeatures('').map((f) => f.id);
  assert.deepEqual(ids, ['checkout', 'bridge', 'payment-protection', 'flarehq-jobs', 'wallets', 'dashboard', 'settings', 'account', 'legal']);
  for (const f of FEATURES) assert.equal(isFeatureEnabled(f.id, undefined), f.core, f.id);
});

test('override enables listed optional ids only; unknown and core ids are ignored', () => {
  assert.deepEqual([...parseEnabledOptional(' Swap, agents ,nope,checkout,')], ['swap', 'agents']);
  assert.equal(isFeatureEnabled('swap', 'swap'), true);
  assert.equal(isFeatureEnabled('x402', 'swap'), false);
  assert.equal(isFeatureEnabled('checkout', 'swap'), true);
});

test('longest prefix wins so core routes stay public inside hidden families', () => {
  assert.equal(featureForPath('/api/agent/status').feature.id, 'checkout');
  assert.equal(featureForPath('/api/agent/deploy').feature.id, 'agents');
  assert.equal(featureForPath('/api/agent/brain/run').feature.id, 'agent-brain');
  assert.equal(featureForPath('/consumer/assistant').feature.id, 'assistant');
  assert.equal(featureForPath('/consumer').feature.id, 'wallets');
  assert.equal(featureForPath('/jobs').feature.id, 'erc8183-jobs');
  assert.equal(featureForPath('/flarehq-jobs/abc').feature.id, 'flarehq-jobs');
  assert.equal(featureForPath('/jobsboard'), null);
  assert.equal(featureForPath('/api/telegram/webhook'), null);
});

test('hidden by default: every optional page and API; never core or unclaimed paths', () => {
  for (const path of ['/agents', '/docs/agents', '/agent-brain', '/marketplace', '/nano', '/payroll', '/payroll-chat', '/scheduled', '/streams', '/jobs', '/procurement', '/stats', '/merchant/assistant',
    '/api/agents/1/pay', '/api/x402/foo', '/api/payments/scheduled', '/api/payments/nano', '/api/jobs', '/api/swap/quote', '/api/consumer/assistant', '/api/test-payment']) {
    assert.equal(isPathHidden(path, ''), true, path);
  }
  for (const path of ['/', '/checkout/ref', '/escrow', '/escrow-pay/r', '/flarehq-jobs', '/consumer', '/merchant/dashboard', '/transactions', '/analytics', '/merchant/settings', '/terms', '/privacy', '/docs', '/docs/api', '/unavailable',
    '/api/agent/status', '/api/escrow/create', '/api/flarehq-jobs/x/apply', '/api/cctp/transfer', '/api/payments/initialize', '/api/payments/cctp-settle', '/api/consumer/me', '/api/merchant/me', '/api/telegram/webhook', '/api/webhooks/circle', '/api/health', '/api/network']) {
    assert.equal(isPathHidden(path, ''), false, path);
  }
  assert.equal(isHrefHidden('/marketplace?x=1', ''), true);
  assert.equal(isHrefHidden('https://docs.flarehq.xyz', ''), false);
  assert.equal(isPathHidden('/agents', 'agents'), false);
});

test('proxy: hidden API answers 404 JSON, hidden page rewrites to /unavailable, others pass', async () => {
  await withEnv(undefined, async () => {
    const api = proxy(new NextRequest('https://flarehq.xyz/api/agents/7/pay', { method: 'POST' }));
    assert.equal(api.status, 404);
    assert.deepEqual(await api.json(), { success: false, error: 'Not found' });

    const matcher = new RegExp(`^${config.matcher[0]}`);
    for (const path of ['/api/jobs/list.json', '/api/jobs/1.json', '/api/x402/marketplace/x.json', '/api/procurement/1.json']) {
      assert.equal(matcher.test(path), true, `${path} must match proxy before the hidden API returns its 404`);
      const response = proxy(new NextRequest(`https://flarehq.xyz${path}`));
      assert.equal(response.status, 404, path);
      assert.deepEqual(await response.json(), { success: false, error: 'Not found' });
    }

    const page = proxy(new NextRequest('https://flarehq.xyz/marketplace'));
    assert.equal(new URL(page.headers.get('x-middleware-rewrite')).pathname, '/unavailable');

    for (const path of ['/flarehq-jobs', '/api/agent/status', '/api/escrow/list']) {
      const res = proxy(new NextRequest(`https://flarehq.xyz${path}`));
      assert.equal(res.headers.get('x-middleware-next'), '1', path);
    }
    for (const path of ['/robots.txt', '/sitemap.xml', '/api/health', '/api/network']) {
      assert.equal(matcher.test(path), true, `${path} must reach its core route handler`);
      const res = proxy(new NextRequest(`https://flarehq.xyz${path}`));
      assert.equal(res.headers.get('x-middleware-next'), '1', path);
    }
    for (const path of ['/_next/static/chunks/app.js', '/_next/image?url=%2Fhero.png&w=640&q=75', '/favicon.ico', '/arcflare-logo.png', '/styles/site.css', '/fonts/inter.woff2']) {
      assert.equal(matcher.test(path), false, `${path} must stay outside proxy`);
    }
  });
  await withEnv('agents', async () => {
    const res = proxy(new NextRequest('https://flarehq.xyz/agents'));
    assert.equal(res.headers.get('x-middleware-next'), '1');
  });
});

test('unavailable page carries no network or protocol disclaimers', () => {
  const page = read('src/app/unavailable/page.tsx');
  assert.match(page, /Not available yet/);
  assert.match(page, /index: false/);
  assert.doesNotMatch(page, /testnet|ERC-8183|not verified|unverified/i);
});
