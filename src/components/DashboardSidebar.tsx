// src/components/DashboardSidebar.tsx
// One sidebar, used everywhere. Fully self-contained: fetches its own
// merchant info, manages its own mobile open/close state, and renders its
// own hamburger toggle on small screens. Every dashboard-adjacent page
// should render <DashboardSidebar active="X" /> and nothing else for its
// nav — no per-page copies, no drift.
'use client';

import { useNetwork } from "@/src/components/NetworkContext";
import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useState, type JSX } from 'react';
import { useRouter } from 'next/navigation';
import { isHrefHidden } from '@/lib/config/publicFeatures';

interface NavItem {
    label: string;
    href: string;
    disabled?: boolean;
    disabledReason?: string;
    external?: boolean;
}

interface NavSection {
    group: string;
    items: NavItem[];
}

const BASE_SECTIONS: NavSection[] = [
    {
        group: 'OVERVIEW',
        items: [
            { label: 'Dashboard', href: '/merchant/dashboard' },
            { label: 'Analytics', href: '/analytics' },
            // No separate Homepage item: the FlareHQ logo above links to "/",
            // so a second home link would be a duplicate nav entry.
        ],
    },
    {
        group: 'PAYMENTS',
        items: [
            { label: 'Transactions', href: '/transactions' },
            { label: 'Payment Protection', href: '/escrow' },
            { label: 'Nanopayments', href: '/nano' },
            // Streams is intentionally NOT navigable. /streams, its API routes
            // and the deployed ArcFlareStream contract still exist; only the
            // nav entry is removed. Do not re-add it without a product call.
        ],
    },
    {
        group: 'WORK',
        items: [
            { label: 'Jobs', href: '/flarehq-jobs' },
        ],
    },
    {
        group: 'PAYROLL',
        items: [
            { label: 'Batch Payroll', href: '/payroll' },
            { label: 'Payroll Chat', href: '/payroll-chat' },
            { label: 'Scheduled Payroll', href: '/scheduled' },
        ],
    },
    {
        group: 'AI & AGENTS',
        items: [
            { label: 'Marketplace', href: '/marketplace' },
            { label: 'Agent Brain', href: '/agent-brain' },
            { label: 'Agents', href: '/agents' },
            { label: 'AI Assistant', href: '/merchant/assistant' },
        ],
    },

];

// Hidden features (src/lib/config/publicFeatures.ts) drop out of the nav, and
// a group with nothing left drops out with them.
function visibleSections(sections: NavSection[]): NavSection[] {
    return sections
        .map((section) => ({ ...section, items: section.items.filter((item) => item.external || !isHrefHidden(item.href)) }))
        .filter((section) => section.items.length > 0);
}

const ICONS: Record<string, JSX.Element> = {
    Dashboard: <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></svg>,
    Analytics: <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M3 3v18h18" /><path d="M7 16l4-6 4 3 5-8" /></svg>,
    Transactions: <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></svg>,
    'Payment Protection': <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M12 2l8 4v6c0 5-3.5 9-8 10-4.5-1-8-5-8-10V6l8-4z" /><path d="M9 12l2 2 4-4" /></svg>,
    Nanopayments: <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" /><path d="M8 12h8" /><path d="M12 8v8" /></svg>,
    Marketplace: <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M3 9l1.5-5h15L21 9" /><path d="M3 9h18v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9z" /><path d="M9 13a3 3 0 0 0 6 0" /></svg>,
    'Agent Brain': <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" /><path d="M12 8v8M8 12h8" /></svg>,
    Agents: <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /><line x1="12" y1="11" x2="12" y2="15" /></svg>,
    Jobs: <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><rect x="3" y="7" width="18" height="14" rx="2" /><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" /></svg>,
    'AI Assistant': <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>,
    'Agent Wallets': <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" /><circle cx="7" cy="15" r="1.5" /></svg>,
    'Get Test Tokens': <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" /><circle cx="12" cy="12" r="4" /></svg>,
    'Batch Payroll': <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></svg>,
    'Payroll Chat': <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>,
    'Scheduled Payroll': <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="18" rx="2" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></svg>,
};

