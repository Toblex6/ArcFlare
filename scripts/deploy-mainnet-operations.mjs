// Owner-operated only. No arguments beyond the contract name = read-only dry run.
import { Contract, ContractFactory, JsonRpcProvider, Wallet, ZeroAddress, ZeroHash, formatEther, id, keccak256, parseEther } from 'ethers';
import { pathToFileURL } from 'node:url';
import { buildMainnetContract, checkDeploymentRevision, PreflightError } from './lib/mainnet-contract-build.mjs';
import { resolveMainnetDeployerKey } from './lib/mainnet-deployer-key.mjs';
import { MAINNET_ESCROW_DEPLOYER, MAINNET_ESCROW_SAFE, MAINNET_PRODUCTION_ROLES, assertMainnetPayrollRoles } from './mainnet-roles.mjs';

export function deploymentPlan(args, env = process.env) {
  const [kind, flag, ...extra] = args;
  if (!['payroll', 'spend-limit'].includes(kind) || (flag !== undefined && flag !== '--execute') || extra.length) {
    throw new PreflightError('Usage: node scripts/deploy-mainnet-operations.mjs payroll|spend-limit [--execute]');
  }
  const execute = flag === '--execute';
  const { owner, relayer } = MAINNET_PRODUCTION_ROLES;
  assertMainnetPayrollRoles({ owner, relayer });
  let relayerMatches = null;
  if (env.RELAYER_PRIVATE_KEY) {
    try { relayerMatches = new Wallet(env.RELAYER_PRIVATE_KEY).address.toLowerCase() === relayer.toLowerCase(); }
    catch { throw new PreflightError('RELAYER_PRIVATE_KEY is invalid.'); }
    if (!relayerMatches) throw new PreflightError('RELAYER_PRIVATE_KEY does not derive the production relayer; no deployment is permitted.');
  }
  if (execute && (!relayerMatches || env.MAINNET_RELAYER_CONFIRMED?.toLowerCase() !== relayer.toLowerCase())) {
    throw new PreflightError('Confirm the production relayer with RELAYER_PRIVATE_KEY and MAINNET_RELAYER_CONFIRMED before --execute.');
  }
  const name = kind === 'payroll' ? 'ArcFlarePayroll' : 'ArcFlareSpendLimit';
  return { name, source: `contracts/${name}.sol`, owner, relayer, execute, relayerMatches };
}

async function verifySafe(provider, owner, blockTag) {
  const expected = MAINNET_ESCROW_SAFE;
  const safe = new Contract(owner, [
    'function masterCopy() view returns (address)', 'function VERSION() view returns (string)',
    'function getOwners() view returns (address[])', 'function getThreshold() view returns (uint256)',
    'function nonce() view returns (uint256)',
    'function getModulesPaginated(address,uint256) view returns (address[],address)',
  ], provider);
  const sentinel = '0x0000000000000000000000000000000000000001';
  const at = { blockTag };
  const [singleton, version, owners, threshold, nonce, [modules, next], guard, moduleGuard] = await Promise.all([
    safe.masterCopy(at), safe.VERSION(at), safe.getOwners(at), safe.getThreshold(at), safe.nonce(at),
    safe.getModulesPaginated(sentinel, 1, at),
    provider.getStorage(owner, id('guard_manager.guard.address'), blockTag),
    provider.getStorage(owner, id('module_manager.module_guard.address'), blockTag),
  ]);
  const norm = (list) => list.map((a) => a.toLowerCase()).sort().join(',');
  // Nonce is observed, not pinned to zero: Escrow deployment may already have used the Safe.
  if (singleton.toLowerCase() !== expected.singleton.toLowerCase() || version !== expected.version
    || threshold !== expected.threshold || norm(owners) !== norm(expected.owners)
    || modules.length || next !== sentinel || guard !== ZeroHash || moduleGuard !== ZeroHash
    || await provider.getCode(singleton, blockTag) === '0x') {
    throw new PreflightError('Production Safe configuration differs from the reviewed owners/threshold/singleton/guards.');
  }
  return { owner, singleton, version, threshold: Number(threshold), nonce: nonce.toString(), owners };
}

