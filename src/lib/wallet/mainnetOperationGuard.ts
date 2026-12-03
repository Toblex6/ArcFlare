import { Contract, type Signer } from 'ethers';
import { getArcNetworkName } from '@/lib/config/network';
import { MAINNET_PRODUCTION_ROLES } from '../../../scripts/mainnet-roles.mjs';

// Verify live roles before spending: a non-empty env address can still point
// at an abandoned contract controlled by the lost Safe. No cached success.
export async function assertMainnetOperationContract(
  address: string,
  role: 'relayer' | 'recorder',
  signer: Signer,
): Promise<void> {
  if (getArcNetworkName() !== 'mainnet') return;
  const provider = signer.provider;
  if (!provider || !/^0x[\da-f]{40}$/i.test(address)) throw new Error('Mainnet operation contract is not configured.');
  const blockTag = await provider.getBlockNumber();
  const contract = new Contract(address, [
    'function owner() view returns (address)', 'function pendingOwner() view returns (address)',
    `function ${role}() view returns (address)`,
  ], provider);
  const [chain, code, owner, pendingOwner, operator, signerAddress] = await Promise.all([
    provider.getNetwork(), provider.getCode(address, blockTag), contract.owner({ blockTag }),
    contract.pendingOwner({ blockTag }), contract[role]({ blockTag }), signer.getAddress(),
  ]);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (chain.chainId !== 5042n || code === '0x' || !same(owner, MAINNET_PRODUCTION_ROLES.owner)
    || !same(pendingOwner, '0x0000000000000000000000000000000000000000')
    || !same(operator, MAINNET_PRODUCTION_ROLES.relayer) || !same(signerAddress, operator)) {
    throw new Error('Mainnet operation roles mismatch: configure the replacement contract owned by the production Safe and its confirmed relayer.');
  }
}
