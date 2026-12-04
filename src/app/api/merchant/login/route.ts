// src/app/api/merchant/login/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/src/lib/prisma';
import { checkMerchantLoginLimit } from '@/src/lib/ratelimit';
import bcrypt from 'bcryptjs';
import { SignJWT } from 'jose';
import { requireJwtSecret } from '@/src/lib/auth/secrets';
import {
  ensureMerchantMainnetWallet,
} from '@/src/lib/merchant/walletMigration';
import { WALLET_UPGRADED_MESSAGE } from '@/src/lib/wallets/upgradeGuards';
import { issueConsumerOtp, verifyConsumerOtp, normalizeEmail } from '@/lib/auth/consumerOtp';
import { sendConsumerOtpEmail } from '@/lib/email';
import {
  MERCHANT_CHALLENGE_COOKIE, MERCHANT_DEVICE_COOKIE, CHALLENGE_MAX_AGE, DEVICE_MAX_AGE,
  loginCookieOptions, signLoginProof, readLoginProof, proofMatches, isMerchantLoginOrigin,
} from '@/lib/auth/merchantLoginCode';

export async function POST(req: NextRequest) {
  try {
    // Reject cross-origin submissions before issuing any login cookies.
    const origin = req.headers.get('origin');
    if (!isMerchantLoginOrigin(origin, req.url)) return invalidRequest();
    const body = await req.json().catch(() => ({}));
    const action = body?.action ?? 'password';
    if (!['password', 'verify', 'resend'].includes(action)) return invalidRequest();
    const scope = action === 'password' ? 'password' : action === 'verify' ? 'verify' : 'send';
    if (!await checkMerchantLoginLimit(req, scope)) return limited();

    if (action !== 'password') {
      const proof = await readLoginProof(req.cookies.get(MERCHANT_CHALLENGE_COOKIE)?.value, 'challenge');
      if (!proof) return invalidCode();
      const merchant = await (prisma as any).merchant.findUnique({ where: { id: proof.sub } });
      if (!merchant || !merchant.active || !merchant.verified || !proofMatches(proof, merchant)) return invalidCode();
      if (!await checkMerchantLoginLimit(req, scope, merchant.email.toLowerCase())) return limited();
      if (action === 'resend') return await sendChallenge(req, merchant, true);
      const result = await verifyConsumerOtp({
        email: merchant.email, purpose: 'MERCHANT_LOGIN', accountId: merchant.id,
        otpId: proof.otpId, code: typeof body.code === 'string' ? body.code.slice(0, 128) : '',
      });
      if (!result.ok || result.accountId !== merchant.id) return invalidCode();
      // Re-read after claiming the OTP: password reset/deactivation while the
      // email was in flight must not create a new session.
      const current = await (prisma as any).merchant.findUnique({ where: { id: merchant.id } });
      if (!current || !current.active || !current.verified || !proofMatches(proof, current)) return invalidCode();
      const deviceToken = body.rememberDevice !== false ? await signLoginProof(current, 'device') : null;
      const response = await finishLogin(current);
      response.cookies.set(MERCHANT_CHALLENGE_COOKIE, '', { ...loginCookieOptions, maxAge: 0 });
      response.cookies.set(MERCHANT_DEVICE_COOKIE, deviceToken ?? '', {
        ...loginCookieOptions, maxAge: deviceToken ? DEVICE_MAX_AGE : 0,
      });
      return response;
    }

    const email = normalizeEmail(body?.email);
    if (!await checkMerchantLoginLimit(req, 'password', email ?? 'invalid')) return limited();
    if (!email || typeof body.password !== 'string' || !body.password || body.password.length > 1024) return invalidCredentials();
    // Signup historically preserved email casing. Keep exact-address login
    // working for those accounts while sharing one normalized limiter key.
    const merchant = await (prisma as any).merchant.findUnique({ where: { email: body.email.trim() } });
    // Equal bcrypt work for unknown accounts; this is a public dummy hash.
    const valid = await bcrypt.compare(body.password, merchant?.passwordHash ?? '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy');
    if (!merchant || !valid || !merchant.verified || !merchant.active) return invalidCredentials();
    const device = await readLoginProof(req.cookies.get(MERCHANT_DEVICE_COOKIE)?.value, 'device');
    if (proofMatches(device, merchant)) return await finishLogin(merchant);
    return await sendChallenge(req, merchant);
  } catch {
    // ORM/provider exceptions can contain credentials and email bodies.
    return NextResponse.json({ success: false, errorCode: 'LOGIN_UNAVAILABLE', error: 'Unable to sign in right now. Please try again.' }, { status: 503 });
  }
}

function invalidCredentials() {
  return NextResponse.json({ success: false, errorCode: 'INVALID_CREDENTIALS', error: 'Unable to sign in. Check your email and password.' }, { status: 401 });
}
function invalidCode() {
  return NextResponse.json({ success: false, errorCode: 'INVALID_CODE', error: 'Unable to verify your code. Try again or request a new code.' }, { status: 401 });
}
function invalidRequest() {
  return NextResponse.json({ success: false, errorCode: 'INVALID_REQUEST', error: 'Unable to process sign-in. Reload the login page and try again.' }, { status: 403 });
}
function limited() {
  return NextResponse.json({ success: false, errorCode: 'RATE_LIMITED', error: 'Too many requests. Please wait before trying again.' }, { status: 429, headers: { 'Retry-After': '60' } });
}

