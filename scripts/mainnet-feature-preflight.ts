// Read-only RPC/HTTP probes. No dotenv, Prisma, wallet, signer or transaction APIs.
// Owner: npx tsx scripts/mainnet-feature-preflight.ts
import { Contract, JsonRpcProvider, ZeroAddress } from 'ethers';
import { getNetworkConfig } from '../src/lib/config/network';
import { getUnitFlowV3Deployment } from '../src/lib/config/unitflow';
import { MAINNET_PRODUCTION_ROLES } from './mainnet-roles.mjs';

async function main() {
  const net = getNetworkConfig();
  if (net.name !== 'mainnet' || net.chainId !== 5042) throw new Error('Select Arc mainnet 5042 explicitly.');
  const provider = new JsonRpcProvider(net.primaryRpc, undefined, { batchMaxCount: 1 });
  const checks: { feature: string; check: string; ok: boolean; detail?: unknown }[] = [];
  const record = (feature: string, check: string, ok: boolean, detail?: unknown) => checks.push({ feature, check, ok, detail });
  try {
    if (Number(await provider.send('eth_chainId', [])) !== 5042) throw new Error('RPC chain mismatch.');
    const blockTag = await provider.getBlockNumber();
    for (const [label, address] of [
      ['Identity', net.identityRegistryAddress], ['Reputation', net.reputationRegistryAddress],
      ['Validation', net.validationRegistryAddress], ['GatewayWallet', net.x402VerifierContract],
    ] as const) record(label === 'GatewayWallet' ? 'x402' : 'agents', label,
      !!address && await provider.getCode(address, blockTag) !== '0x', { address });
    for (const [feature, address, role] of [
      ['payroll', process.env.PAYROLL_CONTRACT_ADDRESS, 'relayer'],
      ['spend-limit', process.env.SPEND_LIMIT_CONTRACT_ADDRESS, 'recorder'],
    ] as const) {
      if (!address || !/^0x[\da-f]{40}$/i.test(address)) { record(feature, 'replacement configured', false); continue; }
      try {
        const contract = new Contract(address, [
          'function owner() view returns (address)', 'function pendingOwner() view returns (address)', `function ${role}() view returns (address)`,
        ], provider);
        const [owner, operator, pendingOwner] = await Promise.all([
          contract.owner({ blockTag }), contract[role]({ blockTag }), contract.pendingOwner({ blockTag }),
        ]);
        record(feature, 'replacement roles', owner.toLowerCase() === MAINNET_PRODUCTION_ROLES.owner.toLowerCase()
          && operator.toLowerCase() === MAINNET_PRODUCTION_ROLES.relayer.toLowerCase() && pendingOwner === ZeroAddress,
        { address, owner, [role]: operator, pendingOwner });
      } catch { record(feature, 'replacement roles', false, { address }); }
    }
    const deployment = getUnitFlowV3Deployment();
    const factory = new Contract(deployment.factory, ['function getPool(address,address,uint24) view returns (address)'], provider);
    const quoter = new Contract(deployment.quoter, [
      'function quoteExactInputSingle(address,address,uint24,uint256,uint160) returns (uint256)',
    ], provider);
    let quoted = 0;
    for (const fee of [100, 500, 3000, 10000]) {
      try {
        const pool = await factory.getPool(net.usdcAddress, net.eurcAddress, fee, { blockTag });
        if (pool === ZeroAddress) continue;
        const contract = new Contract(pool, [
          'function liquidity() view returns (uint128)', 'function token0() view returns (address)', 'function token1() view returns (address)',
        ], provider);
        const [liquidity, token0, token1, out] = await Promise.all([
          contract.liquidity({ blockTag }), contract.token0({ blockTag }), contract.token1({ blockTag }),
          quoter.quoteExactInputSingle.staticCall(net.usdcAddress, net.eurcAddress, fee, 10000n, 0n, { blockTag }),
        ]);
        const tokens = [token0, token1].map((a: string) => a.toLowerCase()).sort().join(',');
        const ok = liquidity > 0n && out > 0n && tokens === [net.usdcAddress, net.eurcAddress].map((a) => a.toLowerCase()).sort().join(',');
        if (ok) quoted++;
        record('swap', `0.01 USDC quote fee ${fee}`, ok, { pool, liquidity: liquidity.toString(), amountOutMicros: out.toString() });
      } catch { record('swap', `quote fee ${fee}`, false); }
    }
    record('swap', 'at least one liquid quoted pool', quoted > 0);
    try {
      const response = await fetch(`${net.gatewayUrl}/v1/x402/supported`, { signal: AbortSignal.timeout(20000) });
      const supported = await response.json();
      const kind = supported.kinds?.find((k: any) => k.network === 'eip155:5042' && k.scheme === 'exact');
      record('x402', 'facilitator supports exact eip155:5042', response.ok && !!kind, kind ? { network: kind.network, scheme: kind.scheme,
        verifyingContract: kind.extra?.verifyingContract } : undefined);
    } catch { record('x402', 'facilitator supports exact eip155:5042', false); }
    console.log(JSON.stringify({ chainId: 5042, block: blockTag, mode: 'read-only', checks }, null, 2));
    // Individual fee tiers may be absent; the aggregate pool check is decisive.
    if (checks.some((c) => !c.ok && !/^quote fee /.test(c.check))) process.exitCode = 1;
  } finally { provider.destroy(); }
}
main().catch(() => { console.error('Read-only preflight failed. Check public network configuration and RPC availability; no transaction was sent.'); process.exitCode = 1; });
