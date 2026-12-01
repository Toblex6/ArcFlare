export default function ApiDocsPage() {
  const endpointGroups = [
    {
      title: 'Payments',
      summary: 'Create a checkout, then confirm settlement on your server. Customers pay the merchant wallet directly; FlareHQ never holds checkout funds.',
      endpoints: [
        'POST /api/payments/initialize',
        'GET /api/payments/verify/:reference',
        'POST /api/payments/verify-onchain',
        'GET /api/payments/all',
      ],
    },
    {
      title: 'Cross-chain checkout',
      summary: 'Customers can pay an Arc checkout with USDC on Base. Their own wallet signs the Circle CCTP transfer, which mints to the merchant wallet on Arc. The server marks the invoice paid only after it has verified the burn and the merchant credit on Arc.',
      endpoints: [
        'POST /api/checkout/:reference/bridge/intent',
        'POST /api/checkout/:reference/bridge/confirm',
        'POST /api/checkout/:reference/bridge/complete',
        'GET /api/checkout/:reference/bridge/status',
      ],
    },
    {
      title: 'Payment protection (escrow)',
      summary: 'Funds are held in the FlareHQEscrow contract until they are released to the beneficiary or refunded. A 25 bps fee is taken on release only.',
      endpoints: [
        'POST /api/escrow/create',
        'POST /api/escrow/release',
        'POST /api/escrow/refund',
        'POST /api/escrow/dispute',
        'GET /api/escrow/status',
        'GET /api/escrow/list',
      ],
    },
    {
      title: 'FlareHQ Jobs',
      summary: 'Post a job, collect applications, select a provider, fund the budget into escrow, accept the submission and release payment.',
      endpoints: [
        'GET /api/flarehq-jobs',
        'POST /api/flarehq-jobs',
        'POST /api/flarehq-jobs/:id/apply',
        'POST /api/flarehq-jobs/:id/select',
        'POST /api/flarehq-jobs/:id/fund',
        'POST /api/flarehq-jobs/:id/submit',
        'POST /api/flarehq-jobs/:id/approve',
        'POST /api/flarehq-jobs/:id/refund',
      ],
    },
    {
      title: 'Bridge',
      summary: 'Move your own USDC from Base to your FlareHQ wallet on Arc with Circle CCTP. Your Base wallet signs; the Arc destination comes from your signed-in account.',
      endpoints: [
        'GET /api/cctp/transfer/external/availability',
        'GET /api/cctp/transfer/external/destination',
        'POST /api/cctp/transfer/external/intent',
        'POST /api/cctp/transfer/external/verify',
        'POST /api/cctp/transfer/external/complete',
        'GET /api/cctp/transfer/external/status',
      ],
    },
  ];

  return (
    <article className="space-y-8">
      <header className="rounded-[32px] border border-[#2d2019] bg-[#1a120d] p-8 shadow-2xl md:p-10">
        <div className="mb-6 inline-flex rounded-full border border-[#3a2a22] bg-[#1f140f] px-4 py-2 text-sm text-cyan-300">
          Developer reference
        </div>
        <h1 className="text-4xl font-bold leading-tight md:text-6xl">API Reference</h1>
        <p className="mt-6 max-w-3xl text-lg leading-relaxed text-gray-400">
          The endpoints behind checkout, payment protection, FlareHQ Jobs and the bridge on Arc.
          Full request and response details are at docs.flarehq.xyz.
        </p>
      </header>

      <section className="grid gap-8 lg:grid-cols-2">
        <div className="rounded-3xl border border-[#2d2019] bg-[#1a120d] p-8">
          <h2 className="text-2xl font-bold">Authentication</h2>
          <p className="mt-3 text-gray-400">Server integrations send their API key. Dashboard and wallet actions use the signed-in merchant or consumer session, and money-moving actions also check that the caller controls the wallet.</p>
          <pre className="mt-5 overflow-x-auto rounded-2xl border border-[#3a2a22] bg-[#241913] p-4 text-sm text-cyan-300">
            <code>{`x-api-key: YOUR_API_KEY`}</code>
          </pre>
        </div>

        <div className="rounded-3xl border border-[#2d2019] bg-[#1a120d] p-8">
          <h2 className="text-2xl font-bold">Base URL</h2>
          <pre className="mt-5 overflow-x-auto rounded-2xl border border-[#3a2a22] bg-[#241913] p-4 text-sm text-cyan-300">
            <code>https://flarehq.xyz</code>
          </pre>
        </div>
      </section>

      <section className="grid gap-6 xl:grid-cols-2">
        {endpointGroups.map((group) => (
          <div key={group.title} className="rounded-3xl border border-[#2d2019] bg-[#1a120d] p-8">
            <h2 className="text-2xl font-bold">{group.title}</h2>
            <p className="mt-3 text-gray-400">{group.summary}</p>
            <ul className="mt-5 space-y-3">
              {group.endpoints.map((endpoint) => (
                <li
                  key={endpoint}
                  className="rounded-2xl bg-[#241913] px-4 py-3 font-mono text-sm text-gray-300"
                >
                  <span className="text-cyan-300">{endpoint.split(' ')[0]}</span>{' '}
                  {endpoint.substring(endpoint.indexOf(' ') + 1)}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    </article>
  );
}
