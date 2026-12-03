import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Interface, ZeroAddress } from 'ethers';
import { deploymentPlan } from '../scripts/deploy-mainnet-operations.mjs';
import { MAINNET_PRODUCTION_ROLES } from '../scripts/mainnet-roles.mjs';
import { assertMainnetOperationContract } from '../src/lib/wallet/mainnetOperationGuard.ts';
import { brainToolAvailable } from '../src/lib/agents/brainToolAvailability.ts';
import { isPathHidden } from '../src/lib/config/publicFeatures.ts';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

for (const kind of ['payroll', 'spend-limit']) {
  test(`${kind} defaults to no broadcast and pins Safe/operational roles`, () => {
    const plan = deploymentPlan([kind], {});
    assert.equal(plan.execute, false);
    assert.equal(plan.owner, MAINNET_PRODUCTION_ROLES.owner);
    assert.equal(plan.relayer, MAINNET_PRODUCTION_ROLES.relayer);
    assert.equal(plan.relayerMatches, null);
    assert.throws(() => deploymentPlan([kind, '--execute'], {}), /Confirm the production relayer/);
    assert.throws(() => deploymentPlan([kind], { RELAYER_PRIVATE_KEY: 'bad' }), /invalid/);
    assert.throws(() => deploymentPlan([kind], { RELAYER_PRIVATE_KEY: '0x' + '11'.repeat(32) }), /does not derive/);
  });
}
test('deployment parser refuses typos and unexpected flags', () => {
  for (const args of [[], ['streams'], ['payroll', '--yes'], ['payroll', '--execute', '--anything']]) {
    assert.throws(() => deploymentPlan(args, {}), /Usage/);
  }
});

const abi = new Interface(['function owner() view returns (address)', 'function pendingOwner() view returns (address)',
  'function relayer() view returns (address)', 'function recorder() view returns (address)']);
function signerFor(overrides = {}) {
  const state = { chain: 5042n, code: '0x1234', owner: MAINNET_PRODUCTION_ROLES.owner, pendingOwner: ZeroAddress,
    relayer: MAINNET_PRODUCTION_ROLES.relayer, recorder: MAINNET_PRODUCTION_ROLES.relayer, signer: MAINNET_PRODUCTION_ROLES.relayer, ...overrides };
  return {
    getAddress: async () => state.signer,
    provider: {
      getNetwork: async () => ({ chainId: state.chain }), getBlockNumber: async () => 100,
      getCode: async (_address, block) => { assert.equal(block, 100); return state.code; },
      call: async (request) => {
        assert.equal(request.blockTag, 100);
        const fn = abi.parseTransaction({ data: request.data }).name;
        return abi.encodeFunctionResult(fn, [state[fn]]);
      },
    },
  };
}
for (const role of ['relayer', 'recorder']) test(`live ${role} role check rejects lost owner, wrong signer/network/code and pending transfer`, async () => {
  const before = process.env.ARC_NETWORK;
  process.env.ARC_NETWORK = 'mainnet';
  try {
    const address = '0x' + '22'.repeat(20);
    await assertMainnetOperationContract(address, role, signerFor());
    for (const override of [{ owner: ZeroAddress }, { [role]: ZeroAddress }, { signer: ZeroAddress },
      { chain: 5042002n }, { code: '0x' }, { pendingOwner: MAINNET_PRODUCTION_ROLES.relayer }]) {
      await assert.rejects(assertMainnetOperationContract(address, role, signerFor(override)), /roles mismatch/);
    }
    await assert.rejects(assertMainnetOperationContract('', role, signerFor()), /not configured/);
  } finally { if (before === undefined) delete process.env.ARC_NETWORK; else process.env.ARC_NETWORK = before; }
});
test('mainnet brain exposes public discovery without platform-wallet spending authority', () => {
  const env = { ARC_NETWORK: 'mainnet', NEXT_PUBLIC_FLAREHQ_FEATURES: 'agents,procurement,payroll' };
  assert.equal(brainToolAvailable('discover_agents', env), true);
  assert.equal(brainToolAvailable('get_procurement_applicants', env), false);
  assert.equal(brainToolAvailable('agent_pay_agent', env), false);
  assert.equal(brainToolAvailable('agent_pay_agent', { ...env, AGENT_REGISTRY_ID: '9' }), false);
  for (const name of ['hire_from_procurement', 'create_agent_job', 'fund_job', 'provider_accept_job', 'run_agent_payroll', 'route_cross_chain',
    'record_agent_reputation', 'fetch_agent_data', 'check_treasury', 'create_procurement', 'setup_agent_subscription']) {
    assert.equal(brainToolAvailable(name, env), false, name);
  }
  assert.equal(brainToolAvailable('discover_agents', { ...env, NEXT_PUBLIC_FLAREHQ_FEATURES: '' }), false);
});
test('enabling agents and procurement never exposes ERC-8183 hire routes', () => {
  for (const path of ['/api/procurement/p1/hire', '/api/agents/9/hire', '/api/agents/9/treasury/hire']) {
    assert.equal(isPathHidden(path, 'agents,procurement'), true, path);
  }
  assert.equal(isPathHidden('/api/procurement/p1/applicants', 'agents,procurement'), false);
  assert.equal(isPathHidden('/api/agents/9/pay', 'agents'), false);
});
test('x402.ts bytes remain frozen and Escrow retains its plain subtitle and fee', () => {
  const frozen = readFileSync(new URL('../src/lib/x402.ts', import.meta.url));
  // Git applies checkout line-ending filters on Windows. Verify the baseline
  // blob and compare content without treating checkout CRLF as a source edit.
  const hash = execFileSync('git', ['rev-parse', 'HEAD:src/lib/x402.ts'], { encoding: 'utf8' }).trim();
  assert.equal(hash, '361eb4188a7fc8ce945ebfd2d1fcffb6bcc7e2f4');
  const baseline = execFileSync('git', ['cat-file', 'blob', 'HEAD:src/lib/x402.ts']);
  assert.equal(frozen.toString().replace(/\r\n/g, '\n'), baseline.toString().replace(/\r\n/g, '\n'));
  const page = readFileSync(new URL('../src/app/escrow/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /\+ Create Escrow/);
  assert.match(page, /USDC held on \{arcName\} until delivery is confirmed/);
  assert.doesNotMatch(page, /Payment Protection|Protect a payment/);
});
