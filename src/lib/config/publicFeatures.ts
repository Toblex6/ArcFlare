// src/lib/config/publicFeatures.ts
//
// Single authority for which product features are publicly visible.
// Client-safe and pure: no secrets, no I/O.
//
// Core features (proven on Arc mainnet) are always on. Optional features are
// hidden unless listed in NEXT_PUBLIC_FLAREHQ_FEATURES, a comma-separated list
// of optional feature ids (e.g. "swap,agents"). The value replaces the default
// optional list, which is empty. NEXT_PUBLIC_ values are inlined at build
// time, so a change needs a rebuild/redeploy.
//
// Hiding a feature removes it from navigation and makes its pages render
// "Not available yet" and its API routes answer 404 (see src/proxy.ts). Code,
// data and contracts stay in place.

export const PUBLIC_FEATURES_ENV = 'NEXT_PUBLIC_FLAREHQ_FEATURES';

export interface FeatureDefinition {
  id: string;
  label: string;
  core: boolean;
  pages: readonly string[];
  apis: readonly string[];
}

export const FEATURES = [
  // Core: proven on Arc mainnet, never gated.
  { id: 'checkout', label: 'Merchant checkout (incl. cross-chain from Base)', core: true, pages: ['/checkout'], apis: ['/api/checkout', '/api/agent/status'] },
  { id: 'bridge', label: 'Bridge from Base to Arc', core: true, pages: [], apis: ['/api/cctp'] },
  { id: 'payment-protection', label: 'Escrow (FlareHQEscrow)', core: true, pages: ['/escrow', '/escrow-pay', '/escrow-confirm'], apis: ['/api/escrow'] },
  { id: 'flarehq-jobs', label: 'FlareHQ Jobs', core: true, pages: ['/flarehq-jobs'], apis: ['/api/flarehq-jobs'] },
  { id: 'wallets', label: 'Wallets, send and receive', core: true, pages: ['/consumer'], apis: ['/api/consumer'] },
  { id: 'dashboard', label: 'Dashboard, transactions and analytics', core: true, pages: ['/merchant/dashboard', '/dashboard', '/transactions', '/analytics'], apis: ['/api/merchant'] },
  { id: 'settings', label: 'Settings', core: true, pages: ['/merchant/settings'], apis: [] },
  { id: 'account', label: 'Login and recovery', core: true, pages: ['/start', '/login', '/merchant/login', '/merchant/signup', '/merchant/forgot-password'], apis: [] },
  { id: 'legal', label: 'Terms and privacy', core: true, pages: ['/terms', '/privacy'], apis: [] },

  // Optional: hidden unless listed in NEXT_PUBLIC_FLAREHQ_FEATURES.
  { id: 'agents', label: 'Agents', core: false, pages: ['/agents', '/docs/agents'], apis: ['/api/agents', '/api/agent'] },
  { id: 'agent-brain', label: 'Agent Brain', core: false, pages: ['/agent-brain'], apis: ['/api/agent/brain'] },
  { id: 'marketplace', label: 'Marketplace', core: false, pages: ['/marketplace'], apis: ['/api/x402/marketplace'] },
  { id: 'x402', label: 'x402 payments', core: false, pages: [], apis: ['/api/x402', '/api/gateway'] },
  { id: 'nanopayments', label: 'Nanopayments', core: false, pages: ['/nano'], apis: ['/api/nano', '/api/payments/nano'] },
  { id: 'payroll', label: 'Batch payroll and payroll chat', core: false, pages: ['/payroll', '/payroll-chat'], apis: ['/api/payroll', '/api/merchant/payroll-assistant'] },
  { id: 'scheduled-payments', label: 'Scheduled payments and savings', core: false, pages: ['/scheduled'], apis: ['/api/payments/scheduled'] },
  { id: 'streams', label: 'Streams', core: false, pages: ['/streams'], apis: ['/api/streams', '/api/payments/stream'] },
  { id: 'erc8183-jobs', label: 'ERC-8183 jobs', core: false, pages: ['/jobs'], apis: ['/api/jobs'] },
  { id: 'procurement', label: 'Procurement', core: false, pages: ['/procurement'], apis: ['/api/procurement'] },
  { id: 'swap', label: 'Swap', core: false, pages: [], apis: ['/api/swap'] },
  { id: 'assistant', label: 'AI assistant', core: false, pages: ['/merchant/assistant', '/consumer/assistant'], apis: ['/api/merchant/assistant', '/api/consumer/assistant'] },
  { id: 'stats', label: 'Public stats', core: false, pages: ['/stats'], apis: ['/api/stats'] },
  { id: 'developer-test-endpoints', label: 'Developer test endpoints', core: false, pages: [], apis: ['/api/test', '/api/hello', '/api/test-payment', '/api/protected-service', '/api/sentry-example-api'] },
] as const satisfies readonly FeatureDefinition[];