export default function DashboardSidebar({ active }: { active: string }) {
    const router = useRouter();
    const [isMobile, setIsMobile] = useState(false);
    const [open, setOpen] = useState(false);
    const [collapsed, setCollapsed] = useState(false);
    const compact = !isMobile && collapsed;
    const [merchant, setMerchant] = useState<{ businessName: string; email: string } | null>(null);
    const [incomingCount, setIncomingCount] = useState(0);
    // Keep the faucet testnet-only; no network-mode badge in the sidebar.
    const { isTestnet: IS_TESTNET } = useNetwork();
    const PUBLIC_SECTIONS = visibleSections(BASE_SECTIONS);
    const SECTIONS: NavSection[] = IS_TESTNET
        ? [
            PUBLIC_SECTIONS[0]!,
            { group: 'FAUCET', items: [{ label: 'Get Test Tokens', href: 'https://faucet.circle.com/', external: true }] },
            ...PUBLIC_SECTIONS.slice(1),
        ]
        : PUBLIC_SECTIONS;

    useEffect(() => {
        try { setCollapsed(localStorage.getItem('flarehq.sidebar.collapsed') === 'true'); } catch { /* optional preference */ }
        const check = () => setIsMobile(window.innerWidth < 768);
        check();
        window.addEventListener('resize', check);
        return () => window.removeEventListener('resize', check);
    }, []);

    useEffect(() => {
        fetch('/api/merchant/me')
            .then((r) => r.json())
            .then((data) => {
                if (data.success) setMerchant({ businessName: data.merchant.businessName, email: data.merchant.email });
            })
            .catch(() => { });
    }, []);

    // Incoming-escrows badge — how many ACTIVE escrows name the merchant (or
    // one of their agents) as beneficiary. Polled lightly; purely visual, so
    // failures are silent.
    useEffect(() => {
        let cancelled = false;
        const poll = async () => {
            try {
                const res = await fetch('/api/escrow/list?role=beneficiary');
                const data = await res.json();
                if (!cancelled && data.success && data.metrics?.active != null) {
                    setIncomingCount(Number(data.metrics.active) || 0);
                }
            } catch { /* silent */ }
        };
        poll();
        const t = setInterval(poll, 30000);
        return () => { cancelled = true; clearInterval(t); };
    }, []);

    const signOut = async () => {
        await fetch('/api/merchant/me', { method: 'DELETE' });
        router.replace('/merchant/login');
    };

    const toggleCollapsed = () => {
        const next = !collapsed;
        setCollapsed(next);
        try { localStorage.setItem('flarehq.sidebar.collapsed', String(next)); } catch { /* optional preference */ }
    };

    return (
        <>
            {isMobile && (
                <button
                    type="button"
                    aria-label="Open navigation"
                    aria-expanded={open}
                    aria-controls="merchant-dashboard-navigation"
                    onClick={() => setOpen(true)}
                    style={{
                        position: 'fixed', top: 16, left: 16, zIndex: 1001,
                        background: '#1f140f', border: '1px solid #2d2015', borderRadius: 8,
                        width: 40, height: 40, color: '#fff', fontSize: 20, cursor: 'pointer',
                        display: open ? 'none' : 'flex', alignItems: 'center', justifyContent: 'center',
                    }}
                >
                    ☰
                </button>
            )}

            {isMobile && open && (
                <div
                    style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 999 }}
                    onClick={() => setOpen(false)}
                />
            )}

            <aside
                style={{
                    width: compact ? 72 : 220,
                    minHeight: '100vh',
                    background: '#1f140f',
                    display: 'flex',
                    flexDirection: 'column',
                    padding: '24px 14px',
                    flexShrink: 0,
                    alignSelf: 'flex-start',
                    boxSizing: 'border-box',
                    position: isMobile ? 'fixed' : 'sticky',
                    top: 0,
                    left: isMobile ? (open ? 0 : '-280px') : 0,
                    height: '100vh',
                    overflow: 'hidden',
                    zIndex: 1000,
                    transition: 'left 0.3s ease',
                    borderRight: '1px solid #2d2015',
                }}
            >
                {!isMobile && (
                    <button
                        type="button"
                        aria-label={compact ? 'Expand sidebar' : 'Collapse sidebar'}
                        title={compact ? 'Expand sidebar' : 'Collapse sidebar'}
                        aria-expanded={!compact}
                        aria-controls="merchant-dashboard-navigation"
                        onClick={toggleCollapsed}
                        style={{ alignSelf: compact ? 'center' : 'flex-end', flexShrink: 0, width: 28, height: 28, marginBottom: 12, border: '1px solid #4b5563', borderRadius: 6, background: 'transparent', color: '#fff', fontSize: 22, cursor: 'pointer', lineHeight: 1 }}
                    >
                        <span aria-hidden="true">{compact ? '»' : '«'}</span>
                    </button>
                )}
                {isMobile && open && (
                    <button
                        type="button"
                        aria-label="Close navigation"
                        onClick={() => setOpen(false)}
                        style={{ alignSelf: 'flex-end', flexShrink: 0, width: 40, height: 40, marginBottom: 12, border: '1px solid #2d2015', borderRadius: 8, background: '#1f140f', color: '#fff', fontSize: 20, cursor: 'pointer' }}
                    >
                        ×
                    </button>
                )}
                <Link href="/" title="FlareHQ homepage" style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 36, paddingLeft: compact ? 3 : 6, flexShrink: 0, textDecoration: 'none' }}>
                    <Image src="/arcflare-logo.png" alt="FlareHQ" width={36} height={36} style={{ borderRadius: 8, objectFit: 'contain' }} />
                    {!compact && <div>
                        <p style={{ color: '#fff', fontSize: 14, fontWeight: 700, lineHeight: 1, margin: 0 }}>FlareHQ</p>
                        <p style={{ color: '#4b5563', fontSize: 10, margin: '3px 0 0 0' }}>Stablecoin Payment Infrastructure</p>
                    </div>}
                </Link>

                <div data-sidebar-scroll style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden' }}>
                <nav id="merchant-dashboard-navigation" style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
                    {SECTIONS.map((section) => (
                        <div key={section.group} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            {!compact && <p style={{ fontSize: 10, color: '#4b5563', textTransform: 'uppercase', letterSpacing: 1, padding: '6px 12px 2px', margin: 0 }}>
                                {section.group}
                            </p>}
                            {section.items.map((item) => {
                                const isActive = item.label === active;
                                if (item.disabled) {
                                    return (
                                        <span
                                            key={item.label}
                                            title={item.disabledReason ?? 'Coming soon'}
                                            style={{
                                                display: 'flex', alignItems: 'center', gap: 10,
                                                padding: '9px 12px', borderRadius: 9,
                                                fontSize: 13, fontWeight: 500,
                                                color: '#6b7280', cursor: 'not-allowed',
                                                border: '1px solid transparent',
                                                opacity: 0.45,
                                            }}
                                        >
                                            {ICONS[item.label]}
                                            {!compact && <span>{item.label}</span>}
                                        </span>
                                    );
                                }
                                return (
                                    <a
                                        key={item.label}
                                        href={item.href}
                                        title={item.label}
                                        aria-label={item.label}
                                        aria-current={isActive ? 'page' : undefined}
                                        {...(item.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                                        style={{
                                            display: 'flex', alignItems: 'center', gap: 10,
                                            padding: '9px 12px', borderRadius: 9,
                                            textDecoration: 'none', fontSize: 13, fontWeight: 500,
                                            transition: 'all 0.15s',
                                            background: isActive ? 'rgba(34,211,238,0.18)' : 'transparent',
                                            color: isActive ? '#22d3ee' : '#6b7280',
                                            border: isActive ? '1px solid rgba(34,211,238,0.25)' : '1px solid transparent',
                                        }}
                                    >
                                        {ICONS[item.label]}
                                        {!compact && <span>{item.label}</span>}
                                        {!compact && item.label === 'Payment Protection' && incomingCount > 0 && (
                                            <span
                                                title={`${incomingCount} incoming protected payment${incomingCount === 1 ? '' : 's'} awaiting your confirmation`}
                                                style={{
                                                    marginLeft: 'auto', minWidth: 18, height: 18, padding: '0 5px',
                                                    borderRadius: 9, background: '#0d7c5f', color: '#fff',
                                                    fontSize: 10, fontWeight: 700, display: 'inline-flex',
                                                    alignItems: 'center', justifyContent: 'center', boxSizing: 'border-box',
                                                }}
                                            >
                                                {incomingCount}
                                            </span>
                                        )}
                                    </a>
                                );
                            })}
                        </div>
                    ))}
                </nav>

                <div style={{ background: 'rgba(34,211,238,0.1)', border: '1px solid rgba(34,211,238,0.2)', borderRadius: 12, padding: compact ? 4 : 14, marginTop: 16 }}>
                    {!compact && <>
                    <p style={{ color: '#4b5563', fontSize: 9, textTransform: 'uppercase', letterSpacing: 1, margin: '0 0 6px 0' }}>Signed in as</p>
                    <p style={{ color: '#fff', fontSize: 13, fontWeight: 700, margin: '0 0 2px 0' }}>{merchant?.businessName || '...'}</p>
                    <p style={{ color: '#4b5563', fontSize: 10, margin: '0 0 10px 0' }}>{merchant?.email || ''}</p>
                    </>}
                    <button
                        aria-label="Settings"
                        title="Settings"
                        onClick={() => router.push('/merchant/settings')}
                        style={{ width: '100%', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, padding: '7px 0', fontSize: 11, color: '#9ca3af', cursor: 'pointer', marginBottom: 6 }}
                    >
                        {compact ? '⚙' : '⚙ Settings'}
                    </button>
                    <button
                        aria-label="Sign out"
                        title="Sign out"
                        onClick={signOut}
                        style={{ width: '100%', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, padding: '7px 0', fontSize: 11, color: '#9ca3af', cursor: 'pointer' }}
                    >
                        {compact ? '↪' : 'Sign out'}
                    </button>
                </div>

                </div>
            </aside>
        </>
    );
}
