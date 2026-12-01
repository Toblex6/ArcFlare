import { getNetworkConfig } from "@/lib/config/network";
import { connection } from "next/server";

export default async function DocsPage() {
  // The build environment need not match the deployed server network.
  await connection();
  const network = getNetworkConfig();
  const arcName = network.name === "mainnet" ? "Arc Mainnet" : "Arc Testnet";
  return (
    <main className="max-w-4xl mx-auto px-6 py-16 prose prose-invert prose-blue">
      <header className="mb-12 border-b border-zinc-800 pb-8">
        <h1 className="text-4xl font-extrabold tracking-tight sm:text-5xl mb-4">
          FlareHQ Documentation
        </h1>
        <p className="text-xl text-zinc-400">
          USDC checkout, payment protection and FlareHQ Jobs on Arc.
        </p>
      </header>

      <section className="mb-12">
        <h2 className="text-2xl font-bold border-l-4 border-blue-500 pl-4">Overview</h2>
        <p>
          FlareHQ lets businesses take USDC payments on Arc, protect payments until work is
          approved, and hire through FlareHQ Jobs.
        </p>
        <p>
          Checkout is non-custodial: the customer pays directly to the merchant wallet;
          FlareHQ never holds checkout funds.
        </p>
      </section>

      <section className="mb-12">
        <h2 className="text-2xl font-bold border-l-4 border-blue-500 pl-4">
          Products
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6 not-prose">
          {[
            'Checkout and payment links: hosted or embedded, paid straight to the merchant wallet',
            'Pay from Base: customers pay an Arc checkout with USDC on Base, moved with Circle CCTP',
            'Payment protection: funds held in FlareHQEscrow until released or refunded, 25 bps fee on release',
            'FlareHQ Jobs: post, apply, select, fund, deliver and approve, with payment on approval',
            'Wallet: send, receive and request USDC, and bridge USDC from Base to Arc',
            'Dashboard: payments, transactions and analytics for merchants',
          ].map((feature) => (
            <div
              key={feature}
              className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800 text-zinc-300 text-sm"
            >
              {feature}
            </div>
          ))}
        </div>
      </section>

      <section className="mb-12">
        <h2 className="text-2xl font-bold border-l-4 border-blue-500 pl-4">Network Information</h2>
        <div className="overflow-x-auto mt-6">
          <table className="w-full text-left border-collapse">
            <tbody className="divide-y divide-zinc-800">
              <tr>
                <td className="py-3 font-medium text-zinc-500 w-1/3">Network</td>
                <td className="py-3 text-zinc-200">{arcName}</td>
              </tr>
              <tr>
                <td className="py-3 font-medium text-zinc-500">Chain ID</td>
                <td className="py-3 font-mono text-blue-400">{network.chainId}</td>
              </tr>
              <tr>
                <td className="py-3 font-medium text-zinc-500">CCTP Domain</td>
                <td className="py-3 text-zinc-200">{network.cctpDomain}</td>
              </tr>
              <tr>
                <td className="py-3 font-medium text-zinc-500">RPC</td>
                <td className="py-3 font-mono text-xs break-all text-zinc-400">
                  {network.primaryRpc}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="mb-12">
        <h2 className="text-2xl font-bold border-l-4 border-blue-500 pl-4">Architecture</h2>
        <table className="w-full mt-6">
          <thead>
            <tr className="border-b border-zinc-700">
              <th className="py-2 text-zinc-400">Layer</th>
              <th className="py-2 text-zinc-400">Technology</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800">
            {[
              { l: 'Frontend', t: 'Next.js 16' },
              { l: 'Backend', t: 'Next.js API Routes' },
              { l: 'Database', t: 'PostgreSQL + Prisma' },
              { l: 'Blockchain', t: network.name === "mainnet" ? "Arc" : "Arc Testnet" },
              { l: 'Wallets and bridging', t: 'Circle Developer Platform, Circle CCTP' },
              { l: 'Contracts', t: 'Solidity 0.8.20' },
            ].map((item) => (
              <tr key={item.l}>
                <td className="py-3 text-zinc-300 font-medium">{item.l}</td>
                <td className="py-3 text-zinc-500">{item.t}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h2 className="text-2xl font-bold border-l-4 border-blue-500 pl-4">Why Arc</h2>
        <ul className="mt-6 space-y-2">
          <li>USDC is the native gas asset, so fees are paid in the same currency as payments</li>
          <li>Settlement is checked from the on-chain receipt and the recipient&apos;s credit</li>
          <li>Circle CCTP connects Arc to USDC on Base</li>
        </ul>
      </section>
    </main>
  );
}
