export const MAINNET_START = Date.parse('2026-09-29T00:00:00Z');

type Dated = { createdAt: Date | string };
type Evidence = Dated & {
  chainId?: number | string | bigint | null;
  explorerUrl?: string | null;
  contractAddress?: string | null;
};

export function isMainnet(row: Evidence, contracts: ReadonlyMap<string, string> = new Map()) {
  const chain = String(row.chainId ?? '');
  const contract = contracts.get(row.contractAddress?.toLowerCase() ?? '');
  let host = '';
  try { if (row.explorerUrl) host = new URL(row.explorerUrl).hostname; } catch { /* no link evidence */ }
  // Inconsistent historical records with explicit testnet evidence stay out.
  if (chain === '5042002' || host === 'testnet.arcscan.app' || host === 'explorer.testnet.arc.io' || contract === 'testnet') return false;
  if (chain === '5042' || host === 'explorer.arc.io' || contract === 'mainnet') return true;
  return new Date(row.createdAt).getTime() >= MAINNET_START;
}

export function isMainnetAccount(row: Dated, hasMainnetTransaction: boolean) {
  return hasMainnetTransaction || new Date(row.createdAt).getTime() >= MAINNET_START;
}
