// Do not rewrite legacy rows during login/reset. Ambiguous case variants fail closed.
export function normalizeMerchantEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}
export async function findMerchantByEmail(store: any, email: string) {
  const rows = await store.findMany({ where: { email: { equals: email, mode: 'insensitive' } }, take: 2 });
  if (rows.length > 1) throw new Error('Ambiguous merchant email.');
  return rows[0] ?? null;
}
