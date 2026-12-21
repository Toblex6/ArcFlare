// src/lib/ratelimit.ts
// Rate limiting middleware using Upstash Redis.
// H9: fail-closed — when Upstash is unreachable the bounded in-memory
// fallback below STILL enforces the same limit (never fail-open to
// unlimited). Spend paths use the 'payments' tier via checkRateLimit.

import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'node:crypto';

// ── In-memory fallback store for when Upstash is not configured ──────────────
// Bounded (H12): at most MAX_MEMORY_ENTRIES keys are retained; expired
// entries are pruned on insert and the oldest entries are dropped once the
// cap is reached, so a distributed-call flood can't grow memory forever.
const MAX_MEMORY_ENTRIES = 10_000;
const memoryStore = new Map<string, { count: number; resetAt: number }>();

function pruneMemoryStore(now: number): void {
  if (memoryStore.size < MAX_MEMORY_ENTRIES) return;
  for (const [key, record] of memoryStore) {
    if (now > record.resetAt) {
      memoryStore.delete(key);
      if (memoryStore.size < MAX_MEMORY_ENTRIES) break;
    }
  }
  while (memoryStore.size > MAX_MEMORY_ENTRIES) {
    const oldest = memoryStore.keys().next().value;
    if (oldest === undefined) break;
    memoryStore.delete(oldest);
  }
}

function memoryRateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  pruneMemoryStore(now);
  const record = memoryStore.get(key);

  if (!record || now > record.resetAt) {
    memoryStore.set(key, { count: 1, resetAt: now + windowMs });
    return true; // allowed
  }

  if (record.count >= limit) {
    return false; // blocked
  }

  record.count += 1;
  return true; // allowed
}

/**
 * H12 — trusted caller identity. The client-supplied X-Forwarded-For header
 * is trivially spoofable when its first entry is trusted (any attacker can
 * cycle values to rotate identity and reset every limit), so the platform
 * connection IP is used when present and only the last proxy-appended XFF
 * hop is used as a fallback.
 */
function callerIdentity(req: NextRequest): string {
  const ip = (req as any).ip;
  if (typeof ip === "string" && ip.length > 0) return ip;
  const hops = req.headers.get("x-forwarded-for")
    ?.split(",")
    .map((hop) => hop.trim())
    .filter(Boolean);
  if (hops && hops.length > 0) return hops[hops.length - 1];
  return "unknown";
}

// ── Rate limit configs per route type ────────────────────────────────────────
export const RATE_LIMITS = {
  payments: { limit: 30, windowMs: 60_000 }, // 30 requests per minute
  agent: { limit: 10, windowMs: 60_000 }, // 10 deploys per minute
  keys: { limit: 5, windowMs: 60_000 }, // 5 key ops per minute
  escrow: { limit: 20, windowMs: 60_000 }, // 20 escrow ops per minute
  stream: { limit: 20, windowMs: 60_000 }, // 20 stream ops per minute
  nano: { limit: 100, windowMs: 60_000 }, // 100 nano calls per minute
  withdraw: { limit: 5, windowMs: 60_000 }, // 5 withdrawal attempts per minute
  session: { limit: 10, windowMs: 60_000 }, // 10 consumer session ops per minute (M11 wallet-creation quota)
  default: { limit: 50, windowMs: 60_000 }, // fallback
} as const;

type RateLimitType = keyof typeof RATE_LIMITS;

// Login limits never use the caller-controlled API-key header. Account keys
// are hashed and shared across IPs; the last proxy hop prevents a client from
// rotating the first XFF entry. Render appends the connection IP at its edge.
export async function checkMerchantLoginLimit(
  req: NextRequest,
  scope: 'password' | 'verify' | 'send' | 'cooldown' | 'verification' | 'admin',
  account?: string,
): Promise<boolean> {
  const ip = (req as any).ip || req.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() || 'unknown';
  const config = scope === 'cooldown' ? { limit: 1, windowMs: 60_000 }
    : scope === 'send' ? { limit: 5, windowMs: 15 * 60_000 }
    : scope === 'verification' ? { limit: account ? 5 : 20, windowMs: 15 * 60_000 }
    : scope === 'admin' ? { limit: 5, windowMs: 15 * 60_000 }
    : { limit: scope === 'password' ? 10 : 20, windowMs: 15 * 60_000 };
  const key = `merchant-login:${scope}:${account ? 'account' : 'ip'}:${createHash('sha256').update(account || ip).digest('hex')}`;
  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
    try {
      const { Ratelimit } = await import('@upstash/ratelimit');
      const { Redis } = await import('@upstash/redis');
      const redis = new Redis({ url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN });
      const limiter = new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(config.limit, `${config.windowMs / 1000} s`), prefix: 'arcflare' });
      return (await limiter.limit(key)).success;
    } catch {
      return false; // Auth fails closed if the shared limiter is unavailable.
    }
  }
  return memoryRateLimit(key, config.limit, config.windowMs);
}

// ── Main rate limit function ──────────────────────────────────────────────────
export async function checkRateLimit(
  req: NextRequest,
  type: RateLimitType = 'default'
): Promise<{ allowed: boolean; response?: NextResponse }> {
  const config = RATE_LIMITS[type];

  // Get identifier — prefer API key (a bearer secret an attacker cannot
  // spoof), stored only as a SHA-256 digest so the raw secret never appears
  // in Redis keys or memory-store keys. Fall back to the trusted connection
  // identity (H12: req.ip, not the client-supplied first XFF hop).
  const apiKey = req.headers.get('x-api-key') || '';
  const ip = callerIdentity(req);
  const identifier = apiKey
    ? `key:${createHash('sha256').update(apiKey).digest('hex')}`
    : `ip:${ip}`;
  const key = `rl:${type}:${identifier}`;

  // Try Upstash if configured
  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
    try {
      const { Ratelimit } = await import('@upstash/ratelimit');
      const { Redis } = await import('@upstash/redis');

      const redis = new Redis({
        url: process.env.UPSTASH_REDIS_REST_URL,
        token: process.env.UPSTASH_REDIS_REST_TOKEN,
      });

      const ratelimit = new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(config.limit, `${config.windowMs / 1000} s`),
        prefix: 'arcflare',
      });

      const { success, remaining, reset } = await ratelimit.limit(key);

      if (!success) {
        return {
          allowed: false,
          response: NextResponse.json(
            {
              success: false,
              error: 'Rate limit exceeded. Too many requests.',
              retryAfter: Math.ceil((reset - Date.now()) / 1000),
            },
            {
              status: 429,
              headers: {
                'Retry-After': String(Math.ceil((reset - Date.now()) / 1000)),
                'X-RateLimit-Limit': String(config.limit),
                'X-RateLimit-Remaining': String(remaining),
              },
            }
          ),
        };
      }

      return { allowed: true };
    } catch (err) {
      console.warn('Upstash rate limit error — falling back to memory:', err);
    }
  }

  // Memory fallback
  const allowed = memoryRateLimit(key, config.limit, config.windowMs);

  if (!allowed) {
    return {
      allowed: false,
      response: NextResponse.json(
        { success: false, error: 'Rate limit exceeded. Too many requests.' },
        { status: 429 }
      ),
    };
  }

  return { allowed: true };
}
