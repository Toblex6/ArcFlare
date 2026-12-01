'use client';

import { useEffect, useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import Reveal from './Reveal';
import SectionHeading from './SectionHeading';

const PILLARS = [
  {
    n: '01',
    title: 'Get paid',
    desc: 'Checkout and payment links for businesses. Customers pay straight into the merchant wallet.',
    items: ['Hosted and embedded checkout', 'Payment links and webhooks', 'Customers can pay from Base'],
  },
  {
    n: '02',
    title: 'Protect payments',
    desc: 'Hold a payment until the work is approved, then release it to the recipient or refund it.',
    items: ['Held until approved', 'Release or refund', '0.25% fee, only on release'],
  },
  {
    n: '03',
    title: 'Hire for work',
    desc: 'Post a job, pick a worker, and pay through a protected payment when the work is accepted.',
    items: ['FlareHQ Jobs on web and Telegram', 'Applications and pitches', 'Payment on approval'],
  },
];

// The FlareHQ Jobs flow, as the product runs it.
const LIFECYCLE = [
  { label: 'Post', detail: 'client posts a job and budget' },
  { label: 'Apply', detail: 'workers send a pitch' },
  { label: 'Select', detail: 'client picks a worker' },
  { label: 'Fund', detail: 'USDC held until approved' },
  { label: 'Deliver', detail: 'worker submits the work' },
  { label: 'Approve', detail: 'payment released to the worker' },
];

export default function SystemFlow() {
  const reduce = useReducedMotion();
  const [active, setActive] = useState(0);

  useEffect(() => {
    if (reduce) return;
    const id = setInterval(() => setActive((a) => (a + 1) % LIFECYCLE.length), 1500);
    return () => clearInterval(id);
  }, [reduce]);

  return (
    <section id="system" className="max-w-7xl mx-auto px-4 sm:px-6 py-16 md:py-24 scroll-mt-24">
      <SectionHeading
        eyebrow="What FlareHQ does"
        title="Take payments, protect them, pay for work"
        sub="Everything settles in USDC on Arc, in wallets you control."
      />

      <div className="grid md:grid-cols-3 gap-4 md:gap-6 mb-10 md:mb-14">
        {PILLARS.map((p, i) => (
          <Reveal key={p.title} delay={i * 0.08}>
            <div className="h-full bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-6 md:p-8 shadow-sm">
              <p className="font-mono text-sm font-bold text-cyan-600 dark:text-cyan-300 mb-4">{p.n}</p>
              <h3 className="home-h3 text-xl font-extrabold mb-2">{p.title}</h3>
              <p className="text-sm text-[var(--text-secondary)] leading-relaxed mb-5">{p.desc}</p>
              <ul className="space-y-2">
                {p.items.map((item) => (
                  <li key={item} className="text-sm font-semibold flex items-center gap-2">
                    <span className="h-1.5 w-1.5 rounded-full bg-cyan-500 shrink-0" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          </Reveal>
        ))}
      </div>

      <Reveal>
        <div className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-6 md:p-10 shadow-sm">
          <p className="text-xs font-extrabold uppercase tracking-widest text-[var(--text-secondary)] mb-1">
            FlareHQ Jobs
          </p>
          <h3 className="home-h3 text-xl md:text-2xl font-extrabold mb-6">From posting to payment</h3>
          <ol className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            {LIFECYCLE.map((s, i) => {
              const done = reduce ? true : i < active;
              const current = !reduce && i === active;
              return (
                <li
                  key={s.label}
                  className={`relative rounded-2xl border p-4 transition-colors duration-500 ${
                    current
                      ? 'border-cyan-500/60 bg-cyan-500/5'
                      : done
                        ? 'border-emerald-500/30 bg-emerald-500/5'
                        : 'border-[var(--border)] bg-[var(--background)]'
                  }`}
                >
                  <p className={`font-mono text-[11px] font-bold mb-1.5 ${current ? 'text-cyan-600 dark:text-cyan-300' : done ? 'text-emerald-600 dark:text-emerald-300' : 'text-[var(--text-secondary)]'}`}>
                    {String(i + 1).padStart(2, '0')}
                  </p>
                  <p className="font-extrabold text-sm">{s.label}</p>
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5">{s.detail}</p>
                </li>
              );
            })}
          </ol>
        </div>
      </Reveal>
    </section>
  );
}
