import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import { loadTypescript } from './fixtures/load-typescript.mjs';

const helpers = loadTypescript('src/lib/auth/merchantEmail.ts', {});
const verificationCodes = loadTypescript('src/lib/auth/verificationCodes.ts', { 'node:crypto': crypto });
test('normalizes new merchant emails and rejects invalid input', () => {
  assert.equal(helpers.normalizeMerchantEmail('  Mixed.Name@Example.Test '), 'mixed.name@example.test');
  for (const input of [null, {}, '', 'bad', 'a@b', 'a b@example.test']) assert.equal(helpers.normalizeMerchantEmail(input), null);
});
test('legacy mixed-case lookup uses insensitive equality and refuses ambiguous rows', async () => {
  let query;
  const row = { id: 'legacy', email: 'Mixed.Name@Example.Test' };
  assert.equal(await helpers.findMerchantByEmail({ findMany: async args => { query = args; return [row]; } }, 'mixed.name@example.test'), row);
  assert.deepEqual(query, { where: { email: { equals: 'mixed.name@example.test', mode: 'insensitive' } }, take: 2 });
  await assert.rejects(helpers.findMerchantByEmail({ findMany: async () => [row, { id: 'other' }] }, 'mixed.name@example.test'), /Ambiguous/);
});
test('signup persists lowercase email and finds legacy rows without creating duplicates', async () => {
  for (const legacy of [false, true]) {
    let saved, created = 0;
    const merchant = { findMany: async () => legacy ? [{ id: 'existing', verified: true }] : [],
      create: async ({ data }) => { created++; saved = data; return { email: data.email }; } };
    const { POST } = loadTypescript('src/app/api/merchant/signup/route.ts', {
      'next/server': { NextResponse: { json: (body, init) => ({ body, status: init?.status ?? 200 }) } },
      '@/src/lib/prisma': { prisma: { merchant } }, '@/src/lib/ratelimit': { checkRateLimit: async () => ({ allowed: true }) },
      '@/src/lib/email': { generateVerificationCode: () => 'synthetic', sendVerificationEmail: async () => {} },
      bcryptjs: { default: { hash: async () => 'synthetic' } }, viem: {}, '@/lib/auth/merchantEmail': helpers,
      '@/lib/auth/verificationCodes': verificationCodes,
    }, { console: { error: () => {} } });
    const result = await POST({ json: async () => ({ email: 'Mixed.Name@Example.Test', businessName: 'Example', password: 'synthetic-password' }) });
    assert.equal(result.status, 200); assert.equal(result.body.success, true); assert.equal(created, legacy ? 0 : 1);
    assert.ok(!('error' in result.body), 'verified-email response must not disclose existence');
    if (!legacy) assert.equal(saved.email, 'mixed.name@example.test');
  }
});
