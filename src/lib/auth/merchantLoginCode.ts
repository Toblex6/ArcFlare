import { SignJWT, jwtVerify } from 'jose';
import { requireJwtSecret } from '@/lib/auth/secrets';
import { getPublicOrigin } from '@/lib/publicOrigin';

export const MERCHANT_CHALLENGE_COOKIE = 'merchant_login_challenge';
export const MERCHANT_DEVICE_COOKIE = 'merchant_trusted_device';
export const DEVICE_MAX_AGE = 30 * 24 * 60 * 60;
export const CHALLENGE_MAX_AGE = 10 * 60;
export const loginCookieOptions = { httpOnly: true, secure: true, sameSite: 'lax' as const, path: '/' };

type Merchant = { id: string; sessionVersion?: number | null };
type LoginProof = { sub: string; sessionVersion: number; otpId?: string };

// A reverse proxy can leave req.url pointing at the internal listener. Accept
// the canonical public origin too, never caller-supplied forwarded-host values.
export function isMerchantLoginOrigin(origin: string | null, requestUrl: string,
  env: Record<string, string | undefined> = process.env): boolean {
  if (!origin) return true;
  if (origin === new URL(requestUrl).origin) return true;
  return env.NODE_ENV === 'production' && origin === new URL(getPublicOrigin(env)).origin;
}

// Distinct audiences and a subject (never merchantId) keep these proofs from
// being usable as merchant_token sessions, even with the same signing key.
export async function signLoginProof(merchant: Merchant, kind: 'challenge' | 'device', otpId?: string) {
  return new SignJWT({ sessionVersion: merchant.sessionVersion ?? 0, ...(otpId ? { otpId } : {}) })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(merchant.id)
    .setAudience(`merchant-login-${kind}`)
    .setIssuedAt()
    .setExpirationTime(kind === 'device' ? '30d' : '10m')
    .sign(requireJwtSecret('MERCHANT_JWT_SECRET'));
}

export async function readLoginProof(token: string | undefined, kind: 'challenge' | 'device'): Promise<LoginProof | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, requireJwtSecret('MERCHANT_JWT_SECRET'), {
      algorithms: ['HS256'], audience: `merchant-login-${kind}`,
      requiredClaims: ['sub', 'exp', 'iat'],
    });
    if (typeof payload.sub !== 'string' || !Number.isInteger(payload.sessionVersion) ||
      (kind === 'challenge' && typeof payload.otpId !== 'string')) return null;
    return payload as LoginProof;
  } catch { return null; }
}

export function proofMatches(proof: LoginProof | null, merchant: Merchant): boolean {
  return !!proof && proof.sub === merchant.id && proof.sessionVersion === (merchant.sessionVersion ?? 0);
}
