import type { Metadata } from 'next';
import Link from 'next/link';

// Shown (via src/proxy.ts rewrite) for features that are not public yet.
export const metadata: Metadata = {
  title: 'Not available yet | FlareHQ',
  robots: { index: false, follow: false },
};

export default function FeatureUnavailable() {
  return (
    <main style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: 'var(--background)', color: 'var(--text)', padding: 24, textAlign: 'center' }}>
      <h1 style={{ fontSize: 32, fontWeight: 800, margin: '0 0 8px' }}>Not available yet</h1>
      <p style={{ color: 'var(--text-secondary)', margin: '0 0 24px', maxWidth: 440 }}>
        This part of FlareHQ isn’t open yet. Checkout, bridging, protected payments and FlareHQ Jobs are ready to use.
      </p>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', justifyContent: 'center' }}>
        <Link href="/" style={{ background: 'var(--primary)', color: 'var(--background)', borderRadius: 10, padding: '10px 20px', textDecoration: 'none', fontWeight: 700 }}>Home</Link>
        <Link href="/start" style={{ background: 'transparent', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 10, padding: '10px 20px', textDecoration: 'none', fontWeight: 700 }}>Get started</Link>
      </div>
    </main>
  );
}
