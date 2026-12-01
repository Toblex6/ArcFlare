export default function MerchantDocsPage() {
  const sections: { title: string; description: string; code?: string }[] = [
    {
      title: 'Create a checkout',
      description: 'Create a hosted USDC checkout link with your API key. The merchant label is only a display name; the server resolves your merchant wallet. Customers pay it directly, so FlareHQ never holds checkout funds.',
      code: `POST /api/payments/initialize
x-api-key: YOUR_API_KEY

{
  "amount": "10.00",
  "currency": "USDC",
  "merchant": "Your store"
}

→ { "reference": "...", "checkoutUrl": "https://flarehq.xyz/checkout/..." }`,
    },
    {
      title: 'Accept USDC from Base',
      description: 'Customers who hold USDC on Base can pay the same checkout. The payment is moved to Arc with Circle CCTP and credited to your merchant wallet. There is nothing extra to integrate: the hosted checkout offers Base as a payment source.',
    },
    {
      title: 'Confirm settlement',
      description: 'When a payment.settled webhook arrives, look the reference up on your server before you fulfil the order, and fulfil it once.',
      code: 'GET /api/payments/verify/:reference',
    },
    {
      title: 'Payment protection',
      description: 'Hold a payment in the FlareHQEscrow contract until the work is approved, then release it to the beneficiary or refund it. A 25 bps fee is taken on release only.',
      code: `POST /api/escrow/create
POST /api/escrow/release
POST /api/escrow/refund`,
    },
    {
      title: 'Hire with FlareHQ Jobs',
      description: 'Post a job, select an applicant, fund the budget into escrow and release it when you approve the submitted work.',
      code: `POST /api/flarehq-jobs
POST /api/flarehq-jobs/:id/select
POST /api/flarehq-jobs/:id/fund
POST /api/flarehq-jobs/:id/approve`,
    },
  ];

  return (
    <article className="space-y-8">
      <header className="rounded-[32px] border border-[#2d2019] bg-[#1a120d] p-8 shadow-2xl md:p-10">
        <div className="mb-6 inline-flex rounded-full border border-[#3a2a22] bg-[#1f140f] px-4 py-2 text-sm text-cyan-300">
          Merchant guide
        </div>
        <h1 className="text-4xl font-bold leading-tight md:text-6xl">Merchant Documentation</h1>
        <p className="mt-6 max-w-3xl text-lg leading-relaxed text-gray-400">
          Take USDC payments with checkout and payment links, accept payments from Base, protect
          larger payments and hire through FlareHQ Jobs.
        </p>
      </header>

      <section className="grid gap-6">
        {sections.map((section) => (
          <div key={section.title} className="rounded-3xl border border-[#2d2019] bg-[#1a120d] p-8">
            <h2 className="text-2xl font-bold">{section.title}</h2>
            <p className="mt-3 max-w-2xl text-gray-400">{section.description}</p>
            {section.code && (
              <pre className="mt-6 overflow-x-auto rounded-2xl border border-[#3a2a22] bg-[#241913] p-4 text-sm text-gray-300">
                <code>{section.code}</code>
              </pre>
            )}
          </div>
        ))}
      </section>
    </article>
  );
}
