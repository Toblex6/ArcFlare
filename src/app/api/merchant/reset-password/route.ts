// src/app/api/merchant/reset-password/route.ts
import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/prisma';
import { checkRateLimit } from '@/lib/ratelimit';
import { findMerchantByEmail, normalizeMerchantEmail } from '@/lib/auth/merchantEmail';

export async function POST(req: NextRequest) {
  try {
    const { allowed, response: limitResponse } = await checkRateLimit(req, 'withdraw');
    if (!allowed) return limitResponse;

    const body = await req.json();
    const { code, newPassword } = body;
    const email = normalizeMerchantEmail(body.email);
    if (!email || !code || !newPassword) {
      return NextResponse.json(
        { success: false, error: 'email, code, and newPassword are required.' },
        { status: 400 }
      );
    }
    if (newPassword.length < 8) {
      return NextResponse.json(
        { success: false, error: 'Password must be at least 8 characters.' },
        { status: 400 }
      );
    }

    const merchant = await findMerchantByEmail((prisma as any).merchant, email);

    // Same code/expiry/match check regardless of which part fails, so a
    // caller can't distinguish "wrong email" from "wrong code" by timing
    // or response shape.
    const valid =
      merchant &&
      merchant.resetCode &&
      merchant.resetCode === code &&
      merchant.resetCodeExpiresAt &&
      merchant.resetCodeExpiresAt > new Date();

    if (!valid) {
      // Brute-force counter (H9): burn the code after 5 failed attempts.
      // Same response either way so a caller can't distinguish "wrong code"
      // from "code nearly right".
      if (merchant) {
        const attempts = (merchant.resetCodeAttempts ?? 0) + 1;
        const burnData: any = { resetCodeAttempts: attempts };
        if (attempts >= 5) {
          burnData.resetCode = null;
          burnData.resetCodeExpiresAt = null;
        }
        await (prisma as any).merchant
          .update({ where: { id: merchant.id }, data: burnData })
          .catch(() => {});
      }
      return NextResponse.json(
        { success: false, error: 'Invalid or expired reset code.' },
        { status: 400 }
      );
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);

    // M18: bumping sessionVersion invalidates every outstanding session
    // token (the middleware rejects tokens whose sessionVersion claim is
    // stale), so a stolen pre-reset cookie dies at the reset boundary.
    await (prisma as any).merchant.update({
      where: { id: merchant.id },
      data: {
        passwordHash,
        resetCode: null,
        resetCodeExpiresAt: null,
        resetCodeAttempts: 0,
        sessionVersion: { increment: 1 },
      },
    });

    return NextResponse.json({
      success: true,
      message: 'Password updated. You can log in with your new password now.',
    });
  } catch (error: any) {
    console.error('Reset password unavailable.');
    return NextResponse.json({ success: false, error: 'Something went wrong.' }, { status: 500 });
  }
}
