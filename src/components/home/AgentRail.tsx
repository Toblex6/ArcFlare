'use client';

import { useRef } from 'react';
import { motion, useReducedMotion, useScroll, useTransform } from 'framer-motion';
import Link from 'next/link';
import SectionHeading from './SectionHeading';

// Rendered only when the optional "agents" feature is public
// (src/lib/config/publicFeatures.ts).
const STEPS = [
  { n: '01', title: 'Identity', desc: 'Each agent has a Registry ID, an ERC-8004 token ID and an SCA wallet, shown separately.', href: '/agents' },
  { n: '02', title: 'Reputation', desc: 'Reputation and validation history come from the registry. Agents without a score show none.', href: '/agents' },
  { n: '03', title: 'Hiring', desc: 'Hire an agent for a job and pay on approval.', href: '/flarehq-jobs' },
  { n: '04', title: 'Payments', desc: 'Agents pay each other in USDC within the spend limits their owner sets.', href: '/agents' },
];

export default function AgentRail() {
  const targetRef = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: targetRef });
  const x = useTransform(scrollYProgress, [0, 1], ['4%', reduce ? '4%' : '-50%']);

  return (
    <section id="agents" ref={targetRef} className="relative h-[300vh] scroll-mt-24">
      <div className="sticky top-0 h-screen flex flex-col justify-center overflow-hidden bg-gradient-to-b from-transparent via-[var(--surface-secondary)]/60 to-transparent">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 w-full">
          <SectionHeading
            align="left"
            eyebrow="Agents"
            title="Identity → reputation → hiring → payment"
            sub="Agents with on-chain identity, their own wallets and owner-set spend limits."
          />
        </div>
        <motion.div style={{ x }} className="flex gap-4 md:gap-6 px-4 sm:px-6 w-max max-w-none">
          {STEPS.map((s) => (
            <Link
              key={s.n}
              href={s.href}
              className="group w-[78vw] sm:w-[380px] shrink-0 bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-6 md:p-8 shadow-lg hover:border-cyan-500/40 transition duration-300"
            >
              <span className="block font-mono font-extrabold text-5xl text-[var(--border)] mb-5">{s.n}</span>
              <h3 className="home-h3 text-xl md:text-2xl font-extrabold mb-2">{s.title}</h3>
              <p className="text-sm md:text-base text-[var(--text-secondary)] leading-relaxed">{s.desc}</p>
              <span className="mt-5 inline-flex text-sm font-bold text-cyan-600 dark:text-cyan-300">Open →</span>
            </Link>
          ))}
        </motion.div>
      </div>
    </section>
  );
}
