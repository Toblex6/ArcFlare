// src/lib/auth/verificationCodes.ts
//
// Email verification / password-reset codes are stored as SHA-256 digests and
// compared in constant time. The raw 6-digit code only exists in the email
// body and in the caller's request — never in the database.
//
// A digest is stored with the "sha256:" prefix so legacy plaintext values are
// rejected instead of silently accepted. Users holding pre-migration codes can
// request a fresh one through the existing resend/forgot-password flows.

import { createHash, timingSafeEqual } from 'node:crypto';

const DIGEST_PREFIX = 'sha256:';
const DUMMY_DIGEST = Buffer.alloc(32);

function digestCode(code: unknown): Buffer {
  return createHash('sha256').update(String(code ?? '').trim()).digest();
}

export function hashVerificationCode(code: unknown): string {
  return `${DIGEST_PREFIX}${digestCode(code).toString('hex')}`;
}

export function verifyVerificationCode(code: unknown, stored: unknown): boolean {
  const candidate = digestCode(code);
  if (typeof stored !== 'string' || !stored.startsWith(DIGEST_PREFIX)) {
    timingSafeEqual(candidate, DUMMY_DIGEST);
    return false;
  }
  const expectedHex = stored.slice(DIGEST_PREFIX.length);
  if (!/^[0-9a-f]{64}$/i.test(expectedHex)) {
    timingSafeEqual(candidate, DUMMY_DIGEST);
    return false;
  }
  return timingSafeEqual(candidate, Buffer.from(expectedHex, 'hex'));
}
