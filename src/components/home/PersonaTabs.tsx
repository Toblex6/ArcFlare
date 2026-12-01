'use client';

import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import Link from 'next/link';
import SectionHeading from './SectionHeading';

const TABS = [
  {
    id: 'merchants',
    label: 'Businesses',
    title: 'Accept USDC through checkout',
    desc: 'Sign up, get an API key and share a link. Customers pay directly into your wallet, on Arc or from Base. FlareHQ never holds checkout funds.',
    points: ['Hosted and embedded checkout', 'Payment links and webhooks', 'Payment protection'],
    cta: 'Create a business account',
    href: '/merchant/signup',
  },
  {
    id: 'individuals',
    label: 'Individuals',
    title: 'Send, receive and bridge USDC',
    desc: 'Sign in with a wallet you control. Send and request USDC, bring USDC over from Base, and confirm payments held for you.',
    points: ['Send and request USDC', 'Bridge from Base to Arc', 'Optional payment code for sends'],
    cta: 'Open the wallet',
    href: '/consumer',
  },
  {
    id: 'workers',
    label: 'Clients and workers',
    title: 'Hire and get hired with FlareHQ Jobs',
    desc: 'Clients post a job and pick a worker. The budget is held until the client approves the work, then it is released to the worker.',
    points: ['Pitch on the web or in Telegram', 'Budget held until approved', 'Paid in USDC'],
    cta: 'Browse jobs',
    href: '/flarehq-jobs',
  },
  {
    id: 'developers',
    label: 'Developers',
    title: 'Add checkout to your product',
    desc: 'Create payments with the API, embed checkout, and confirm settlement on your server before you fulfil an order.',
    points: ['REST API and docs', 'Settlement webhooks', 'Server-side verification'],
    cta: 'Read the docs',
    href: 'https://docs.flarehq.xyz',
  },
];

export default function PersonaTabs() {
  const [active, setActive] = useState(TABS[0].id);
  const tab = TABS.find((t) => t.id === active) ?? TABS[0];
  const isExternal = tab.href.startsWith('http');

  return (
    <section id="personas" className="max-w-7xl mx-auto px-4 sm:px-6 py-16 md:py-24 scroll-mt-24">
      <SectionHeading
        eyebrow="Who it's for"
        title="For businesses, people and the work between them"
        sub="Pick where you start."
      />
      <div className="flex flex-wrap justify-center gap-2 mb-8">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setActive(t.id)}
            className={`relative rounded-full px-5 py-2.5 text-sm font-bold transition ${
              active === t.id ? 'text-white' : 'text-[var(--text-secondary)] bg-[var(--surface)] border border-[var(--border)] hover:text-[var(--text)]'
            }`}
          >
            {active === t.id && (
              <motion.span layoutId="persona-pill" className="absolute inset-0 rounded-full bg-slate-900 dark:bg-cyan-500" transition={{ type: 'spring', stiffness: 400, damping: 32 }} />
            )}
            <span className="relative z-10">{t.label}</span>
          </button>
        ))}
      </div>

      <div className="max-w-3xl mx-auto">
        <AnimatePresence mode="wait">
          <motion.div
            key={tab.id}
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ duration: 0.3 }}
            className="bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-7 md:p-10 text-center shadow-lg"
          >
            <h3 className="home-h3 text-2xl md:text-3xl font-extrabold mb-3">{tab.title}</h3>
            <p className="text-[var(--text-secondary)] leading-relaxed mb-6">{tab.desc}</p>
            <div className="flex flex-wrap justify-center gap-2 mb-7">
              {tab.points.map((p) => (
                <span key={p} className="text-xs font-bold rounded-full bg-[var(--surface-secondary)] border border-[var(--border)] px-3.5 py-1.5">
                  ✓ {p}
                </span>
              ))}
            </div>
            {isExternal ? (
              <a
                href={tab.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block bg-cyan-500 hover:bg-cyan-400 text-white font-bold px-8 py-3.5 rounded-2xl transition shadow-[0_10px_28px_rgba(6,182,212,0.35)]"
              >
                {tab.cta} &#x2197;&#xFE0E;
              </a>
            ) : (
              <Link
                href={tab.href}
                className="inline-block bg-cyan-500 hover:bg-cyan-400 text-white font-bold px-8 py-3.5 rounded-2xl transition shadow-[0_10px_28px_rgba(6,182,212,0.35)]"
              >
                {tab.cta} →
              </Link>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </section>
  );
}