export type FeatureId = (typeof FEATURES)[number]['id'];

const OPTIONAL_IDS = new Set<string>(FEATURES.filter((f) => !f.core).map((f) => f.id));

/** Optional feature ids enabled by the given env value. Unknown ids are ignored. */
export function parseEnabledOptional(raw: string | undefined | null): Set<string> {
  const out = new Set<string>();
  for (const part of String(raw ?? '').split(',')) {
    const id = part.trim().toLowerCase();
    if (id && OPTIONAL_IDS.has(id)) out.add(id);
  }
  return out;
}

function currentRaw(): string | undefined {
  // Literal access so Next inlines the value into client bundles.
  return process.env.NEXT_PUBLIC_FLAREHQ_FEATURES;
}

export function isFeatureEnabled(id: FeatureId, raw: string | undefined | null = currentRaw()): boolean {
  const def = FEATURES.find((f) => f.id === id);
  if (!def) return false;
  return def.core || parseEnabledOptional(raw).has(id);
}

export function enabledFeatures(raw: string | undefined | null = currentRaw()): FeatureDefinition[] {
  const optional = parseEnabledOptional(raw);
  return FEATURES.filter((f) => f.core || optional.has(f.id));
}

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * The feature that owns a path, by longest matching prefix, or null when no
 * feature claims it. The longest match lets a core route such as
 * /api/agent/status stay public inside a hidden /api/agent family.
 */
export function featureForPath(pathname: string): { feature: FeatureDefinition; kind: 'page' | 'api' } | null {
  // Enabling discovery/procurement must not expose dependent ERC-8183 hire
  // endpoints. These dynamic paths need more than a static prefix match.
  if (/^\/api\/(?:procurement\/[^/]+\/hire|agents\/[^/]+\/(?:hire|treasury\/hire))(?:\/|$)/.test(pathname)) {
    return { feature: FEATURES.find((f) => f.id === 'erc8183-jobs')!, kind: 'api' };
  }
  let best: { feature: FeatureDefinition; kind: 'page' | 'api'; length: number } | null = null;
  for (const feature of FEATURES as readonly FeatureDefinition[]) {
    for (const [kind, prefixes] of [['page', feature.pages], ['api', feature.apis]] as const) {
      for (const prefix of prefixes) {
        if (matchesPrefix(pathname, prefix) && (!best || prefix.length > best.length)) {
          best = { feature, kind, length: prefix.length };
        }
      }
    }
  }
  return best ? { feature: best.feature, kind: best.kind } : null;
}

/** True when the path belongs to a feature that is currently hidden. */
export function isPathHidden(pathname: string, raw: string | undefined | null = currentRaw()): boolean {
  const owner = featureForPath(pathname);
  if (!owner || owner.feature.core) return false;
  return !parseEnabledOptional(raw).has(owner.feature.id);
}

/** True for a hidden href; external and unclaimed links are never hidden. */
export function isHrefHidden(href: string, raw: string | undefined | null = currentRaw()): boolean {
  if (!href.startsWith('/')) return false;
  const pathname = href.split(/[?#]/)[0] || '/';
  return isPathHidden(pathname, raw);
}