export async function main(args = process.argv.slice(2), env = process.env) {
  const plan = deploymentPlan(args, env);
  const { name, source, owner, relayer, execute } = plan;
  const reviewed = env.ESCROW_DEPLOY_COMMIT;
  if (execute || reviewed !== undefined) {
    for (const path of [source, 'scripts/deploy-mainnet-operations.mjs', 'scripts/mainnet-roles.mjs',
      'scripts/lib/mainnet-contract-build.mjs', 'scripts/lib/mainnet-deployer-key.mjs']) checkDeploymentRevision(path, reviewed);
  }
  if (execute && !env.MAINNET_DEPLOYER_KEY) throw new PreflightError('MAINNET_DEPLOYER_KEY is required for --execute.');
  let key;
  try { key = resolveMainnetDeployerKey(env.MAINNET_DEPLOYER_KEY, MAINNET_ESCROW_DEPLOYER); }
  catch (error) { throw new PreflightError(error.message); }
  const artifact = buildMainnetContract(name);
  const factory = new ContractFactory(artifact.abi, artifact.bytecode);
  const { data } = await factory.getDeployTransaction(owner, relayer);
  const provider = new JsonRpcProvider(env.ARC_MAINNET_RPC_URL ?? 'https://rpc.mainnet.arc.io', undefined, { batchMaxCount: 1 });
  try {
    if (Number(await provider.send('eth_chainId', [])) !== 5042) throw new PreflightError('Expected Arc mainnet chain 5042.');
    const block = await provider.getBlock('latest');
    const safe = await verifySafe(provider, owner, block.number);
    const [balance, relayerBalance, relayerCode] = await Promise.all([
      provider.getBalance(key.deployer, block.number), provider.getBalance(relayer, block.number), provider.getCode(relayer, block.number),
    ]);
    if (relayerCode !== '0x') throw new PreflightError('Production relayer must be an EOA.');
    let estimate;
    try { estimate = await provider.estimateGas({ from: key.deployer, data }); }
    catch {
      if (execute || balance !== 0n) throw new PreflightError('Constructor estimation failed.');
      estimate = BigInt(await provider.send('eth_estimateGas', [
        { from: key.deployer, data }, 'latest', { [key.deployer]: { balance: '0xde0b6b3a7640000' } },
      ]));
    }
    const gasLimit = (estimate * 120n + 99n) / 100n;
    const fees = await provider.getFeeData();
    const feePerGas = fees.maxFeePerGas ?? fees.gasPrice;
    if (feePerGas === null) throw new PreflightError('RPC returned no gas price.');
    const maxCost = gasLimit * feePerGas;
    let budget;
    try { budget = parseEther(env.MAINNET_DEPLOY_MAX_USDC ?? '0.20'); }
    catch { throw new PreflightError('MAINNET_DEPLOY_MAX_USDC must be a decimal USDC amount.'); }
    if (budget <= 0n || maxCost > budget) throw new PreflightError('Estimated deployment exceeds MAINNET_DEPLOY_MAX_USDC.');
    console.log(JSON.stringify({ mode: execute ? 'owner-execute' : 'read-only-dry-run', contract: name, chainId: 5042,
      block: block.number, blockHash: block.hash, safe, relayer, relayerMatches: plan.relayerMatches,
      deployer: key.deployer, keyAddressMatches: key.keyAddressMatches, initCodeHash: keccak256(data),
      gasEstimate: estimate.toString(), gasLimit: gasLimit.toString(), maxCostUsdc: formatEther(maxCost),
      deployerNativeUsdc: formatEther(balance), relayerNativeUsdc: formatEther(relayerBalance),
      balanceCoversEstimate: balance >= maxCost }, null, 2));
    if (!execute) return;
    if (!key.signer || balance < maxCost) throw new PreflightError('Deployer balance cannot cover the buffered estimate.');
    const signer = key.signer.connect(provider);
    const request = await signer.populateTransaction({ data, gasLimit,
      ...(fees.maxFeePerGas !== null ? { maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas ?? 0n } : { gasPrice: feePerGas }) });
    checkDeploymentRevision(source, reviewed);
    const tx = await signer.sendTransaction(request);
    console.log(`Deployment tx ${tx.hash}`);
    const receipt = await tx.wait();
    if (receipt?.status !== 1 || !receipt.contractAddress) throw new PreflightError('Deployment receipt failed.');
    const deployed = new Contract(receipt.contractAddress, artifact.abi, provider);
    const role = name === 'ArcFlarePayroll' ? await deployed.relayer() : await deployed.recorder();
    if ((await deployed.owner()).toLowerCase() !== owner.toLowerCase() || role.toLowerCase() !== relayer.toLowerCase()
      || await deployed.pendingOwner() !== ZeroAddress || await provider.getCode(receipt.contractAddress) === '0x') {
      throw new PreflightError('Post-deployment verification failed; do not configure the app address.');
    }
    console.log(JSON.stringify({ contract: name, address: receipt.contractAddress, owner, operationalRole: role, verified: true }));
  } finally { provider.destroy(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof PreflightError ? error.message : 'Operations preflight failed. Inspect RPC availability and local build without printing credentials.');
    process.exitCode = 1;
  });
}
