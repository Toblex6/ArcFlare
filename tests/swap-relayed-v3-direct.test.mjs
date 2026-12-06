// Offline execution of the actual relay verifier with injected RPC/intent
// boundaries. No Prisma import, DB, environment mutation, HTTP, or signing.
// Run: npx tsx --test tests/swap-relayed-v3-direct.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as viem from 'viem';
import * as provider from '../src/lib/routing/providers/unitflowV3.ts';
import { getUnitFlowV3Deployment } from '../src/lib/config/unitflow.ts';

const source = readFileSync(new URL('../src/lib/swap/relayedVerify.ts', import.meta.url), 'utf8');
const serviceSource = readFileSync(new URL('../src/lib/swap/service.ts', import.meta.url), 'utf8');
const compile = (text) => ts.transpileModule(text, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const compiled = compile(source);
const routingError = (status, message) => Object.assign(new Error(message), { status });

// Use the service's actual decoder and canonical-unit conversion, not copies
// of their formulas, without loading the service's database imports.
const serviceAst = ts.createSourceFile('service.ts', serviceSource, ts.ScriptTarget.Latest, true);
const helperNames = ['decodeUnitFlowExecute', 'canonicalFromSwapUnits'];
const helperSource = serviceAst.statements.filter((node) =>
  ts.isFunctionDeclaration(node) && helperNames.includes(node.name?.text),
).map((node) => node.getText(serviceAst)).join('\n');
const helpers = {};
new Function('exports', ...Object.keys(viem), ...Object.keys(provider), 'routingError', compile(helperSource))(
  helpers, ...Object.values(viem), ...Object.values(provider), routingError,
);
assert.deepEqual(Object.keys(helpers).sort(), helperNames.sort());

const OWNER = '0x' + '1'.repeat(40);
const FOREIGN = '0x' + '9'.repeat(40);
const POOL = '0x' + '7'.repeat(40);
const OTHER_TOKEN = '0x' + '8'.repeat(40);
const EURC = '0x' + '3'.repeat(40);
const TX = '0x' + 'a'.repeat(64);
const WRAP_TX = '0x' + 'b'.repeat(64);
const OTHER_TX = '0x' + 'c'.repeat(64);
const DEADLINE = 2_000_000_000n;
const SCALE = provider.UNITFLOW_6_TO_18_SCALE;
const mainnet = getUnitFlowV3Deployment({ ARC_NETWORK: 'mainnet' });
const testnet = getUnitFlowV3Deployment({ ARC_NETWORK: 'testnet' });
const word = (address) => address.slice(2).toLowerCase().padStart(64, '0');
const topic = (sig) => viem.keccak256(viem.toHex(sig));

function accountCall(target, data, value = 0n) {
  return 'b61d27f6' + viem.encodeAbiParameters(
    [{ type: 'address' }, { type: 'uint256' }, { type: 'bytes' }], [target, value, data],
  ).slice(2);
}
function relay(data, target, owner = OWNER, value = 0n, extra = '') {
  // Same ABI-bounded relay fixture shape as consumer-swap-execute-tests.ts.
  const blob = `0x${word(owner)}${accountCall(target, data, value)}${extra}${'ab'.repeat(65)}`;
  return '0x765e827f' + viem.encodeAbiParameters([{ type: 'bytes' }], [blob]).slice(2);
}
function transfer(token, from, to, value) {
  return { address: token, topics: [topic('Transfer(address,address,uint256)'), `0x${word(from)}`, `0x${word(to)}`],
    data: viem.encodeAbiParameters([{ type: 'uint256' }], [value]) };
}
function swapLog(router, output, input, token0IsInput = true) {
  return { address: POOL,
    topics: [topic('Swap(address,address,int256,int256,uint160,uint128,int24)'), `0x${word(router)}`, `0x${word(OWNER)}`],
    data: viem.encodeAbiParameters(
      [{ type: 'int256' }, { type: 'int256' }, { type: 'uint160' }, { type: 'uint128' }, { type: 'int24' }],
      [token0IsInput ? input : -output, token0IsInput ? -output : input, 1n, 1n, 0],
    ) };
}

function fixture({ direct = true, reverse = false, token0IsInput = true } = {}) {
  const deployment = direct ? mainnet : testnet;
  const router = deployment.universalRouter;
  const inputSymbol = reverse ? 'EURC' : 'USDC';
  const outputSymbol = reverse ? 'USDC' : 'EURC';
  const input = !direct && !reverse ? 10_000n * SCALE : 10_000n;
  // Testnet output deliberately includes sub-micro WUSDC dust.
  const output = !direct && reverse ? 7_259n * SCALE + 123n : 7_259n;
  const minOut = !direct && reverse ? 6_000n * SCALE : 6_000n;
  const tokenIn = reverse ? EURC : deployment.wusdc;
  const tokenOut = reverse ? deployment.wusdc : EURC;
  const row = {
    id: 'offline-intent', status: 'QUOTED', ownerWallet: OWNER, recipient: OWNER, expectedPayer: OWNER,
    deploymentName: deployment.name, deploymentRouter: router, executionTxHash: TX,
    quoteExpiresAt: new Date(Number(DEADLINE) * 1000), feeTier: 100,
    inputSymbol, outputSymbol, inputAmount: '10000', inputAmountSwap: input.toString(),
    minOutputSwap: minOut.toString(), tokenInSwap: tokenIn, tokenOutSwap: tokenOut,
    poolAddress: POOL, wrapTxHash: !direct && !reverse ? WRAP_TX : null,
  };
  const params = { tokenIn, tokenOut, fee: 100, recipient: OWNER, deadline: DEADLINE,
    amountIn: input, amountOutMinimum: minOut };
  const state = {
    row, params, value: 0n, target: router, envelopeOwner: OWNER,
    status: 'success', timestamp: Number(DEADLINE) - 1,
    token0: token0IsInput ? tokenIn : tokenOut,
    inDelta: -input, outDelta: output, consumed: null, finalLive: null,
    logs: [swapLog(router, output, input, token0IsInput), transfer(tokenIn, OWNER, POOL, input),
      transfer(tokenOut, POOL, OWNER, output)],
    calls: [], claims: [], rechecks: [], updates: [], transactions: 0,
  };
  function setInner(patch = {}, rebind = false) {
    Object.assign(params, patch);
    let commands, v3input;
    if (direct) {
      commands = '0x';
      v3input = provider.encodeV3DirectExactInputSingle(params);
      if ('sqrtPriceLimitX96' in params) {
        v3input = viem.encodeFunctionData({ abi: provider.UNITFLOW_V3_DIRECT_ROUTER_ABI,
          functionName: 'exactInputSingle', args: [params] });
      }
      state.inner = v3input;
    } else {
      commands = '0x00';
      const path = viem.encodePacked(['address', 'uint24', 'address'], [tokenIn, 100, tokenOut]);
      v3input = viem.encodeAbiParameters(
        [{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes' }, { type: 'bool' }],
        [OWNER, input, minOut, path, true],
      );
      state.inner = viem.encodeFunctionData({ abi: provider.UNITFLOW_V3_ROUTER_ABI,
        functionName: 'execute', args: [commands, [v3input], DEADLINE] });
    }
    if (rebind || !row.executionIdentity) row.executionIdentity = provider.computeUnitFlowExecutionIdentity({
      router, commands, v3input, deadline: params.deadline,
    });
  }
  setInner();
  const client = {
    async getTransaction({ hash }) {
      state.calls.push(['tx', hash]);
      if (hash === WRAP_TX) return { to: FOREIGN, input: relay('0xd0e30db0', deployment.wusdc, OWNER, input) };
      assert.equal(hash, TX);
      return { to: FOREIGN, input: state.outer ?? relay(state.inner, state.target, state.envelopeOwner, state.value) };
    },
    async getTransactionReceipt({ hash }) {
      state.calls.push(['receipt', hash]);
      if (hash === WRAP_TX) return { status: 'success', blockNumber: 99n, blockHash: WRAP_TX,
        logs: [{ address: deployment.wusdc, topics: [topic('Deposit(address,uint256)'), `0x${word(OWNER)}`],
          data: viem.encodeAbiParameters([{ type: 'uint256' }], [input]) }] };
      assert.equal(hash, TX);
      return { status: state.status, blockNumber: 100n, blockHash: TX, logs: state.logs };
    },
    async getBlock({ blockHash }) {
      state.calls.push(['block', blockHash]);
      return { timestamp: BigInt(state.timestamp) };
    },
    async readContract(args) {
      state.calls.push(['read', args]);
      if (args.functionName === 'token0') {
        assert.equal(args.address, row.poolAddress); assert.equal(args.blockNumber, 100n); return state.token0;
      }
      assert.equal(args.functionName, 'balanceOf');
      assert.equal(args.args[0], OWNER);
      assert.ok(args.blockNumber === 99n || args.blockNumber === 100n, 'fixed balance block tags');
      const delta = args.address === tokenIn ? state.inDelta : state.outDelta;
      assert.ok(args.address === tokenIn || args.address === tokenOut);
      return 100n * input + (args.blockNumber === 100n ? delta : 0n);
    },
  };
  const db = { flowSwapIntent: {
    async findUnique() { return state.finalLive ?? state.row; },
    async update({ data }) {
      state.updates.push(data); Object.assign(state.row, data); return { ...state.row };
    },
  } };
  const imports = {
    viem,
    '@/src/lib/prisma': { prisma: { async $transaction(fn) { state.transactions++; return fn(db); } } },
    '@/src/lib/config/network': { getNetworkConfig() { throw new Error('No environment/network config permitted'); } },
    '@/src/lib/routing/canonical': {
      routingError, getRoutingPublicClient: () => client, readWithRetry: (_label, fn) => fn(),
    },
    '@/src/lib/config/unitflow': { getUnitFlowV3Deployment: () => deployment },
    '@/src/lib/routing/providers/unitflowV3': provider,
    './service': {
      ...helpers,
      loadFlowIntent: async (owner) => { assert.equal(owner, state.row.ownerWallet); return state.row; },
      assertIntentLive: async (live) => { assert.equal(live.status, 'QUOTED'); },
      assertIntentVerifiable: async (live, hash) => {
        assert.equal(live.status, 'QUOTED');
        assert.equal(String(hash).toLowerCase(), String(live.executionTxHash).toLowerCase());
      },
      findExecutionConsumer: async () => state.consumed,
      claimTxSlot: async (_db, hash) => { state.claims.push(hash); },
      recheckExecutionConsumerTx: async (_db, hash, consumer) => {
        state.rechecks.push(['execution', hash, consumer]);
        if (state.raceConflict) throw routingError(409, 'concurrent transaction consumption');
      },
      recheckWrapConsumerTx: async (_db, hash, consumer) => { state.rechecks.push(['wrap', hash, consumer]); },
      executionConflict: (error) => error,
    },
  };
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled)((name) => {
    assert.ok(Object.hasOwn(imports, name), `unmocked dependency: ${name}`); return imports[name];
  }, mod, mod.exports);
  const request = { ownerWallet: OWNER, intentId: row.id, rpcUrl: 'https://offline.invalid' };
  return { ...mod.exports, state, request, setInner, input, output, deployment };
}

for (const reverse of [false, true]) {
  for (const token0IsInput of [false, true]) {
    test(`V3 Circle relay ${reverse ? 'EURC->USDC' : 'USDC->EURC'}, token0IsInput=${token0IsInput}`, async () => {
      const h = fixture({ reverse, token0IsInput });
      const result = await h.verifyFlowSwapRelayed(h.request); // no rebuilt envelope: verify-only recovery
      assert.equal(result.actualInput, '10000'); assert.equal(result.actualOutput, '7259');
      assert.equal(result.payer, OWNER); assert.equal(result.alreadySettled, false);
      assert.equal(result.intent.status, 'EXECUTED'); assert.equal(result.intent.wrapTxHash, null);
      assert.deepEqual(h.state.claims, [TX]);
      assert.deepEqual(h.state.rechecks, [['execution', TX, { kind: 'flow', id: 'offline-intent' }]]);
      assert.equal(h.state.updates.length, 1);
      assert.equal(h.state.calls.filter(([kind]) => kind === 'tx').length, 1, 'no wrap collection');
      const reads = h.state.calls.filter(([kind, args]) => kind === 'read' && args.functionName === 'balanceOf');
      assert.equal(reads.length, 4);
      const callsBeforeResume = h.state.calls.length;
      const resumed = await h.verifyFlowSwapRelayed(h.request);
      assert.equal(resumed.alreadySettled, true); assert.equal(resumed.actualOutput, '7259');
      assert.equal(h.state.calls.length, callsBeforeResume); assert.equal(h.state.updates.length, 1);
      await assert.rejects(h.verifyFlowSwapRelayed({ ...h.request, executionTxHash: OTHER_TX }), /already consumed/);
    });
  }
}

test('byte-exact rebuilt execution binding is optional but enforced when supplied', async () => {
  const h = fixture();
  await assert.rejects(h.verifyFlowSwapRelayed({ ...h.request, expectedInnerData: '0xdeadbeef' }), /broadcast binding/);
  assert.equal(h.state.transactions, 0);
  const result = await h.verifyFlowSwapRelayed({ ...h.request, expectedInnerData: h.state.inner.toUpperCase() });
  assert.equal(result.actualOutput, '7259');
});

const directNegatives = [
  ['stored identity missing', (h) => { h.state.row.executionIdentity = null; }, /identity missing/],
  ['tampered calldata with original identity', (h) => h.setInner({ amountIn: 11_000n }), /identity mismatch/],
  ['identity rebound to foreign router', (h) => {
    h.state.row.executionIdentity = provider.computeUnitFlowExecutionIdentity({ router: FOREIGN,
      commands: '0x', v3input: h.state.inner, deadline: DEADLINE });
  }, /identity mismatch/],
  ['wrong recipient even with matching identity', (h) => h.setInner({ recipient: FOREIGN }, true), /recipient != owner/],
  ['wrong tokenIn even with matching identity', (h) => h.setInner({ tokenIn: OTHER_TOKEN }, true), /tokens != stored/],
  ['wrong tokenOut even with matching identity', (h) => h.setInner({ tokenOut: OTHER_TOKEN }, true), /tokens != stored/],
  ['wrong input even with matching identity', (h) => h.setInner({ amountIn: 11_000n }, true), /input != stored/],
  ['zero input even with matching identity', (h) => h.setInner({ amountIn: 0n }, true), /input != stored/],
  ['weaker minimum even with matching identity', (h) => h.setInner({ amountOutMinimum: 1n }, true), /minimum != stored/],
  ['zero minimum even with matching identity', (h) => h.setInner({ amountOutMinimum: 0n }, true), /minimum != stored/],
  ['wrong fee even with matching identity', (h) => h.setInner({ fee: 500 }, true), /fee\/price limit/],
  ['nonzero price limit even with matching identity', (h) => h.setInner({ sqrtPriceLimitX96: 1n }, true), /fee\/price limit/],
  ['wrong deadline even with matching identity', (h) => h.setInner({ deadline: DEADLINE + 1n }, true), /deadline != quoted/],
  ['foreign stored payer', (h) => { h.state.row.expectedPayer = FOREIGN; }, /stored payer\/recipient/],
  ['foreign stored recipient', (h) => { h.state.row.recipient = FOREIGN; }, /stored payer\/recipient/],
  ['router deployment drift', (h) => { h.state.row.deploymentRouter = FOREIGN; }, /deployment drift/],
  ['network deployment drift', (h) => { h.state.row.deploymentName = 'testnet'; }, /deployment drift/],
  ['malformed stored expiry', (h) => { h.state.row.quoteExpiresAt = 'invalid'; }, /expiry is malformed/],
  ['unrecognized relay marker', (h) => { h.state.outer = relay(h.state.inner, h.deployment.universalRouter).replace('765e827f', 'ffffffff'); }, /recognized relay envelope/],
  ['owner absent from relay', (h) => {
    h.setInner({ recipient: FOREIGN }, true); h.state.envelopeOwner = FOREIGN;
  }, /does not address the owner/],
  ['foreign account target', (h) => { h.state.target = FOREIGN; }, /exactly one inner call/],
  ['native account value', (h) => { h.state.value = 1n; }, /unexpected native value/],
  ['truncated direct calldata', (h) => { h.state.inner = h.state.inner.slice(0, -64); }, /malformed exactInputSingle/],
  ['universal-router calldata on direct deployment', (h) => {
    h.state.inner = viem.encodeFunctionData({ abi: provider.UNITFLOW_V3_ROUTER_ABI,
      functionName: 'execute', args: ['0x00', ['0x00'], DEADLINE] });
  }, /malformed exactInputSingle/],
  ['reverted receipt', (h) => { h.state.status = 'reverted'; }, /reverted on-chain/],
  ['late inclusion', (h) => { h.state.timestamp = Number(DEADLINE) + 1; }, /after the quote expired/],
  ['foreign pool ordering', (h) => { h.state.token0 = OTHER_TOKEN; }, /pool tokens/],
  ['foreign pool log', (h) => { h.state.logs[0].address = FOREIGN; }, /Swap proof failed/],
  ['foreign pool sender', (h) => { h.state.logs[0].topics[1] = `0x${word(FOREIGN)}`; }, /Swap sender/],
  ['foreign pool recipient', (h) => { h.state.logs[0].topics[2] = `0x${word(FOREIGN)}`; }, /Swap proof failed/],
  ['duplicate pool swap', (h) => { h.state.logs.push(h.state.logs[0]); }, /exactly one Swap/],
  ['wrong pool input', (h) => { h.state.logs[0] = swapLog(h.deployment.universalRouter, h.output, h.input - 1n); }, /swap input/],
  ['missing input transfer', (h) => { h.state.logs.splice(1, 1); }, /input-leg proof/],
  ['foreign input-transfer payer', (h) => { h.state.logs[1].topics[1] = `0x${word(FOREIGN)}`; }, /input-leg proof/],
  ['wrong input-transfer token', (h) => { h.state.logs[1].address = OTHER_TOKEN; }, /input-leg proof/],
  ['wrong input-transfer amount', (h) => { h.state.logs[1] = transfer(h.state.row.tokenInSwap, OWNER, POOL, h.input - 1n); }, /input-leg proof/],
  ['missing output transfer', (h) => { h.state.logs.pop(); }, /output-leg proof/],
  ['wrong output-transfer token', (h) => { h.state.logs[2].address = OTHER_TOKEN; }, /output-leg proof/],
  ['foreign output-transfer recipient', (h) => { h.state.logs[2].topics[2] = `0x${word(FOREIGN)}`; }, /output-leg proof/],
  ['output transfer and Swap mismatch', (h) => { h.state.logs[2] = transfer(h.state.row.tokenOutSwap, POOL, OWNER, h.output - 1n); }, /Transfer amount != Swap/],
  ['matching logs below minimum', (h) => {
    h.state.logs[0] = swapLog(h.deployment.universalRouter, 5_999n, h.input);
    h.state.logs[2] = transfer(h.state.row.tokenOutSwap, POOL, OWNER, 5_999n);
  }, /less than the quoted minimum/],
  ['input balance unchanged', (h) => { h.state.inDelta = 0n; }, /input settlement not proven/],
  ['input balance spent too much', (h) => { h.state.inDelta = -h.input - 1n; }, /input settlement not proven/],
  ['output balance unchanged', (h) => { h.state.outDelta = 0n; }, /output settlement not proven/],
  ['output balance and logs differ', (h) => { h.state.outDelta = h.output + 1n; }, /output settlement not proven/],
  ['transaction consumed elsewhere', (h) => { h.state.consumed = { kind: 'checkout', id: 'other' }; }, /already consumed by another/],
];
for (const [label, mutate, error] of directNegatives) {
  test(`V3 relay refuses ${label} without settlement writes`, async () => {
    const h = fixture(); mutate(h);
    await assert.rejects(h.verifyFlowSwapRelayed(h.request), error);
    assert.equal(h.state.transactions, 0); assert.deepEqual(h.state.updates, []);
  });
}

for (const input of ['request', 'stored', 'masked-stored', 'wrap-data']) {
  test(`mainnet refuses ${input} wrap binding before chain reads`, async () => {
    const h = fixture();
    if (input === 'request') h.request.wrapTxHash = WRAP_TX;
    if (input === 'stored' || input === 'masked-stored') h.state.row.wrapTxHash = WRAP_TX;
    if (input === 'masked-stored') h.request.wrapTxHash = '';
    if (input === 'wrap-data') h.request.expectedWrapData = '0xd0e30db0';
    await assert.rejects(h.verifyFlowSwapRelayed(h.request), /no wrap step/);
    assert.equal(h.state.calls.length, 0); assert.equal(h.state.transactions, 0);
  });
}

for (const reverse of [false, true]) {
  test(`universal-router ${reverse ? 'EURC->USDC dust flooring' : 'USDC->EURC wrap'} remains supported`, async () => {
    const h = fixture({ direct: false, reverse });
    const result = await h.verifyFlowSwapRelayed(h.request);
    assert.equal(result.actualInput, '10000'); assert.equal(result.actualOutput, '7259');
    assert.deepEqual(h.state.claims, reverse ? [TX] : [TX, WRAP_TX]);
    assert.equal(result.intent.wrapTxHash, reverse ? null : WRAP_TX);
  });
}

test('universal-router still requires USDC input wrap', async () => {
  const h = fixture({ direct: false }); h.state.row.wrapTxHash = null;
  await assert.rejects(h.verifyFlowSwapRelayed(h.request), /require the WUSDC.deposit/);
  assert.equal(h.state.transactions, 0);
});

test('inclusion at the exact bound deadline is valid', async () => {
  const h = fixture(); h.state.timestamp = Number(DEADLINE);
  assert.equal((await h.verifyFlowSwapRelayed(h.request)).actualOutput, '7259');
});

test('single-consumption recheck conflicts never update the intent', async () => {
  const h = fixture(); h.state.raceConflict = true;
  await assert.rejects(h.verifyFlowSwapRelayed(h.request), /concurrent transaction consumption/);
  assert.equal(h.state.transactions, 1); assert.deepEqual(h.state.claims, [TX]);
  assert.deepEqual(h.state.updates, []);
});

test('same-intent transaction consumer is allowed; in-transaction same-tx resume is idempotent', async () => {
  const h = fixture(); h.state.consumed = { kind: 'flow', id: h.state.row.id };
  h.state.finalLive = { ...h.state.row, status: 'EXECUTED' };
  assert.equal((await h.verifyFlowSwapRelayed(h.request)).alreadySettled, true);
  assert.deepEqual(h.state.updates, []);
});

test('in-transaction different-tx consumption refuses the update', async () => {
  const h = fixture(); h.state.finalLive = { ...h.state.row, status: 'EXECUTED', executionTxHash: OTHER_TX };
  await assert.rejects(h.verifyFlowSwapRelayed(h.request), /already consumed/);
  assert.deepEqual(h.state.updates, []);
});

test('relay parser rejects duplicate bound account calls', () => {
  const h = fixture();
  const outer = relay(h.state.inner, h.deployment.universalRouter, OWNER, 0n,
    accountCall(h.deployment.universalRouter, h.state.inner));
  assert.throws(() => h.extractRelayedInner(outer, h.deployment.universalRouter, OWNER), /found 2/);
});

for (const kind of ['odd-hex', 'unaligned-selector', 'noncanonical-offset', 'huge-offset', 'huge-length', 'address-padding', 'bytes-padding', 'truncated-padding']) {
  test(`relay parser refuses ${kind} candidate`, () => {
    const h = fixture();
    const target = h.deployment.universalRouter;
    let call = accountCall(target, h.state.inner);
    if (kind === 'noncanonical-offset') call = call.slice(0, 136) + '80'.padStart(64, '0') + call.slice(200);
    if (kind === 'huge-offset') call = call.slice(0, 136) + 'f'.repeat(64) + call.slice(200);
    if (kind === 'huge-length') call = call.slice(0, 200) + 'f'.repeat(64) + call.slice(264);
    if (kind === 'address-padding') call = call.slice(0, 8) + '1' + call.slice(9);
    // exactInputSingle's 260 bytes round up to 288 bytes in account bytes.
    if (kind === 'bytes-padding') call = call.slice(0, -1) + '1';
    let outer = `0x765e827f${word(OWNER)}${kind === 'unaligned-selector' ? '0' : ''}${call}`;
    if (kind === 'unaligned-selector') outer += '0';
    if (kind === 'odd-hex') outer += '0';
    if (kind === 'truncated-padding') outer = outer.slice(0, -2);
    assert.throws(() => h.extractRelayedInner(outer, target, OWNER), /not hex|exactly one inner call|bytes padding/);
  });
}

test('mainnet relayed unwrap remains forbidden (no wrapper exit)', async () => {
  const h = fixture(); h.state.row.tokenOutSwap = h.deployment.wusdc;
  await assert.rejects(h.verifyFlowUnwrapRelayed({ ...h.request, unwrapTxHash: OTHER_TX }), /unwrap is not supported/);
  assert.equal(h.state.calls.length, 0);
});

// Exercise the actual server recovery dispatch as well as the relay verifier.
// Extract only those functions to keep Circle/Prisma/route modules unloaded.
const serverSource = readFileSync(new URL('../src/lib/swap/serverExecute.ts', import.meta.url), 'utf8');
const serverAst = ts.createSourceFile('serverExecute.ts', serverSource, ts.ScriptTarget.Latest, true);
const recoveryFunctions = ['executeFlowSwapAsServer', 'verifyBroadcastSwap', 'displayAmount', 'tokenDecimalsFor'];
const recoverySource = serverAst.statements.filter((node) =>
  ts.isFunctionDeclaration(node) && recoveryFunctions.includes(node.name?.text),
).map((node) => node.getText(serverAst)).join('\n');

for (const rejectProof of [false, true]) {
  test(`stored-hash server recovery ${rejectProof ? 'failed proof' : 'happy proof'} never rebuilds, signs, or submits`, async () => {
    const h = fixture();
    if (rejectProof) h.state.outDelta = 0n;
    let peeks = 0, relayVerifications = 0, forbiddenCalls = 0;
    const forbidden = () => { forbiddenCalls++; throw new Error('Recovery must remain verify-only'); };
    const dependencies = {
      routingError,
      getUnitFlowV3Deployment: () => h.deployment,
      getNetworkConfig: () => ({ primaryRpc: h.request.rpcUrl }),
      getRoutingPublicClient: () => ({ getTransaction: async ({ hash }) => {
        assert.equal(hash, TX); peeks++;
        return { to: FOREIGN, input: relay(h.state.inner, h.deployment.universalRouter) };
      } }),
      readWithRetry: (_label, fn) => fn(),
      loadFlowIntent: async () => h.state.row,
      isDirectSubmissionShape: h.isDirectSubmissionShape,
      verifyFlowSwapRelayed: async (args) => {
        relayVerifications++;
        assert.equal(args.executionTxHash, TX); assert.equal(args.expectedInnerData, undefined);
        return h.verifyFlowSwapRelayed({ ...args, rpcUrl: h.request.rpcUrl });
      },
      getTokenBySymbol: () => ({ decimals: 6 }),
      buildUnitFlowV3Execution: forbidden,
      submitEnvelopeStep: forbidden,
      registerFlowSwapExecution: forbidden,
      requestFlowUnwrap: forbidden,
      verifyFlowUnwrapRelayed: forbidden,
      verifyFlowSwap: forbidden,
      assertIntentLive: forbidden,
      formatUnits: forbidden,
      getCircleClient: forbidden,
    };
    const api = {};
    new Function('exports', ...Object.keys(dependencies), compile(recoverySource))(
      api, ...Object.values(dependencies),
    );
    const promise = api.executeFlowSwapAsServer({
      ownerWallet: OWNER, intentId: h.state.row.id, circleWalletId: 'offline-circle-wallet',
    });
    if (rejectProof) {
      await assert.rejects(promise, /output settlement not proven/);
      assert.equal(h.state.transactions, 0);
    } else {
      const result = await promise;
      assert.equal(result.executionTxHash, TX); assert.equal(result.status, 'EXECUTED');
      assert.equal(result.input.amount, '10000'); assert.equal(result.output.actual, '7259');
      assert.equal(result.unwrapPending, false); assert.equal(result.wrapTxHash, null);
    }
    assert.equal(peeks, 1); assert.equal(relayVerifications, 1); assert.equal(forbiddenCalls, 0);
  });
}
