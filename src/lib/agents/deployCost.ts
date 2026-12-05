import { createHash, randomUUID } from 'node:crypto';

export class AgentDeploymentError extends Error {}

// Arc's native gas asset is USDC. Use integer arithmetic and round upward.
function units(value: unknown): bigint {
  if (typeof value !== 'string' || !/^\d+(\.\d{1,18})?$/.test(value)) throw new AgentDeploymentError('Invalid registration fee estimate.');
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 10n ** 18n + BigInt(fraction.padEnd(18, '0'));
}
function display(value: bigint) {
  const micro = (value + 10n ** 12n - 1n) / 10n ** 12n;
  return `${micro / 1000000n}.${String(micro % 1000000n).padStart(6, '0')}`;
}
export function deploymentRequestId(id: string, step: string) {
  const hex = createHash('sha256').update(`${id}:${step}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
export function registrationCost(fee: any, cap = '0.10') {
  // Wallet-specific estimation includes ERC-4337 verification/deployment gas.
  // Require all SCA fields instead of accepting an EOA-only estimate.
  for (const field of ['callGasLimit', 'verificationGasLimit', 'preVerificationGas']) {
    if (typeof fee?.[field] !== 'string' || !/^\d+$/.test(fee[field]) || BigInt(fee[field]) <= 0n) {
      throw new AgentDeploymentError('Smart-wallet deployment overhead missing from registration estimate.');
    }
  }
  const networkFee = units(fee?.medium?.networkFee);
  if (networkFee <= 0n) throw new AgentDeploymentError('Invalid registration fee estimate.');
  const limit = units(cap);
  if (limit <= 0n) throw new AgentDeploymentError('Invalid registration cost cap.');
  // At least the full ERC-4337 gas budget at maxFee, even if networkFee omitted overhead.
  const gas = BigInt(fee.callGasLimit) + BigInt(fee.verificationGasLimit) + BigInt(fee.preVerificationGas);
  const maxFee = units(fee.medium.maxFee); // gwei, converted below
  if (maxFee <= 0n) throw new AgentDeploymentError('Invalid registration gas price.');
  const scaFee = (gas * maxFee + 10n ** 9n - 1n) / 10n ** 9n;
  const buffered = ((networkFee > scaFee ? networkFee : scaFee) * 125n + 99n) / 100n;
  const estimatedCostUSDC = display(buffered);
  return { estimatedCostUSDC, capUSDC: display(limit), underCap: units(estimatedCostUSDC) < limit,
    bufferPercent: 25, includesFirstTransactionOverhead: true };
}

// Only injected persistence/SDK dependencies. Tests never instantiate a DB or wallet client.
export async function prepareAgentDeployment({ store, circle, merchantId, key, input, network, cap, confirmation, now = Date.now() }: any) {
  if (!key) throw new AgentDeploymentError('A stable deployment reference is required.');
  const where = { merchantId, idempotencyKey: key };
  let intent = await store.findFirst({ where });
  if (!intent) {
    if (confirmation) throw new AgentDeploymentError('Estimate the registration cost before confirming.');
    const id = randomUUID();
    try {
      intent = await store.create({ data: { id, ...where, walletSetId: `pending:${id}`, ownerSca: '', validatorSca: '',
        status: 'PROVISIONING', deployment: { input, registry: network.identityRegistryAddress, blockchain: network.circleBlockchain } } });
    } catch (error: any) {
      if (error?.code !== 'P2002') throw error;
      intent = await store.findFirst({ where });
    }
  }
  if (!intent?.deployment) throw new AgentDeploymentError('Existing deployment requires recovery; no new wallet or registration was created.');
  if ((intent.status === 'PROVISIONING' || (intent.status === 'REGISTERING' && !intent.deployment.circleTransactionId)) &&
      now - new Date(intent.createdAt).getTime() > 23 * 60 * 60 * 1000) {
    throw new AgentDeploymentError('Existing deployment requires recovery; provider retry window elapsed. No new wallet or registration was created.');
  }
  let deployment = intent.deployment;
  if (deployment.registry !== network.identityRegistryAddress || deployment.blockchain !== network.circleBlockchain) throw new AgentDeploymentError('Deployment network changed; registration refused.');
  const save = async (data: any) => { intent = await store.update({ where: { id: intent.id }, data }); deployment = intent.deployment; };
  if (intent.status === 'PROVISIONING') {
    // Durable reservation precedes Circle. The same provider UUIDs cover lost responses and races.
    const set = await circle.createWalletSet({ name: `${deployment.input.agentName} Wallet Set`, idempotencyKey: deploymentRequestId(intent.id, 'set') });
    const walletSetId = set.data?.walletSet?.id;
    if (!walletSetId) throw new AgentDeploymentError('Failed to initialize Circle Wallet Set.');
    const wallets = await circle.createWallets({ blockchains: [deployment.blockchain], count: 2, walletSetId,
      accountType: 'SCA', idempotencyKey: deploymentRequestId(intent.id, 'wallets') });
    const [owner, validator] = wallets.data?.wallets ?? [];
    if (!owner?.id || !owner?.address || !validator?.address) throw new AgentDeploymentError('Failed to provision SCA wallets. Retry with the same deployment reference.');
    await store.updateMany({ where: { id: intent.id, status: 'PROVISIONING' }, data: {
      walletSetId, ownerSca: owner.address, validatorSca: validator.address, circleWalletId: owner.id, status: 'AWAITING_COST_CONFIRMATION' } });
    intent = await store.findFirst({ where }); deployment = intent.deployment;
  }
  const call = { walletId: intent.circleWalletId, contractAddress: deployment.registry,
    abiFunctionSignature: 'register(string)', abiParameters: [deployment.input.metadataUri] };
  if (intent.status === 'AWAITING_COST_CONFIRMATION') {
    if (!confirmation) {
      const response = await circle.estimateContractExecutionFee({ source: { walletId: intent.circleWalletId },
        contractAddress: call.contractAddress, abiFunctionSignature: call.abiFunctionSignature, abiParameters: call.abiParameters });
      const quote = { ...registrationCost(response.data?.feeEstimate, cap), quoteId: randomUUID(), expiresAt: now + 120000 };
      const saved = await store.updateMany({ where: { id: intent.id, status: 'AWAITING_COST_CONFIRMATION', deployment: { equals: deployment } }, data: { deployment: { ...deployment, quote } } });
      if (saved.count !== 1) throw new AgentDeploymentError('Registration state changed. Retry with the same deployment reference.');
      return { intent, quote, needsConfirmation: true };
    }
    const quote = deployment.quote;
    if (!quote || confirmation.quoteId !== quote.quoteId || confirmation.confirmed !== true || quote.expiresAt <= now) throw new AgentDeploymentError('Registration estimate expired or was not confirmed. Estimate again.');
    if (!quote.underCap || units(quote.estimatedCostUSDC) >= units(cap ?? '0.10')) throw new AgentDeploymentError('Registration estimate is at or above the configured cap. No registration submitted.');
    // Refresh immediately before claiming submission; a price increase requires new owner consent.
    const refreshed = await circle.estimateContractExecutionFee({ source: { walletId: intent.circleWalletId },
      contractAddress: call.contractAddress, abiFunctionSignature: call.abiFunctionSignature, abiParameters: call.abiParameters });
    const current = registrationCost(refreshed.data?.feeEstimate, cap);
    if (!current.underCap || units(current.estimatedCostUSDC) > units(quote.estimatedCostUSDC)) throw new AgentDeploymentError('Registration estimate increased. Estimate again before confirming. No registration submitted.');
    const claim = await store.updateMany({ where: { id: intent.id, status: 'AWAITING_COST_CONFIRMATION', deployment: { equals: deployment } }, data: { status: 'REGISTERING' } });
    if (claim.count !== 1) throw new AgentDeploymentError('Registration already in progress. Retry with the same deployment reference.');
    intent.status = 'REGISTERING';
  }
  if (intent.status === 'REGISTERING') {
    if (deployment.circleTransactionId) return { intent, txId: deployment.circleTransactionId };
    if (!confirmation || confirmation.confirmed !== true || confirmation.quoteId !== deployment.quote?.quoteId) throw new AgentDeploymentError('Registration is pending. Retry the confirmed deployment reference.');
    if (!deployment.circleTransactionId) {
      if (deployment.quote.expiresAt <= now || units(deployment.quote.estimatedCostUSDC) >= units(cap ?? '0.10')) {
        throw new AgentDeploymentError('Registration is pending recovery; the confirmed estimate expired or exceeds the current cap. No new submission attempted.');
      }
      const response = await circle.createContractExecutionTransaction({ ...call,
        idempotencyKey: deploymentRequestId(intent.id, 'register'), fee: { type: 'level', config: { feeLevel: 'MEDIUM' } } });
      if (!response.data?.id) throw new AgentDeploymentError('Registration submission not confirmed. Retry with the same deployment reference.');
      await save({ deployment: { ...deployment, circleTransactionId: response.data.id } });
    }
    return { intent, txId: deployment.circleTransactionId };
  }
  return { intent, pending: true };
}
