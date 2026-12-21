// src/app/api/merchant/reset-password/route.ts
import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/prisma';
import { checkRateLimit } from '@/lib/ratelimit';
import { findMerchantByEmail, normalizeMerchantEmail } from '@/lib/auth/merchantEmail';
import { verifyVerificationCode } from '@/lib/auth/verificationCodes';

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
    // or response shape. Hashes are compared in constant time.
    const codeMatches = verifyVerificationCode(code, merchant?.resetCode);
    const codeUnexpired = Boolean(
      merchant?.resetCodeExpiresAt &&
      new Date(merchant.resetCodeExpiresAt).getTime() > Date.now()
    );
    const attemptsRemaining = (merchant?.resetCodeAttempts ?? 0) < 5;
    const valid = Boolean(merchant && merchant.resetCode && codeMatches && codeUnexpired && attemptsRemaining);

    if (!valid) {
      // Brute-force counter (H9): atomically increment or burn the code after
      // 5 failed attempts. Conditional updateMany prevents concurrent guesses
      // from racing past the cap. Same response either way so a caller can't
      // distinguish "wrong code" from "code nearly right".
      if (merchant && merchant.resetCode) {
        const inc = await (prisma as any).merchant.updateMany({
          where: {
            id: merchant.id,
            resetCode: merchant.resetCode,
            resetCodeAttempts: { lt: 4 },
          },
          data: { resetCodeAttempts: { increment: 1 } },
        });
        if (inc?.count === 0) {
          await (prisma as any).merchant.updateMany({
            where: {
              id: merchant.id,
              resetCode: merchant.resetCode,
              resetCodeAttempts: { gte: 4 },
            },
            data: {
              resetCodeAttempts: { increment: 1 },
              resetCode: null,
              resetCodeExpiresAt: null,
            },
          }).catch(() => {});
        }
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
    // Atomic conditional consume ensures a code can only succeed once.
    const consumed = await (prisma as any).merchant.updateMany({
      where: {
        id: merchant.id,
        resetCode: merchant.resetCode,
        resetCodeExpiresAt: { gt: new Date() },
        resetCodeAttempts: { lt: 5 },
      },
      data: {
        passwordHash,
        resetCode: null,
        resetCodeExpiresAt: null,
        resetCodeAttempts: 0,
        sessionVersion: { increment: 1 },
      },
    });
    if (consumed?.count !== 1) {
      return NextResponse.json(
        { success: false, error: 'Invalid or expired reset code.' },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Password updated. You can log in with your new password now.',
    });
  } catch (error: any) {
    console.error('Reset password unavailable.');
    return NextResponse.json({ success: false, error: 'Something went wrong.' }, { status: 500 });
  }
}
