'use client';

//src/app/merchant/login/page.tsx

import React, { Suspense, useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';

// src/app/merchant/login/page.tsx
//
// returnTo support: the public-browse login gate (/login?returnTo=… — see
// src/lib/auth/returnTo.ts) forwards here with the original path preserved,
// so signing in lands the user back where the gated action happened.
//
// Build note: useSearchParams() forces client-side rendering of the tree
// below the nearest Suspense boundary during prerender, so the form lives
// in MerchantLoginForm and this page's default export is a thin Suspense
// wrapper (per the useSearchParams docs). The fallback reuses the same
// page chrome so there is no visual flash — only the form card is pending.

function MerchantLoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [form, setForm] = useState({ email: '', password: '' });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requiresCode, setRequiresCode] = useState(false);
  const [code, setCode] = useState('');
  const [rememberDevice, setRememberDevice] = useState(true);
  const [resendAfter, setResendAfter] = useState(0);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!resendAfter) return;
    const timer = window.setTimeout(() => setResendAfter((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [resendAfter]);

  const resend = async () => {
    setLoading(true); setError(null); setNotice('');
    try {
      const res = await fetch('/api/merchant/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'resend' }),
      });
      const data = await res.json();
      if (!data.success) {
        if (res.status === 429) setResendAfter(60);
        throw new Error(data.error);
      }
      setCode(''); setResendAfter(data.resendAfter ?? 60);
      setNotice('A new code is on its way. Use the most recent email.');
    } catch (err: any) { setError(err.message || 'Unable to resend. Please try again.'); }
    finally { setLoading(false); }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const res = await fetch('/api/merchant/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requiresCode ? { action: 'verify', code, rememberDevice } : form),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error);
      if (data.requiresCode) {
        setRequiresCode(true); setForm((value) => ({ ...value, password: '' }));
        setCode(''); setResendAfter(data.resendAfter ?? 60);
        return;
      }
      // Only honour same-origin relative returnTo paths — never redirect
      // off-site.
      const raw = searchParams.get('returnTo') || '';
      const returnTo = raw.startsWith('/') && !raw.startsWith('//') ? raw : '/merchant/dashboard';
      router.push(returnTo);
    } catch (err: any) {
      setError(err.message || 'Login failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main
      style={{
        minHeight: '100vh',
        background: 'var(--background)',
        color: 'var(--text)',
        fontFamily: 'Inter, system-ui, sans-serif',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      {/* Shared header treatment — logo + minimal nav for visual continuity
          with the homepage (trimmed; the form itself stays focused). */}
      <header
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '16px 24px',
        }}
      >
        <Link href="/" style={{ display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none' }}>
          <Image
            src="/arcflare-logo.png"
            alt="FlareHQ"
            width={32}
            height={32}
            style={{ borderRadius: 8 }}
          />
          <span style={{ fontSize: 17, fontWeight: 800, color: 'var(--text)', letterSpacing: '-0.01em' }}>FlareHQ</span>
        </Link>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 20,
          }}
        >
          <Link
            href="/start"
            style={{
              fontSize: 13,
              fontWeight: 600,
              color: 'var(--text-secondary)',
              textDecoration: 'none',
            }}
          >
            Get started
          </Link>
          <Link
            href="/"
            style={{
              fontSize: 13,
              fontWeight: 600,
              color: 'var(--text-secondary)',
              textDecoration: 'none',
            }}
          >
            ← Back to home
          </Link>
        </div>
      </header>

      <div style={{ width: '100%', maxWidth: 420, marginTop: 48 }}>
        <div style={{ textAlign: 'center', marginBottom: 36 }}>
          <h1 style={{ fontSize: 26, fontWeight: 800, color: 'var(--text)', margin: '0 0 8px' }}>
            {requiresCode ? 'Check your email' : 'Merchant Login'}
          </h1>
          <p style={{ color: 'var(--text-secondary)', fontSize: 14, margin: 0 }}>
            {requiresCode ? 'Enter the 6-digit code we emailed you' : 'Sign in to your FlareHQ merchant account.'}
          </p>
        </div>

        <div
          style={{
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: 24,
            padding: 36,
          }}
        >
          {error && (
            <div
              role="alert"
              style={{
                background: 'rgba(239,68,68,0.08)',
                border: '1px solid rgba(239,68,68,0.2)',
                borderRadius: 12,
                padding: '12px 16px',
                marginBottom: 20,
              }}
            >
              <p style={{ color: 'var(--danger)', fontSize: 13, margin: 0 }}>{error}</p>
            </div>
          )}

          <form
            onSubmit={handleSubmit}
            style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
          >
            {requiresCode ? <>
              <p style={{ color: 'var(--text-secondary)', fontSize: 14, margin: 0 }}>Your code expires in 10 minutes. You have 5 attempts.</p>
              <label htmlFor="merchant-login-code" style={{ fontSize: 14 }}>Sign-in code</label>
              <input
                id="merchant-login-code" name="code" type="text" inputMode="numeric"
                autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6}
                value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                required autoFocus aria-describedby="merchant-device-help"
                style={{ width: '100%', boxSizing: 'border-box', background: 'var(--surface-secondary)', border: '1px solid var(--border)', borderRadius: 10, padding: '12px 14px', color: 'var(--text)', fontSize: 24, letterSpacing: 6 }}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14 }}>
                <input type="checkbox" checked={rememberDevice} onChange={(event) => setRememberDevice(event.target.checked)} style={{ width: 16, height: 16, flex: '0 0 16px', margin: 0, padding: 0 }} />
                Remember this device
              </label>
              <p id="merchant-device-help" style={{ fontSize: 12, color: 'var(--text-secondary)', margin: 0 }}>Skip email codes in this browser for 30 days. Turn this off on a shared device.</p>
              <button type="submit" disabled={loading || code.length !== 6} style={{ padding: 14, background: 'var(--primary)', color: 'var(--background)', border: 0, borderRadius: 12, fontWeight: 700, fontSize: 15, cursor: loading ? 'wait' : 'pointer', opacity: loading || code.length !== 6 ? 0.6 : 1 }}>
                {loading ? 'Please wait…' : 'Verify and sign in'}
              </button>
              <button type="button" disabled={loading || resendAfter > 0} onClick={resend} style={{ background: 'none', border: 0, color: 'var(--primary)', padding: 10, fontSize: 14, cursor: 'pointer', opacity: loading || resendAfter > 0 ? 0.6 : 1 }}>
                {resendAfter > 0 ? `Resend code in ${resendAfter}s` : 'Resend code'}
              </button>
              <p role="status" style={{ fontSize: 13, color: 'var(--text-secondary)', margin: 0, minHeight: notice ? undefined : 0 }}>{notice}</p>
              <button type="button" disabled={loading} onClick={() => { setRequiresCode(false); setCode(''); setError(null); setNotice(''); }} style={{ background: 'none', border: 0, color: 'var(--text-secondary)', padding: 10, fontSize: 14, cursor: 'pointer' }}>Back to password login</button>
            </> : <>
            <div>
              <label
                htmlFor="merchant-email"
                style={{
                  display: 'block',
                  color: 'var(--text-secondary)',
                  fontSize: 12,
                  textTransform: 'uppercase',
                  letterSpacing: 0.8,
                  marginBottom: 6,
                }}
              >
                Email Address
              </label>
              <input
                id="merchant-email" autoComplete="username"
                type="email"
                placeholder="you@business.com"
                value={form.email}
                onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                required
                style={{
                  width: '100%',
                  background: 'var(--surface-secondary)',
                  border: '1px solid var(--border)',
                  borderRadius: 10,
                  padding: '12px 14px',
                  color: 'var(--text)',
                  fontSize: 14,
                  outline: 'none',
                  boxSizing: 'border-box',
                }}
              />
            </div>
            <div>
              <label
                htmlFor="merchant-password"
                style={{
                  display: 'block',
                  color: 'var(--text-secondary)',
                  fontSize: 12,
                  textTransform: 'uppercase',
                  letterSpacing: 0.8,
                  marginBottom: 6,
                }}
              >
                Password
              </label>
              <input
                id="merchant-password" autoComplete="current-password"
                type="password"
                placeholder="Your password"
                value={form.password}
                onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                required
                style={{
                  width: '100%',
                  background: 'var(--surface-secondary)',
                  border: '1px solid var(--border)',
                  borderRadius: 10,
                  padding: '12px 14px',
                  color: 'var(--text)',
                  fontSize: 14,
                  outline: 'none',
                  boxSizing: 'border-box',
                }}
              />
            </div>

            <div style={{ textAlign: 'right', marginTop: -6 }}>
              <a
                href="/merchant/forgot-password"
                style={{ color: 'var(--text-secondary)', fontSize: 12, textDecoration: 'none' }}
              >
                Forgot password?
              </a>
            </div>

            <button
              type="submit"
              disabled={loading}
              style={{
                marginTop: 8,
                padding: '14px',
                background: loading ? 'rgba(200,151,90,0.3)' : 'var(--primary)',
                color: loading ? 'rgba(14,11,8,0.5)' : 'var(--background)',
                border: 'none',
                borderRadius: 12,
                fontSize: 15,
                fontWeight: 800,
                cursor: loading ? 'not-allowed' : 'pointer',
                transition: 'all 0.15s',
              }}
            >
              {loading ? 'Signing in...' : 'Sign In →'}
            </button>
            </>}
          </form>

          <p style={{ textAlign: 'center', marginTop: 20, color: 'var(--text-secondary)', fontSize: 13 }}>
            No account yet?{' '}
            <a
              href="/merchant/signup"
              style={{ color: 'var(--primary)', textDecoration: 'none', fontWeight: 600 }}
            >
              Create one free
            </a>
          </p>
        </div>
      </div>
    </main>
  );
}

export default function MerchantLogin() {
  return (
    <Suspense
      fallback={
        <main
          style={{
            minHeight: '100vh',
            background: 'var(--background)',
            color: 'var(--text)',
            fontFamily: 'Inter, system-ui, sans-serif',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
          }}
        >
          <Image
            src="/arcflare-logo.png"
            alt="FlareHQ"
            width={52}
            height={52}
            style={{ borderRadius: 14, objectFit: 'contain', marginBottom: 16 }}
          />
          <p style={{ color: 'var(--primary)', fontFamily: 'monospace', fontSize: 13, letterSpacing: 2, textTransform: 'uppercase', margin: 0 }}>
            Loading sign-in...
          </p>
        </main>
      }
    >
      <MerchantLoginForm />
    </Suspense>
  );
}
