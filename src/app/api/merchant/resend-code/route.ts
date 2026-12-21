// src/app/api/merchant/resend-code/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/src/lib/prisma';
import { checkRateLimit, checkMerchantLoginLimit } from '@/src/lib/ratelimit';
import { generateVerificationCode, sendVerificationEmail } from '@/src/lib/email';
import { findMerchantByEmail, normalizeMerchantEmail } from '@/lib/auth/merchantEmail';
import { hashVerificationCode } from '@/lib/auth/verificationCodes';

const CODE_TTL_MINUTES = 10;

export async function POST(req: NextRequest) {
  try {
    const { allowed, response: limitResponse } = await checkRateLimit(req, 'default');
    if (!allowed) return limitResponse;

    const body = await req.json().catch(() => ({}));
    const email = normalizeMerchantEmail(body.email);
    if (!email) {
      return NextResponse.json({ success: false, error: 'email is required.' }, { status: 400 });
    }

    const genericResponse = () => NextResponse.json({
      success: true,
      message: 'If this account still needs verification, a new code has been sent.',
    });

    // Per-account send throttling mirrors login-code delivery.
    if (
      !await checkMerchantLoginLimit(req, 'send', email) ||
      !await checkMerchantLoginLimit(req, 'cooldown', email)
    ) {
      return NextResponse.json(
        { success: false, error: 'Too many code requests. Try again later.' },
        { status: 429 }
      );
    }

    const merchant = await findMerchantByEmail((prisma as any).merchant, email);
    // Unknown and already-verified emails receive the same response, and no
    // email is sent — no account-existence or verification-state oracle.
    if (!merchant || merchant.verified) {
      return genericResponse();
    }

    const verificationCode = generateVerificationCode();
    const verificationCodeExpiresAt = new Date(Date.now() + CODE_TTL_MINUTES * 60 * 1000);

    await (prisma as any).merchant.update({
      where: { id: merchant.id },
      data: {
        verificationCode: hashVerificationCode(verificationCode),
        verificationCodeExpiresAt,
      },
    });

    await sendVerificationEmail(email, merchant.businessName, verificationCode);

    return genericResponse();
  } catch (error: any) {
    console.error('Merchant resend-code error:', error);
    return NextResponse.json({ success: false, error: 'Internal server error.' }, { status: 500 });
  }
}
