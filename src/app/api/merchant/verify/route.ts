// src/app/api/merchant/verify/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/src/lib/prisma';
import { checkRateLimit, checkMerchantLoginLimit } from '@/src/lib/ratelimit';
import { randomBytes } from 'crypto';
import { createAccountWallet } from '@/src/lib/circle/client';
import { findMerchantByEmail, normalizeMerchantEmail } from '@/lib/auth/merchantEmail';
import { verifyVerificationCode } from '@/lib/auth/verificationCodes';

function generateApiKey(): string {
  return `arc_live_${randomBytes(24).toString('hex')}`;
}

export async function POST(req: NextRequest) {
  try {
    const { allowed, response: limitResponse } = await checkRateLimit(req, 'default');
    if (!allowed) return limitResponse;

    const body = await req.json().catch(() => ({}));
    const email = normalizeMerchantEmail(body.email);
    const code = body.code == null ? '' : String(body.code).trim();

    if (!email || !code) {
      return NextResponse.json(
        { success: false, error: 'email and code are required.' },
        { status: 400 }
      );
    }

    // Per-IP and per-account verification caps: the 6-digit code is short-lived
    // and can only be tried 5 times per account per window.
    if (
      !await checkMerchantLoginLimit(req, 'verification') ||
      !await checkMerchantLoginLimit(req, 'verification', email)
    ) {
      return NextResponse.json(
        { success: false, error: 'Too many verification attempts. Try again later.' },
        { status: 429 }
      );
    }

    const invalidResponse = () => NextResponse.json(
      { success: false, error: 'Invalid or expired verification code.' },
      { status: 400 }
    );

    const merchant = await findMerchantByEmail((prisma as any).merchant, email);
    // Same response for unknown email, already verified account, wrong code,
    // and expired code — no account-existence or verification-state oracle.
    if (!merchant || merchant.verified) {
      verifyVerificationCode(code, null);
      return invalidResponse();
    }

    const codeMatches = verifyVerificationCode(code, merchant.verificationCode);
    const codeUnexpired = Boolean(
      merchant.verificationCodeExpiresAt &&
      new Date(merchant.verificationCodeExpiresAt).getTime() > Date.now()
    );
    if (!codeMatches || !codeUnexpired) {
      return invalidResponse();
    }

    const apiKey = generateApiKey();

    // Provision the payout wallet now — only for merchants who chose Circle-managed.
    // EXTERNAL merchants already have their walletAddress set at signup, nothing to do.
    let walletUpdate: { walletAddress?: string; circleWalletId?: string } = {};
    if (merchant.walletProvider === 'CIRCLE') {
      try {
        const wallet = await createAccountWallet(merchant.businessName);
        walletUpdate = { walletAddress: wallet.address, circleWalletId: wallet.walletId };
      } catch (walletErr: any) {
        console.error('Merchant wallet provisioning failed:', walletErr);
        return NextResponse.json(
          { success: false, error: 'Verification succeeded but wallet setup failed. Please contact support.' },
          { status: 500 }
        );
      }
    }

    const updated = await (prisma as any).merchant.update({
      where: { id: merchant.id },
      data: {
        verified: true,
        apiKey,
        verificationCode: null,
        verificationCodeExpiresAt: null,
        ...walletUpdate,
      },
    });

    return NextResponse.json({
      success: true,
      message: 'Account verified successfully.',
      merchant: {
        id: updated.id,
        email: updated.email,
        businessName: updated.businessName,
        walletProvider: updated.walletProvider,
        walletAddress: updated.walletAddress,
        createdAt: updated.createdAt,
      },
      apiKey,
      warning: 'Save your API key now. It will not be shown again.',
    });
  } catch (error: any) {
    console.error('Merchant verify error:', error);
    return NextResponse.json({ success: false, error: 'Internal server error.' }, { status: 500 });
  }
}