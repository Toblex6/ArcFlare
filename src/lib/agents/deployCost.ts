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
// Circle's developer-controlled-wallets SDK types estimateContractExecutionFee
// as TrimDataResponse<EstimateTransactionFee>, i.e. response.data is the fee
// data itself ({ medium, callGasLimit, ... }). Older/mocked shapes wrapped it
// in `feeEstimate` or `data`; accept those too, but never invent values.
export function feeEstimateOf(response: any) {
  const d = response?.data;
  if (d == null) return undefined;
  if (d.feeEstimate != null) return d.feeEstimate;
  if (d.data != null) return d.data;
  return d;
}

export function registrationCost(fee: any, cap = '0.10') {
  const fields = ['callGasLimit', 'verificationGasLimit', 'preVerificationGas'];
  // Circle can omit SCA-specific fields. Missing is not the same as malformed:
  // do not turn explicitly invalid provider data into a usable quote.
  for (const field of fields) {
    const value = fee?.[field];
    if (value != null && (typeof value !== 'string' || !/^\d+$/.test(value) || BigInt(value) <= 0n)) {
      throw new AgentDeploymentError('Invalid smart-wallet gas estimate.');
    }
  }
  const hasOverhead = fields.every(field => fee?.[field] != null);
  const networkFee = fee?.medium?.networkFee == null && !hasOverhead ? 0n : units(fee?.medium?.networkFee);
  if (networkFee <= 0n && fee?.medium?.networkFee != null) throw new AgentDeploymentError('Invalid registration fee estimate.');
  const limit = units(cap);
  if (limit <= 0n) throw new AgentDeploymentError('Invalid registration cost cap.');
  // Conservative register(string) planning budget, NOT measured SCA overhead or
  // a submitted gas limit. Keep the larger partial budget if Circle supplied one.
  const reportedGas = fields.reduce((sum, field) => sum + BigInt(fee?.[field] ?? '0'), 0n);
  const fallbackGasLimit = 1000000n;
  const gas = hasOverhead || reportedGas > fallbackGasLimit ? reportedGas : fallbackGasLimit;
  const maxFee = units(fee?.medium?.maxFee); // gwei, converted below
  if (maxFee <= 0n) throw new AgentDeploymentError('Invalid registration gas price.');
  const scaFee = (gas * maxFee + 10n ** 9n - 1n) / 10n ** 9n;
  const bufferPercent = hasOverhead ? 25 : 100;
  const buffered = ((networkFee > scaFee ? networkFee : scaFee) * BigInt(100 + bufferPercent) + 99n) / 100n;
  const estimatedCostUSDC = display(buffered);
  return { estimatedCostUSDC, capUSDC: display(limit), underCap: units(estimatedCostUSDC) < limit,
    bufferPercent, includesFirstTransactionOverhead: hasOverhead,
    estimationMethod: hasOverhead ? 'smart-wallet-gas' : 'conservative-register-gas',
    ...(hasOverhead ? {} : { assumedGasLimit: gas.toString() }),
    // A fee quote, SCA account type, and sponsorship feature flags are NOT proof
    // of who paid. Circle's estimate does not identify a transaction fee payer.
    paymentSource: 'unverified',
    paymentSourceEvidence: 'Payment source unverified: this estimate does not establish wallet-paid fees or Gas Station sponsorship.' };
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
      const quote = { ...registrationCost(feeEstimateOf(response), cap), quoteId: randomUUID(), expiresAt: now + 120000 };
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
    const current = registrationCost(feeEstimateOf(refreshed), cap);
    const confirmedCost = units(quote.estimatedCostUSDC);
    const refreshedCost = units(current.estimatedCostUSDC);
    // Gas prices move between the owner's confirmation and submission. Allow a
    // bounded increase while still under the cap; a larger jump needs a fresh
    // owner confirmation (estimate again). Never submit at or above the cap.
    const maxIncrease = confirmedCost / 2n;
    if (!current.underCap || refreshedCost > confirmedCost + maxIncrease) {
      throw new AgentDeploymentError('Registration estimate increased beyond the confirmed tolerance. Estimate again before confirming. No registration submitted.');
    }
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
