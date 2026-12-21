// src/app/payroll/page.tsx
// Frontend for Batch Payroll — pay N recipients in one call.

'use client';

import DashboardSidebar from '@/src/components/DashboardSidebar';

import { useRouter } from 'next/navigation';

import React, { useState } from 'react';
import Image from 'next/image';
import { useExplorer } from "@/src/components/NetworkContext";
import { deriveReturnTo, loginRedirectUrl } from "@/lib/auth/returnTo";




interface Recipient {
  recipientSCA: string;
  amount: string;
  label: string;
}

export default function PayrollPage() {
  const _router = useRouter();

  const [activeTab, setActiveTab] = useState<'run' | 'lookup'>('run');

  // Payer fields are display-only: POST /api/payroll/run resolves the real
  // payer from the authenticated session (body values are ignored).
  const [payerSCA, setPayerSCA] = useState('');
  // Server-resolved explorer base (production-safe fallback until
  // /api/network resolves) for tx links.
  const { txUrl: explorerTx } = useExplorer();
  const [payerWalletId, setPayerWalletId] = useState('');
  const [walletBalance, setWalletBalance] = useState<string | null>(null);

  React.useEffect(() => {
    // Auth gate + payer prefill + live balance. The old hardcoded 0x7a8214…
    // prefill was the shared PLATFORM payer wallet — every run against it
    // failed caller-control.
    // Anonymous homepage visitors keep their destination: the login gate
    // returns them here after sign-in.
    const gate = () => _router.replace(loginRedirectUrl(deriveReturnTo('/payroll')));
    fetch('/api/merchant/me')
      .then(async (r) => {
        if (r.status === 401) {
          gate();
          return null;
        }
        return r.json().catch(() => null);
      })
      .then((data) => {
        const addr = data?.merchant?.walletAddress;
        if (addr) setPayerSCA(addr);
      })
      .catch(() => gate());
  }, []);

  React.useEffect(() => {
    if (!payerSCA) return;
    let cancelled = false;
    fetch(`/api/merchant/wallet/balance?address=${payerSCA}`)
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled && d?.success) setWalletBalance(d.balance);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [payerSCA]);

  const [recipients, setRecipients] = useState<Recipient[]>([
    { recipientSCA: '', amount: '', label: '' },
  ]);
  const [running, setRunning] = useState(false);
  const [runResult, setRunResult] = useState<any>(null);
  const [runError, setRunError] = useState<string | null>(null);
  // One idempotency key per logical payroll submission; kept across a
  // transport failure so a manual retry replays the server-side batch
  // instead of double-paying. Cleared once the server answers.
  const idempotencyKeyRef = React.useRef<string | null>(null);

  const [lookupRef, setLookupRef] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupResult, setLookupResult] = useState<any>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [recentBatches, setRecentBatches] = useState<any[]>([]);

  // Load the merchant's recent payroll batches for the lookup tab (newest
  // first) — batch discovery, so a missed ref is no longer lost.
  const fetchRecentBatches = React.useCallback(async () => {
    try {
      const res = await fetch('/api/payroll/run?list=1&limit=10');
      const data = await res.json();
      if (data.success) setRecentBatches(data.batches || []);
    } catch {
      // non-fatal — the tab still works with manual lookup
    }
  }, []);

  React.useEffect(() => {
    if (activeTab === 'lookup') fetchRecentBatches();
  }, [activeTab, fetchRecentBatches]);

  const addRecipient = () =>
    setRecipients([...recipients, { recipientSCA: '', amount: '', label: '' }]);
  const removeRecipient = (i: number) => setRecipients(recipients.filter((_, idx) => idx !== i));
  const updateRecipient = (i: number, field: keyof Recipient, value: string) => {
    const updated = [...recipients];
    updated[i][field] = value;
    setRecipients(updated);
  };

  const totalAmount = recipients.reduce((sum, r) => sum + (parseFloat(r.amount) || 0), 0);

  const runPayroll = async () => {
    setRunning(true);
    setRunError(null);
    setRunResult(null);
    try {
      const validRecipients = recipients.filter((r) => r.recipientSCA && r.amount);
      if (validRecipients.length === 0)
        throw new Error('Add at least one recipient with an address and amount.');

      idempotencyKeyRef.current ??= globalThis.crypto?.randomUUID?.()
        ?? `payroll-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const res = await fetch('/api/payroll/run', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKeyRef.current,
        },
        body: JSON.stringify({ payerSCA, payerWalletId, recipients: validRecipients }),
      });
      const data = await res.json();
      idempotencyKeyRef.current = null;
      if (!data.success) throw new Error(data.error);
      setRunResult(data);
    } catch (e: any) {
      setRunError(e.message);
    } finally {
      setRunning(false);
    }
  };

  const lookupBatch = async () => {
    setLookupLoading(true);
    setLookupError(null);
    setLookupResult(null);
    try {
      const res = await fetch(`/api/payroll/run?batchRef=${lookupRef}`, {
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error);
      setLookupResult(data.batch);
    } catch (e: any) {
      setLookupError(e.message);
    } finally {
      setLookupLoading(false);
    }
  };

  const S = {
    page: {
      display: 'flex',
      minHeight: '100vh',
      background: '#0e0b08',
      fontFamily: 'Inter, system-ui, sans-serif',
      color: '#f0ece6',
    },
    aside: {
      width: 220,
      minHeight: '100vh',
      background: '#1a1410',
      display: 'flex',
      flexDirection: 'column' as const,
      padding: '24px 14px',
      flexShrink: 0,
      position: 'sticky' as const,
      top: 0,
      height: '100vh',
      overflowY: 'auto' as const,
      borderRight: '1px solid #2d2015',
    },
    main: { flex: 1, padding: '32px', overflowX: 'hidden' as const },
    card: {
      background: '#1a1410',
      border: '1px solid #2d2015',
      borderRadius: 16,
      padding: 24,
      marginBottom: 20,
    },
    input: {
      width: '100%',
      padding: '10px 14px',
      background: '#251c12',
      border: '1px solid #3d2e1a',
      borderRadius: 10,
      color: '#f0ece6',
      fontSize: 13,
      fontFamily: 'monospace',
      outline: 'none',
      boxSizing: 'border-box' as const,
    },
    btn: (disabled = false) => ({
      padding: '12px 24px',
      background: disabled ? 'rgba(200,151,90,0.3)' : '#c8975a',
      color: disabled ? 'rgba(14,11,8,0.5)' : '#0e0b08',
      border: 'none',
      borderRadius: 10,
      fontWeight: 700,
      fontSize: 13,
      cursor: disabled ? 'not-allowed' : 'pointer',
    }),
    tab: (active: boolean) => ({
      padding: '8px 16px',
      borderRadius: 8,
      fontSize: 12,
      cursor: 'pointer',
      border: `1px solid ${active ? '#c8975a' : '#2d2015'}`,
      background: active ? 'rgba(200,151,90,0.1)' : 'transparent',
      color: active ? '#c8975a' : '#6b5a45',
      fontWeight: active ? 700 : 400,
    }),
    label: {
      fontSize: 10,
      color: '#6b5a45',
      textTransform: 'uppercase' as const,
      letterSpacing: 1,
      marginBottom: 4,
      display: 'block' as const,
    },
  };

  return (
    <div style={S.page}>
      <DashboardSidebar active="Batch Payroll" />

      <main style={S.main}>
        <div style={{ marginBottom: 28 }}>
          <h1 style={{ fontSize: 22, fontWeight: 700, color: '#f0ece6', margin: '0 0 4px' }}>
            Batch Payroll
          </h1>
          <p style={{ color: '#6b5a45', fontSize: 13, margin: 0 }}>
            One-off batch — pay any number of recipients in a single onchain call. For recurring, use <a href="/scheduled" style={{ color: '#c8975a', textDecoration: 'underline' }}>Scheduled Payroll</a> or <a href="/payroll-chat" style={{ color: '#c8975a', textDecoration: 'underline' }}>Payroll Chat</a>.
          </p>
          {walletBalance !== null && (
            <p style={{ color: walletBalance !== null && parseFloat(walletBalance) > 0 ? '#10b981' : '#f87171', fontSize: 11, margin: '6px 0 0' }}>
              Your wallet ({payerSCA.slice(0, 10)}...{payerSCA.slice(-6)}) balance: {walletBalance} USDC
            </p>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, marginBottom: 24 }}>
          {(['run', 'lookup'] as const).map((t) => (
            <button key={t} style={S.tab(activeTab === t)} onClick={() => setActiveTab(t)}>
              {t === 'run' ? '⚡ Run Payroll' : '🔍 Look Up Batch'}
            </button>
          ))}
        </div>

        {activeTab === 'run' && (
          <div style={S.card}>
            <div
              style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 20 }}
            >
              <div>
                <span style={S.label}>Your Wallet (Payer)</span>
                <input
                  style={{ ...S.input, opacity: 0.85 }}
                  value={payerSCA}
                  readOnly
                  title="Resolved from your merchant session — editing doesn't change who pays"
                />
                <span style={{ fontSize: 10, color: '#6b5a45', marginTop: 4, display: 'block' }}>
                  Resolved from your merchant session — this is who pays. Server ignores manual edits.
                </span>
              </div>
              <div>
                <details style={{ background: 'transparent' }}>
                  <summary style={{ fontSize: 10, color: '#6b5a45', textTransform: 'uppercase', letterSpacing: 1, cursor: 'pointer', listStyle: 'none' as any }}>
                    Advanced: Circle Wallet ID ▸
                  </summary>
                  <span style={{ fontSize: 10, color: '#6b5a45', margin: '4px 0', display: 'block' }}>
                    Leave blank — auto-resolved to your custodial wallet. Only needed for external signing queues.
                  </span>
                  <input
                    style={S.input}
                    value={payerWalletId}
                    onChange={(e) => setPayerWalletId(e.target.value)}
                    placeholder="Auto-resolved — leave blank"
                  />
                </details>
              </div>
            </div>

            <p
              style={{
                color: '#c8975a',
                fontSize: 12,
                fontWeight: 700,
                margin: '0 0 12px',
                textTransform: 'uppercase' as const,
                letterSpacing: 1,
              }}
            >
              Recipients
            </p>

            {recipients.map((r, i) => (
              <div
                key={i}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '2fr 1fr 1fr auto',
                  gap: 8,
                  marginBottom: 8,
                  alignItems: 'center',
                }}
              >
                <input
                  style={S.input}
                  value={r.recipientSCA}
                  onChange={(e) => updateRecipient(i, 'recipientSCA', e.target.value)}
                  placeholder="0xRecipientAddress"
                />
                <input
                  style={S.input}
                  value={r.amount}
                  onChange={(e) => updateRecipient(i, 'amount', e.target.value)}
                  placeholder="Amount USDC"
                />
                <input
                  style={S.input}
                  value={r.label}
                  onChange={(e) => updateRecipient(i, 'label', e.target.value)}
                  placeholder="Label (optional, e.g. EMP-001)"
                />
                <button
                  onClick={() => removeRecipient(i)}
                  style={{
                    background: 'rgba(239,68,68,0.1)',
                    border: '1px solid rgba(239,68,68,0.3)',
                    borderRadius: 8,
                    color: '#f87171',
                    padding: '10px 12px',
                    cursor: 'pointer',
                    fontSize: 12,
                  }}
                >
                  ✕
                </button>
              </div>
            ))}

            <button
              onClick={addRecipient}
              style={{
                marginTop: 8,
                marginBottom: 20,
                padding: '8px 16px',
                background: 'transparent',
                border: '1px dashed #3d2e1a',
                borderRadius: 8,
                color: '#6b5a45',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              + Add Recipient
            </button>

            <div
              style={{
                background: 'rgba(200,151,90,0.06)',
                border: '1px solid rgba(200,151,90,0.2)',
                borderRadius: 10,
                padding: '12px 16px',
                marginBottom: 16,
                display: 'flex',
                justifyContent: 'space-between',
              }}
            >
              <span style={{ color: '#8a7560', fontSize: 13 }}>Total Payroll</span>
              <span style={{ color: '#c8975a', fontWeight: 700, fontFamily: 'monospace' }}>
                {totalAmount.toFixed(6)} USDC —{' '}
                {recipients.filter((r) => r.recipientSCA && r.amount).length} recipients
              </span>
            </div>

            <button style={S.btn(running)} disabled={running} onClick={runPayroll}>
              {running ? 'Processing payroll onchain...' : '⚡ Run Payroll'}
            </button>

            {runError && (
              <p style={{ color: '#f87171', fontSize: 12, marginTop: 10 }}>❌ {runError}</p>
            )}

            {runResult && (
              <div
                style={{
                  marginTop: 16,
                  background: 'rgba(16,185,129,0.06)',
                  border: '1px solid rgba(16,185,129,0.2)',
                  borderRadius: 14,
                  padding: 20,
                }}
              >
                <p style={{ color: '#10b981', fontWeight: 700, fontSize: 14, margin: '0 0 4px' }}>
                  {runResult.status}
                </p>
                {runResult.batchRef && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      background: '#251c12',
                      border: '1px solid #3d2e1a',
                      borderRadius: 8,
                      padding: '8px 12px',
                      margin: '8px 0 12px',
                      flexWrap: 'wrap' as const,
                    }}
                  >
                    <span style={{ color: '#8a7560', fontSize: 11 }}>Batch Reference (keep this to look it up later):</span>
                    <code style={{ color: '#c8975a', fontFamily: 'monospace', fontSize: 12 }}>{runResult.batchRef}</code>
                    <button
                      onClick={() => navigator.clipboard?.writeText(runResult.batchRef)}
                      style={{ background: 'transparent', border: '1px solid #3d2e1a', borderRadius: 6, color: '#c8975a', fontSize: 10, cursor: 'pointer', padding: '3px 8px' }}
                    >
                      Copy
                    </button>
                  </div>
                )}
                <p style={{ color: '#f0ece6', fontSize: 12, margin: '0 0 14px' }}>
                  {runResult.message}
                </p>
                {runResult.results.map((r: any, i: number) => (
                  <div
                    key={i}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      padding: '8px 0',
                      borderBottom: '1px solid #2d2015',
                    }}
                  >
                    <span style={{ color: '#f0ece6', fontSize: 11, fontFamily: 'monospace' }}>
                      {r.recipientSCA.slice(0, 10)}... {r.label ? `(${r.label})` : ''}
                    </span>
                    <span
                      style={{
                        color: r.status === 'SUCCESS' ? '#10b981' : '#f87171',
                        fontSize: 11,
                        fontWeight: 700,
                      }}
                    >
                      {r.status === 'SUCCESS' ? `✅ ${r.amount} USDC` : '❌ Failed'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'lookup' && (
          <>
            <div style={S.card}>
              <h3 style={{ fontSize: 14, fontWeight: 700, color: '#f0ece6', margin: '0 0 16px' }}>
                Look Up Payroll Batch
              </h3>
              <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
                <input
                  style={{ ...S.input, flex: 1 }}
                  value={lookupRef}
                  onChange={(e) => setLookupRef(e.target.value)}
                  placeholder="payroll_xxx"
                />
                <button style={S.btn(lookupLoading)} disabled={lookupLoading} onClick={lookupBatch}>
                  {lookupLoading ? 'Loading...' : 'Look Up'}
                </button>
              </div>
              {lookupError && <p style={{ color: '#f87171', fontSize: 12 }}>❌ {lookupError}</p>}
              {lookupResult && (
                <div style={{ background: '#251c12', borderRadius: 10, padding: 16, border: '1px solid #2d2015' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12 }}>
                    <div><span style={{ color: '#6b5a45', fontSize: 10 }}>Reference</span><p style={{ color: '#c8975a', fontFamily: 'monospace', fontSize: 12, margin: 0 }}>{lookupResult.batchRef}</p></div>
                    <div><span style={{ color: '#6b5a45', fontSize: 10 }}>Status</span><p style={{ color: lookupResult.status === 'COMPLETED' ? '#10b981' : '#c8975a', fontSize: 12, margin: 0 }}>{lookupResult.status}</p></div>
                    <div><span style={{ color: '#6b5a45', fontSize: 10 }}>Total</span><p style={{ color: '#f0ece6', fontSize: 12, margin: 0 }}>{lookupResult.totalAmount} USDC</p></div>
                    <div><span style={{ color: '#6b5a45', fontSize: 10 }}>Recipients</span><p style={{ color: '#f0ece6', fontSize: 12, margin: 0 }}>{lookupResult.successCount ?? 0} / {lookupResult.recipientCount} succeeded</p></div>
                  </div>
                  {Array.isArray(lookupResult.results) && lookupResult.results.map((r: any, i: number) => (
                    <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 0', borderBottom: '1px solid #2d2015', fontSize: 11 }}>
                      <span style={{ fontFamily: 'monospace', color: '#f0ece6' }}>{r.recipientSCA?.slice(0, 10)}...{r.recipientSCA?.slice(-4)} — {r.amount} USDC</span>
                      <span style={{ color: r.status === 'SUCCESS' ? '#10b981' : r.status === 'PENDING_SIGNATURE' ? '#c8975a' : '#f87171' }}>{r.status}</span>
                      {r.txHash && <a href={`${explorerTx(r.txHash)}`} target="_blank" rel="noopener noreferrer" style={{ color: '#c8975a' }}>View ↗</a>}
                      {r.requestId && !r.txHash && <span style={{ color: '#6b5a45' }}>Req {String(r.requestId).slice(0, 8)}</span>}
                    </div>
                  ))}
                  <details style={{ marginTop: 12 }}><summary style={{ color: '#6b5a45', fontSize: 11, cursor: 'pointer' }}>Developer JSON</summary><pre style={{ color: '#f0ece6', fontSize: 10, fontFamily: 'monospace', whiteSpace: 'pre-wrap', marginTop: 8 }}>{JSON.stringify(lookupResult, null, 2)}</pre></details>
                </div>
              )}
            </div>

            {/* Recent batches — the run response is the only place batchRef
                used to appear; miss it and the ref was unrecoverable. */}
            <div style={S.card}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <h3 style={{ fontSize: 14, fontWeight: 700, color: '#f0ece6', margin: 0 }}>Recent Batches</h3>
                <button
                  onClick={() => fetchRecentBatches()}
                  style={{ background: 'transparent', border: '1px solid #3d2e1a', borderRadius: 8, color: '#c8975a', fontSize: 11, cursor: 'pointer', padding: '5px 12px' }}
                >
                  ↻ Refresh
                </button>
              </div>
              {recentBatches.length === 0 ? (
                <p style={{ color: '#6b5a45', fontSize: 12, margin: 0 }}>
                  No payroll batches yet — run one from the Run Payroll tab.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 8 }}>
                  {recentBatches.map((b: any) => (
                    <button
                      key={b.batchRef}
                      onClick={() => {
                        setLookupRef(b.batchRef);
                        lookupBatch();
                      }}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1.4fr 1fr 1fr auto',
                        gap: 10,
                        alignItems: 'center',
                        textAlign: 'left' as const,
                        background: '#251c12',
                        border: '1px solid #3d2e1a',
                        borderRadius: 10,
                        padding: '10px 14px',
                        cursor: 'pointer',
                        width: '100%',
                      }}
                    >
                      <code style={{ color: '#c8975a', fontFamily: 'monospace', fontSize: 11 }}>{b.batchRef}</code>
                      <span style={{ color: b.status === 'COMPLETED' ? '#10b981' : b.status === 'FAILED' ? '#f87171' : '#c8975a', fontSize: 11 }}>
                        {b.status}
                      </span>
                      <span style={{ color: '#f0ece6', fontSize: 11, fontFamily: 'monospace' }}>
                        {b.totalAmount} USDC · {b.recipientCount} rcpt
                      </span>
                      <span style={{ color: '#6b5a45', fontSize: 10 }}>
                        {new Date(b.createdAt).toLocaleString()}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
