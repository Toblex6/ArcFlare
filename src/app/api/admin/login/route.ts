// src/app/api/admin/login/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { issueAdminToken } from '@/src/lib/middleware/withAdminAuth';
import { checkRateLimit, checkMerchantLoginLimit } from '@/src/lib/ratelimit';
import { timingSafeEqual, createHash } from 'crypto';

export async function POST(req: NextRequest) {
    try {
        // M8: strict rate-limit tier on this privileged route (5/min).
        const { allowed, response: limitResponse } = await checkRateLimit(req, 'keys');
        if (!allowed) return limitResponse;

        const { email, password } = await req.json().catch(() => ({}));

        // Per-account lockout in addition to the per-IP keys-tier limit: an
        // attacker rotating source addresses still gets only 5 attempts per
        // admin account per 15-minute window.
        const adminAccount = String(email ?? '').trim().toLowerCase() || 'missing';
        if (!(await checkMerchantLoginLimit(req, 'admin', adminAccount))) {
            return NextResponse.json(
                { success: false, error: 'Too many login attempts. Try again later.' },
                { status: 429 }
            );
        }

        const adminEmail = process.env.ADMIN_EMAIL;
        const adminPassword = process.env.ADMIN_PASSWORD;

        if (!adminEmail || !adminPassword) {
            return NextResponse.json(
                { success: false, error: 'Admin login is not configured.' },
                { status: 500 }
            );
        }

        // M8: constant-time comparison — hash both sides to a fixed length
        // first (timingSafeEqual throws on length mismatch), then compare.
        // A plaintext !== would leak credential-prefix timing.
        const emailDigest = createHash('sha256').update(String(email ?? '')).digest();
        const expectedEmailDigest = createHash('sha256').update(adminEmail).digest();
        const passDigest = createHash('sha256').update(String(password ?? '')).digest();
        const expectedPassDigest = createHash('sha256').update(adminPassword).digest();
        const emailOk = timingSafeEqual(emailDigest, expectedEmailDigest);
        const passOk = timingSafeEqual(passDigest, expectedPassDigest);
        if (!emailOk || !passOk) {
            return NextResponse.json(
                { success: false, error: 'Invalid credentials.' },
                { status: 401 }
            );
        }

        const token = await issueAdminToken();
        const response = NextResponse.json({ success: true });
        response.cookies.set('admin_token', token, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            maxAge: 60 * 60 * 12, // 12h — this is a privileged session, kept short
            path: '/',
        });
        return response;
    } catch (error: any) {
        // Unexpected failure (not a bad-credential 401 — that returns above).
        // Log the cause server-side; the client still gets a generic message
        // and no credential material is ever logged.
        console.error('[admin/login] unexpected failure:', error?.message ?? error);
        return NextResponse.json({ success: false, error: 'Login failed.' }, { status: 500 });
    }
}

export async function DELETE() {
    const response = NextResponse.json({ success: true });
    response.cookies.delete('admin_token');
    return response;
}