async function sendChallenge(req: NextRequest, merchant: any, ipAlreadyLimited = false) {
  const account = merchant.email.toLowerCase();
  if ((!ipAlreadyLimited && !await checkMerchantLoginLimit(req, 'send')) ||
    (!ipAlreadyLimited && !await checkMerchantLoginLimit(req, 'send', account)) ||
    !await checkMerchantLoginLimit(req, 'cooldown', account)) return limited();
  // Check signing readiness before creating or sending an unusable challenge.
  requireJwtSecret('MERCHANT_JWT_SECRET');
  let otpId: string | undefined;
  try {
    const issued = await issueConsumerOtp({ email: merchant.email, purpose: 'MERCHANT_LOGIN', accountId: merchant.id });
    otpId = issued.otpId;
    const { code } = issued;
    await sendConsumerOtpEmail(merchant.email, code, 'merchant-login');
  } catch {
    // Delete only this issuance, never a newer concurrent challenge.
    if (otpId) await (prisma as any).consumerEmailOtp.deleteMany({ where: { id: otpId } }).catch(() => {});
    return NextResponse.json({ success: false, errorCode: 'CODE_SEND_FAILED', error: "We couldn't send your code. Please try again." }, { status: 503 });
  }
  const token = await signLoginProof(merchant, 'challenge', otpId);
  const response = NextResponse.json({ success: true, requiresCode: true, resendAfter: 60 });
  response.cookies.set(MERCHANT_CHALLENGE_COOKIE, token, { ...loginCookieOptions, maxAge: CHALLENGE_MAX_AGE });
  return response;
}

async function finishLogin(merchant: any) {
    const t0 = Date.now();
    const steps: Record<string, number> = {};

    // Returning CIRCLE row: mainnet wallet upgrade check (Step E). Own
    // login only — never bulk, never agents. A clean 404 provisions one
    // fresh ARC wallet (locked + idempotent); transient Circle failures
    // never block login (money paths guide a re-login with a friendly
    // error instead). Healthy, id-less, and non-CIRCLE merchants pass
    // through untouched. INTENTIONALLY synchronous (never backgrounded):
    // money paths must observe the post-migration wallet, and deferring it
    // would trade correctness for apparent speed.
    let merchantRow = merchant;
    let migrated = false;
    const tWallet = Date.now();
    if (merchant.walletProvider === 'CIRCLE' && merchant.circleWalletId) {
      try {
        const mig = await ensureMerchantMainnetWallet(merchant.id);
        if (mig.migrated) {
          migrated = true;
          merchantRow = await (prisma as any).merchant
            .findUnique({ where: { id: merchant.id } })
            .catch(() => merchant);
        }
      } catch {
        console.error('[merchant/login] wallet upgrade check failed.');
      }
    }
    steps.walletMs = Date.now() - tWallet;

    // One-time upgrade message: shown once, then cleared (a failed clear
    // only repeats the message next login, never blocks it).
    let walletUpgraded = false;
    if (merchantRow?.migrationNoticePending) {
      walletUpgraded = true;
    }

    // Issue JWT — 7 day expiry. Carries the account's sessionVersion so the
    // middleware can reject sessions issued before a password reset (M18).
    // The one-time notice-clear UPDATE is independent of the JWT payload
    // (which comes from the already-loaded row), so both run concurrently —
    // one fewer sequential DB round trip on the login path.
    const tSign = Date.now();
    const [token] = await Promise.all([
      new SignJWT({
        merchantId: merchant.id,
        email: merchant.email,
        businessName: merchant.businessName,
        sessionVersion: merchant.sessionVersion ?? 0,
      })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt()
        .setExpirationTime('7d')
        .sign(requireJwtSecret('MERCHANT_JWT_SECRET')),
      (merchantRow?.migrationNoticePending
        ? (prisma as any).merchant
            .update({ where: { id: merchantRow.id }, data: { migrationNoticePending: false } })
            .catch(() => null)
        : Promise.resolve(null)),
    ]);
    steps.signMs = Date.now() - tSign;
    steps.totalMs = Date.now() - t0;
    // Durations + non-sensitive shape only (provider, migrated flag). No
    // email, password, token, or wallet address.
    console.log(
      `[merchant/login] totalMs=${steps.totalMs} ` +
        `walletMs=${steps.walletMs} signMs=${steps.signMs} ` +
        `provider=${merchant.walletProvider ?? 'none'} migrated=${migrated}`
    );

    const response = NextResponse.json({
      success: true,
      ...(walletUpgraded ? { walletUpgraded: true, walletUpgradedMessage: WALLET_UPGRADED_MESSAGE } : {}),
      merchant: {
        id: merchantRow.id,
        email: merchantRow.email,
        businessName: merchantRow.businessName,
        walletAddress: merchantRow.walletAddress ?? null,
      },
    });

    // Set HTTP-only cookie
    response.cookies.set('merchant_token', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7, // 7 days
      path: '/',
    });

    return response;
}
