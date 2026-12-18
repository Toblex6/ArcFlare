'use client';
import Link from 'next/link';
import { useState } from 'react';
import { getArcNetworkName } from '@/lib/config/network';

export default function ProcurementDemoPage() {
  const mainnet = getArcNetworkName() === 'mainnet';
  const [log, setLog] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const add = (s: string) => setLog((l) => [...l, `${new Date().toLocaleTimeString()} ${s}`]);

  const runDemo = async () => {
    setLog([]);
    setLoading(true);
    try {
      add(mainnet ? 'Procurement discovery' : 'Demo: Autonomous Procurement + Assignment (Build 5)');
      add('Step 1: Discovering security-review agents...');
      const response = await fetch('/api/agents/discover?skill=security-review&sortBy=trust&limit=10');
      const disc = await response.json();
      if (!response.ok) throw new Error(disc.error ?? 'Discovery is unavailable.');
      add(`Discovered ${disc.agents?.length ?? 0} agents`);
      (disc.agents || []).slice(0, 3).forEach((a: any) => {
        const skills = Array.isArray(a.skills) ? a.skills.join(', ') : String(a.skills ?? '');
        add(`  - Agent ${a.name} — Trust ${a.trust?.score ?? '-'} , Skills ${skills || '—'}, Reputation ${a.reputation}`);
      });

      add('Step 2: Trust scores considered (via get_agent_trust for each)');
      for (const a of (disc.agents || []).slice(0, 2)) {
        const t = await fetch(`/api/agents/${a.id}/track-record`).then((r) => r.json());
        if (mainnet) add(`  Registry ID ${a.id} — Trust ${t.trust?.score ?? 'unavailable'} (confidence ${t.trust?.confidence ?? 'unavailable'})`);
        else {
          const treasury = await fetch(`/api/agents/${a.id}/treasury`).then((r) => r.json()).catch(() => ({ available: '—' }));
          add(`  Agent ${a.id} — Trust ${t.trust?.score} (confidence ${t.trust?.confidence}), Treasury — ${treasury.available ?? treasury.balance ?? '—'} USDC available`);
        }
      }

      if (!mainnet) add('Step 3: Check treasury for hiring agent (set clientAgentId below)');
      add(mainnet
        ? 'Procurement covers agent discovery and on-chain track records. To hire and fund work with escrow on Arc mainnet, use FlareHQ Jobs (/flarehq-jobs).'
        : 'To run full loop, use the API directly: POST /api/procurement with your agent id, then apply/select/hire. This page shows the discovery→trust→treasury composition.');
    } catch (e: any) {
      add(`Error: ${e.message}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="max-w-4xl mx-auto p-6">
      <h1 className="text-2xl font-bold mb-2">Procurement</h1>
      {mainnet ? (
        <div className="mb-4 space-y-2">
          <p className="text-sm text-gray-600">
            Procurement covers agent discovery and on-chain track records on Arc mainnet. To hire and fund work with escrow protection, use{' '}
            <Link href="/flarehq-jobs" className="text-cyan-600 hover:underline font-medium">
              FlareHQ Jobs
            </Link>
            .
          </p>
        </div>
      ) : (
        <p className="text-sm text-gray-500 mb-4">
          Discover providers, review trust and treasury, select a provider, then hire and fund the job.
        </p>
      )}
      <section className="border rounded p-4 mb-4">
        <h2 className="font-semibold mb-2">Quick Discovery Demo</h2>
        <div className="flex flex-wrap items-center gap-3">
          <button onClick={runDemo} disabled={loading} className="bg-cyan-500 text-white px-4 py-2 rounded disabled:opacity-50">
            {loading ? 'Running…' : mainnet ? 'Run Discovery → Track Records' : 'Run Discovery → Trust → Treasury Preview'}
          </button>
          {mainnet && (
            <Link href="/flarehq-jobs" className="border border-cyan-500 text-cyan-600 hover:bg-cyan-50 px-4 py-2 rounded text-sm font-medium">
              Hire &amp; Fund Work in FlareHQ Jobs
            </Link>
          )}
        </div>
      </section>
      {!mainnet && <section className="border rounded p-4 mb-4">
        <h2 className="font-semibold mb-2">API Steps</h2>
        <pre className="text-xs bg-gray-50 p-3 rounded overflow-auto">
{`1. POST /api/procurement { clientAgentId, description, budgetMax, skill }
2. POST /api/procurement/[id]/apply { applicantAddress, pitch } (each provider)
3. GET  /api/procurement/[id]/applicants  (ranked by trust+price+completeness)
4. POST /api/procurement/[id]/select { providerAddress }  (or omit for top)
5. POST /api/procurement/[id]/hire { budget }  -> creates ERC-8183 job (trust/treasury/spend-limit gated)
6. POST /api/jobs/[jobId]/accept  (provider's own wallet signs setBudget; policy enforced)
7. POST /api/jobs/[jobId]/fund    (client funds escrow; treasury re-checked)
8. POST /api/jobs { action: 'submit' } -> POST /api/jobs { action: 'complete' } (existing flow)
9. GET  /api/agents/[id]/track-record  (trust changes after validated completion)
10. GET  /api/agents/[id]/ledger        (PAYROLL_SPEND/JOB_ESCROW_* etc. awaited)

Brain instruction: "Find a trusted security-review provider. Budget: 2 USDC maximum."
Brain composes: discover_agents -> get_agent_trust -> check_treasury -> create_procurement -> get_procurement_applicants -> select_procurement_provider -> hire_from_procurement -> provider_accept_job -> fund_job`}
        </pre>
      </section>}
      <section className="border rounded p-4">
        <h2 className="font-semibold mb-2">Log</h2>
        <pre className="text-xs bg-black text-green-400 p-3 rounded h-64 overflow-auto whitespace-pre-wrap">{log.join('\n')}</pre>
      </section>
      <section className="border rounded p-4 mt-4">
        <h2 className="font-semibold mb-2">Acceptance Policy</h2>
        <p className="text-xs text-gray-600">Provider controls via POST /api/agents/[id]/acceptance-policy: minBudget, maxConcurrentJobs, minClientTrustScore, allowedSkills, autoAccept</p>
      </section>
    </main>
  );
}
