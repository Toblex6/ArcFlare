// src/lib/consumerSpending.ts
//
// Deterministic month-to-date spending summary for Flow's chat assistant.
// The assistant used to answer "how much did I spend this month?" from the
// language model alone, which produced a fabricated placeholder instead of
// the person's real data. Spending questions are now classified by the model
// but the numbers always come from this pure function over the caller's own
// PaymentLog rows.

export type SpendingRow = {
  amount: unknown; // Prisma Decimal | number | string
  currency?: string | null;
  status?: string | null;
  senderEmail?: string | null;
  timestamp?: Date | string | null;
};

export type SpendingSummary = {
  /** Month label, e.g. "December 2026". */
  monthLabel: string;
  /** Sum of outgoing settled payments per canonical currency symbol. */
  totals: Record<'USDC' | 'EURC', string>;
  /** Number of settled outgoing payments counted. */
  count: number;
};

export const SPENDING_ROW_LIMIT = 1000;

/** Statuses that represent money actually leaving the wallet. */
const SETTLED = new Set(['SUCCESS', 'COMPLETED', 'SETTLED', 'EXECUTED']);

/**
 * Sums the caller's settled outgoing payments for the calendar month
 * containing `now`. Rows for other senders are ignored, so a caller can never
 * be shown someone else's spend. Unparseable amounts are skipped rather than
 * coerced to zero silently.
 */
export function summarizeSpending(rows: SpendingRow[], walletAddress: string, now: Date = new Date()): SpendingSummary {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const monthLabel = monthStart.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const units: Record<'USDC' | 'EURC', bigint> = { USDC: 0n, EURC: 0n };
  let count = 0;

  for (const row of rows) {
    if (!row || typeof row.senderEmail !== 'string') continue;
    if (row.senderEmail.toLowerCase() !== walletAddress.toLowerCase()) continue;
    if (!row.status || !SETTLED.has(String(row.status).toUpperCase())) continue;
    if (!row.timestamp) continue;
    const ts = row.timestamp instanceof Date ? row.timestamp : new Date(row.timestamp);
    if (Number.isNaN(ts.getTime()) || ts.getTime() < monthStart.getTime() || ts.getTime() > now.getTime()) continue;

    const currency = String(row.currency || '').toUpperCase();
    if (currency !== 'USDC' && currency !== 'EURC') continue;
    const recordedAmount = String(row.amount ?? '').trim();
    const amount = Number(recordedAmount);
    if (!Number.isFinite(amount) || amount <= 0) continue;

    // Parse the recorded decimal directly: converting through Number would
    // lose micro-units for large balances, even before summing with bigint.
    const decimalAmount = /^(\d+)(?:\.(\d{1,6}))?$/.exec(recordedAmount);
    if (!decimalAmount) {
      throw new Error('A recorded payment amount cannot be represented at six-decimal precision. No complete spending total could be calculated.');
    }
    const microUnits = BigInt(decimalAmount[1]) * 1000000n + BigInt((decimalAmount[2] ?? '').padEnd(6, '0'));
    units[currency] += microUnits;
    count++;
  }

  const decimal = (value: bigint) => `${value / 1000000n}.${(value % 1000000n).toString().padStart(6, '0')}`;
  const totals = { USDC: decimal(units.USDC), EURC: decimal(units.EURC) };
  return { monthLabel, totals, count };
}

/** Human-readable reply built only from the computed summary. */
export function spendingReply(summary: SpendingSummary): string {
  const parts: string[] = [];
  const format = (amount: string) => {
    const [whole, fraction = ''] = amount.split('.');
    return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction.replace(/0+$/, '').padEnd(2, '0')}`;
  };
  if (summary.totals.USDC !== '0.000000') parts.push(`${format(summary.totals.USDC)} USDC`);
  if (summary.totals.EURC !== '0.000000') parts.push(`${format(summary.totals.EURC)} EURC`);

  const scope = 'Month to date (UTC); completed recorded outgoing payments, including wallet funding. Swaps and gas fees are not included.';

  if (summary.count === 0 || parts.length === 0) {
    return `No completed outgoing payments were found in your payment history for ${summary.monthLabel}. ${scope}`;
  }
  return `Your payment history records ${parts.join(' and ')} across ${summary.count} completed outgoing payment${summary.count === 1 ? '' : 's'} in ${summary.monthLabel}. ${scope}`;
}
