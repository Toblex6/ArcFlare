'use client';

import Link from 'next/link';
import Reveal from './Reveal';
import SectionHeading from './SectionHeading';

const PRODUCTS: {
  title: string;
  desc: string;
  href: string;
  tag: string;
}[] = [
  {
    title: 'Checkout and payment links',
    desc: 'Share a link or embed checkout on your site. Customers pay in USDC straight to your wallet.',
    href: '/merchant/signup',
    tag: 'Business',
  },
  {
    title: 'Pay from Base',
    desc: 'Customers holding USDC on Base can pay an Arc checkout. The USDC moves over with Circle CCTP.',
    href: '/merchant/signup',
    tag: 'Cross-chain',
  },
  {
    title: 'Payment protection',
    desc: 'Hold a payment until the work is approved, then release it or refund it. A 0.25% fee applies only on release.',
    href: '/escrow',
    tag: 'Protection',
  },
  {
    title: 'FlareHQ Jobs',
    desc: 'Post work, review pitches, pick a worker and pay on approval. Workers can also apply from Telegram.',
    href: '/flarehq-jobs',
    tag: 'Work',
  },
  {
    title: 'Wallet',
    desc: 'Send, receive and request USDC, and bridge your own USDC from Base to Arc.',
    href: '/consumer',
    tag: 'Individuals',
  },
  {
    title: 'Dashboard and analytics',
    desc: 'See every payment and its status, with transactions and analytics in one merchant dashboard.',
    href: '/merchant/login',
    tag: 'Business',
  },
];

export default function ProductGrid() {
  return (
    <section id="products" className="max-w-7xl mx-auto px-4 sm:px-6 py-16 md:py-24 scroll-mt-24">
      <SectionHeading
        eyebrow="Products"
        title="What you can use today"
        sub="Each of these runs on Arc mainnet with USDC."
      />
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 md:gap-6">
        {PRODUCTS.map((p, i) => (
          <Reveal key={p.title} delay={(i % 3) * 0.08}>
            <div className="group h-full bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-6 md:p-7 flex flex-col shadow-sm hover:border-cyan-500/40 transition duration-300">
              <span className="self-start text-[10px] font-extrabold uppercase tracking-widest text-cyan-700 dark:text-cyan-300 bg-cyan-500/10 border border-cyan-500/20 rounded-full px-2.5 py-1 mb-4">
                {p.tag}
              </span>
              <h3 className="home-h3 text-lg md:text-xl font-extrabold mb-2">{p.title}</h3>
              <p className="text-sm md:text-[15px] text-[var(--text-secondary)] leading-relaxed flex-1">{p.desc}</p>
              <Link href={p.href} className="mt-5 text-sm font-bold text-cyan-600 dark:text-cyan-300 inline-flex items-center gap-2 hover:gap-3 transition-all">
                Open →
              </Link>
            </div>
          </Reveal>
        ))}
      </div>
    </section>
  );
}
