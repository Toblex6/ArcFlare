// UI selection only. Matching server authentication is always required.
export type PayrollAccountType = 'merchant' | 'consumer';
export type PayrollAccount = {
  kind: PayrollAccountType;
  id: string;
  name: string;
  walletAddress: string;
};
export type PayrollSession =
  | { state: 'active'; account: PayrollAccount }
  | { state: 'missing' }
  | { state: 'error'; message: string };
export type PayrollSelection =
  | { kind: 'selected'; account: PayrollAccount }
  | { kind: 'choose'; accounts: PayrollAccount[] }
  | { kind: 'blocked'; message: string };

export function classifyPayrollSession(kind: PayrollAccountType, status: number, data: any): PayrollSession {
  if (status === 401 || status === 403) return { state: 'missing' };
  if (status === 409) return { state: 'error', message: `Your ${kind} wallet needs an update. Open ${kind === 'consumer' ? 'Flow' : 'the merchant dashboard'}, sign in again, then retry.` };
  const row = kind === 'consumer' ? data?.account : data?.merchant;
  if (status < 200 || status >= 300 || !data?.success || !row?.id || typeof row.walletAddress !== 'string' || !/^0x[a-fA-F0-9]{40}$/.test(row.walletAddress)) {
    return { state: 'error', message: `Could not verify your ${kind} wallet. Retry before continuing; no other account has been selected.` };
  }
  return { state: 'active', account: {
    kind, id: String(row.id), walletAddress: row.walletAddress,
    // Consumer sessions currently expose no profile name. Never invent one.
    name: (kind === 'merchant' ? row.businessName : row.name)?.trim() || (kind === 'merchant' ? 'Merchant' : 'Flow account'),
  } };
}

export function selectPayrollAccount(hint: string | null, merchant: PayrollSession, consumer: PayrollSession): PayrollSelection {
  if (hint !== null && hint !== 'merchant' && hint !== 'consumer') return { kind: 'blocked', message: 'Invalid account selection. Choose account=merchant or account=consumer.' };
  if (hint) {
    const session = hint === 'merchant' ? merchant : consumer;
    if (session.state === 'active') return { kind: 'selected', account: session.account };
    return { kind: 'blocked', message: session.state === 'error' ? session.message : `Sign in as ${hint} to use this payroll account.` };
  }
  // An unavailable session is not evidence that only the other account exists.
  for (const session of [consumer, merchant]) {
    if (session.state === 'error') return { kind: 'blocked', message: session.message };
  }
  const accounts = [merchant, consumer].flatMap((s) => s.state === 'active' ? [s.account] : []);
  if (accounts.length === 2) return { kind: 'choose', accounts };
  if (accounts.length === 1) return { kind: 'selected', account: accounts[0] };
  return { kind: 'blocked', message: 'Sign in as merchant or consumer to use Payroll Chat.' };
}

export type PayrollCadence = 'daily' | 'weekly' | 'monthly';
export interface PayrollDraft {
  contractors: { name: string; address: string; amount: number; frequency: PayrollCadence; intervalDays?: number }[];
  schedule: PayrollCadence | null;
  scheduleIntervalDays: number | null;
}
type DraftStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };
const cadence = (v: unknown): v is PayrollCadence => v === 'daily' || v === 'weekly' || v === 'monthly';
const interval = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
export function payrollDraftKey(account: Pick<PayrollAccount, 'kind' | 'id'>): string {
  // v2 intentionally does not migrate display-name/wallet-keyed v1 drafts.
  return `flarehq:payroll-chat:v2:${account.kind}:${account.id}`;
}
export function validatePayrollDraft(value: any): PayrollDraft {
  const contractors = Array.isArray(value?.contractors) ? value.contractors.filter((c: any) =>
    c && typeof c.name === 'string' && c.name.trim() && typeof c.address === 'string' && /^0x[a-fA-F0-9]{40}$/.test(c.address) &&
    typeof c.amount === 'number' && Number.isFinite(c.amount) && c.amount > 0 && cadence(c.frequency) &&
    (c.intervalDays === undefined || interval(c.intervalDays))
  ).map((c: any) => ({ name: c.name.trim(), address: c.address, amount: c.amount, frequency: c.frequency,
    ...(c.intervalDays === undefined ? {} : { intervalDays: c.intervalDays }) })) : [];
  return { contractors, schedule: cadence(value?.schedule) ? value.schedule : null,
    scheduleIntervalDays: cadence(value?.schedule) && interval(value?.scheduleIntervalDays) ? value.scheduleIntervalDays : null };
}
export function loadPayrollDraft(storage: () => DraftStorage, key: string): PayrollDraft {
  try { return validatePayrollDraft(JSON.parse(storage().getItem(key) || 'null')); }
  catch { return validatePayrollDraft(null); }
}
export function savePayrollDraft(storage: () => DraftStorage, key: string, hydratedKey: string | null, draft: PayrollDraft): boolean {
  if (key !== hydratedKey) return false;
  try { storage().setItem(key, JSON.stringify(validatePayrollDraft(draft))); return true; }
  catch { return false; }
}
