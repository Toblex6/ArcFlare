import test from 'node:test';
import assert from 'node:assert/strict';
import { isMainnet, isMainnetAccount } from '../src/lib/admin/networkFilter';

test('network evidence overrides the inclusive launch cutoff', () => {
  const old = { createdAt: '2026-09-28T23:59:59.999Z' };
  const launch = { createdAt: '2026-09-29T00:00:00Z' };
  assert.equal(isMainnet(old), false);
  assert.equal(isMainnet(launch), true);
  assert.ok(isMainnet({ ...old, chainId: 5042 }));
  assert.ok(isMainnet({ ...old, explorerUrl: 'https://explorer.arc.io/tx/abc' }));
  assert.ok(isMainnet({ ...old, contractAddress: '0xAB' }, new Map([['0xab', 'mainnet']])));
  assert.equal(isMainnet({ ...launch, chainId: '5042002' }), false);
  assert.equal(isMainnet({ ...launch, explorerUrl: 'https://testnet.arcscan.app/tx/abc' }), false);
  assert.equal(isMainnetAccount(old, false), false);
  assert.ok(isMainnetAccount(old, true));
  assert.ok(isMainnetAccount(launch, false));
});
