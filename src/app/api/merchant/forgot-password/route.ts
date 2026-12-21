// src/app/api/merchant/forgot-password/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { generateVerificationCode, sendPasswordResetEmail } from '@/lib/email';
import { checkRateLimit } from '@/lib/ratelimit';
import { findMerchantByEmail, normalizeMerchantEmail } from '@/lib/auth/merchantEmail';
import { hashVerificationCode } from '@/lib/auth/verificationCodes';

const CODE_TTL_MINUTES = 15;

export async function POST(req: NextRequest) {
  try {
    const { allowed, response: limitResponse } = await checkRateLimit(req, 'withdraw');
    if (!allowed) return limitResponse;

    const email = normalizeMerchantEmail((await req.json()).email);
    if (!email) {
      return NextResponse.json({ success: false, error: 'Email is required.' }, { status: 400 });
    }

    const merchant = await findMerchantByEmail((prisma as any).merchant, email);

    // Always return success, whether or not the email exists — otherwise
    // this endpoint becomes a way to enumerate registered merchant emails.
    if (merchant) {
      const resetCode = generateVerificationCode();
      const resetCodeExpiresAt = new Date(Date.now() + CODE_TTL_MINUTES * 60 * 1000);

      await (prisma as any).merchant.update({
        where: { id: merchant.id },
        data: { resetCode: hashVerificationCode(resetCode), resetCodeExpiresAt, resetCodeAttempts: 0 },
      });

      await sendPasswordResetEmail(email, merchant.businessName, resetCode).catch(() => {
        console.error('[forgot-password] Email send failed.');
      });
    }

    return NextResponse.json({
      success: true,
      message: 'If an account exists for that email, a reset code has been sent.',
    });
  } catch (error: any) {
    console.error('Forgot password unavailable.');
    return NextResponse.json({ success: false, error: 'Something went wrong.' }, { status: 500 });
  }
}
