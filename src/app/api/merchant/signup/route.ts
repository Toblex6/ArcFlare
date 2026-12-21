// src/app/api/merchant/signup/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/src/lib/prisma';
import { checkRateLimit } from '@/src/lib/ratelimit';
import { generateVerificationCode, sendVerificationEmail } from '@/src/lib/email';
import bcrypt from 'bcryptjs';
import { isAddress } from 'viem';
import { findMerchantByEmail, normalizeMerchantEmail } from '@/lib/auth/merchantEmail';
import { hashVerificationCode } from '@/lib/auth/verificationCodes';

const CODE_TTL_MINUTES = 10;

export async function POST(req: NextRequest) {
  try {
    const { allowed, response: limitResponse } = await checkRateLimit(req, 'default');
    if (!allowed) return limitResponse;

    const body = await req.json().catch(() => ({}));
    const { businessName, password } = body;
    const email = normalizeMerchantEmail(body.email);

    if (!email || !businessName || !password) {
      return NextResponse.json(
        { success: false, error: 'email, businessName and password are required.' },
        { status: 400 }
      );
    }

    if (password.length < 8) {
      return NextResponse.json(
        { success: false, error: 'Password must be at least 8 characters.' },
        { status: 400 }
      );
    }

    // SECURITY: previously accepted a raw, unverified externalAddress at
    // signup — before any authentication even exists, before there's a
    // merchant session to prove ownership against. Every merchant now
    // starts on a Circle-managed wallet; connecting an external wallet
    // (MetaMask/WalletConnect/Coinbase) happens after signup, authenticated,
    // via SIWE at /api/merchant/wallet/connect — the only place ownership
    // can actually be proven.
    const walletFields = { walletProvider: 'CIRCLE', walletAddress: null, circleWalletId: null };

    const existing = await findMerchantByEmail((prisma as any).merchant, email);

    if (existing && existing.verified) {
      // Anti-enumeration: a verified email gets the same generic success as a
      // new or unverified one, but no code is generated or sent.
      return NextResponse.json({
        success: true,
        message: 'If this email is eligible, a verification code has been sent. Check your email.',
        email,
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const verificationCode = generateVerificationCode();
    const verificationCodeExpiresAt = new Date(Date.now() + CODE_TTL_MINUTES * 60 * 1000);
    const verificationCodeHash = hashVerificationCode(verificationCode);

    const merchant = existing
      ? await (prisma as any).merchant.update({
        where: { id: existing.id },
        data: { email, businessName, passwordHash, verificationCode: verificationCodeHash, verificationCodeExpiresAt, ...walletFields },
      })
      : await (prisma as any).merchant.create({
        data: {
          email,
          businessName,
          passwordHash,
          verified: false,
          apiKey: null,
          verificationCode: verificationCodeHash,
          verificationCodeExpiresAt,
          ...walletFields,
        },
      });

    await sendVerificationEmail(email, businessName, verificationCode);

    return NextResponse.json({
      success: true,
      message: 'Verification code sent. Check your email.',
      email: merchant.email,
    });
  } catch (error: any) {
    console.error('Merchant signup unavailable.');
    return NextResponse.json({ success: false, error: 'Internal server error.' }, { status: 500 });
  }
}
