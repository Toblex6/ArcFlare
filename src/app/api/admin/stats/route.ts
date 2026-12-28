// src/app/api/admin/stats/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/src/lib/prisma';
import { resolveAdminSession } from '@/src/lib/middleware/withAdminAuth';
import { isMainnet, isMainnetAccount, MAINNET_START } from '@/src/lib/admin/networkFilter';
import { getNetworkConfig, TESTNET_ESCROW_ADDRESS } from '@/src/lib/config/network';

function arcChain(label: string) {
    const key = label.toLowerCase().replace(/[-_ ]/g, '');
    if (['arctestnet', 'testnet', '5042002'].includes(key)) return 5042002;
    if (['arcmainnet', 'mainnet', '5042'].includes(key)) return 5042;
    return undefined;
}

function bucketByDay(dates: Date[], daysBack: number) {
    const buckets: Record<string, number> = {};
    const now = new Date();
    for (let i = daysBack - 1; i >= 0; i--) {
        const d = new Date(now);
        d.setDate(d.getDate() - i);
        const key = d.toISOString().slice(0, 10);
        buckets[key] = 0;
    }
    const cutoff = new Date(now);
    cutoff.setDate(cutoff.getDate() - daysBack);
    for (const date of dates) {
        if (date < cutoff) continue;
        const key = date.toISOString().slice(0, 10);
        if (key in buckets) buckets[key]++;
    }
    return Object.entries(buckets).map(([date, count]) => ({ date, count }));
}

export async function GET(req: NextRequest) {
    try {
        const isAdmin = await resolveAdminSession(req);
        if (!isAdmin) {
            return NextResponse.json({ success: false, error: 'Unauthorized.' }, { status: 401 });
        }

        const network = req.nextUrl.searchParams.get('network') ?? 'mainnet';
        if (network !== 'mainnet' && network !== 'all') {
            return NextResponse.json({ success: false, error: 'Use network=mainnet or all.' }, { status: 400 });
        }
        const all = network === 'all';
        const [logs, sellers, buyers, wallets, agents, escrows, jobCount] = await Promise.all([
            prisma.paymentLog.findMany({ select: {
                amount: true, currency: true, arcTxHash: true, status: true, timestamp: true, chain: true, merchantId: true,
                merchantSCA: true, payerSCA: true, agentSCA: true, directProof: { select: { chainId: true } },
            } }),
            prisma.merchant.findMany({ select: { id: true, email: true, createdAt: true, walletProvider: true, walletAddress: true } }),
            prisma.consumerAccount.findMany({ select: { email: true, createdAt: true, walletType: true, walletAddress: true, linkedCircleAddress: true } }),
            prisma.circleWallet.findMany({ select: { createdAt: true, blockchain: true } }),
            prisma.agentRegistry.findMany({ select: { createdAt: true, scaAddress: true, isLegacy: true } }),
            prisma.escrow.findMany({ select: { createdAt: true, contractAddress: true } }),
            prisma.erc8183Job.count({ where: all ? {} : { createdAt: { gte: new Date(MAINNET_START) } } }),
        ]);

        const contracts = new Map<string, string>();
        const cfg = getNetworkConfig();
        if (cfg.escrowAddress) contracts.set(cfg.escrowAddress.toLowerCase(), cfg.name);
        contracts.set(TESTNET_ESCROW_ADDRESS.toLowerCase(), 'testnet');
        const escrowCount = all ? escrows.length : escrows.filter(e => isMainnet(e, contracts)).length;
        const payments = logs.map(p => ({ ...p, mainnet: isMainnet({
            createdAt: p.timestamp, chainId: p.directProof?.chainId ?? arcChain(p.chain), explorerUrl: p.chain,
        }) })).filter(p => all || p.mainnet);
        const merchantIds = new Set<string>();
        const addresses = new Set<string>();
        for (const p of payments) {
            if (!p.mainnet || p.status !== 'SUCCESS') continue;
            if (p.merchantId) merchantIds.add(p.merchantId);
            for (const address of [p.merchantSCA, p.payerSCA, p.agentSCA]) {
                if (address) addresses.add(address.toLowerCase());
            }
        }
        const active = (address: string | null) => !!address && addresses.has(address.toLowerCase());
        const merchants = sellers.filter(m => all || isMainnetAccount(m, merchantIds.has(m.id) || active(m.walletAddress)));
        const consumers = buyers.filter(c => all || isMainnetAccount(c, active(c.walletAddress) || active(c.linkedCircleAddress)));
        const agentCount = agents.filter(a => all || (!a.isLegacy && isMainnetAccount(a, active(a.scaAddress)))).length;
        const circleWallets = wallets.filter(w => all || isMainnet({ createdAt: w.createdAt,
            chainId: w.blockchain === 'ARC' ? 5042 : arcChain(w.blockchain) }));

        const recentSignups = [
            ...merchants.map(({ createdAt, email }) => ({ createdAt, email, type: 'Merchant' })),
            ...consumers.map(({ createdAt, email }) => ({ createdAt, email, type: 'Consumer' })),
        ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 25)
            .map(({ email, ...signup }) => ({ ...signup, email: email ? `${email[0]}***@***` : null }));
        const recentTransactions = payments.slice().sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
            .slice(0, 25).map(({ timestamp, amount, currency, status, arcTxHash, mainnet }) => {
                const network = mainnet ? 'mainnet' : 'testnet';
                const base = cfg.name === network ? cfg.explorerBaseUrl
                    : mainnet ? 'https://explorer.arc.io' : 'https://testnet.arcscan.app';
                return { timestamp, amount, currency, status, network,
                    explorerUrl: arcTxHash && /^0x[0-9a-f]{64}$/i.test(arcTxHash) ? `${base}/tx/${arcTxHash}` : null };
            });
        const successfulPayments = payments.filter((p) => p.status === 'SUCCESS');
        const totalVolume = successfulPayments.reduce((sum, p) => sum + p.amount, 0);
        const successRate =
            payments.length > 0 ? (successfulPayments.length / payments.length) * 100 : 0;

        const merchantWalletsCircle = merchants.filter((m: any) => m.walletProvider === 'CIRCLE').length;
        const merchantWalletsExternal = merchants.filter((m: any) => m.walletProvider !== 'CIRCLE').length;
        const consumerWalletsCircle = consumers.filter((c: any) => c.walletType === 'CIRCLE').length;
        const consumerWalletsExternal = consumers.filter((c: any) => c.walletType === 'EXTERNAL').length;
        const consumerWalletsUserControlled = consumers.filter((c: any) => c.walletType === 'USER_CONTROLLED').length;

        return NextResponse.json({
            success: true,
            data: {
                network,
                recentSignups,
                recentTransactions,
                totals: {
                    totalVolume: parseFloat(totalVolume.toFixed(4)),
                    totalTransactions: payments.length,
                    successRate: parseFloat(successRate.toFixed(1)),
                    totalMerchants: merchants.length,
                    totalConsumers: consumers.length,
                    totalWalletsCreated: circleWallets.length + consumerWalletsCircle,
                    totalAgents: agentCount,
                    totalEscrows: escrowCount,
                    totalJobs: jobCount,
                },
                walletBreakdown: {
                    merchantCircle: merchantWalletsCircle,
                    merchantExternal: merchantWalletsExternal,
                    consumerCircle: consumerWalletsCircle,
                    consumerExternal: consumerWalletsExternal,
                    consumerUserControlled: consumerWalletsUserControlled,
                },
                newMerchantsPerDay: bucketByDay(
                    merchants.map((m: any) => new Date(m.createdAt)),
                    30
                ),
                newConsumersPerDay: bucketByDay(
                    consumers.map((c: any) => new Date(c.createdAt)),
                    30
                ),
                volumePerDay: (() => {
                    const buckets: Record<string, number> = {};
                    const now = new Date();
                    for (let i = 29; i >= 0; i--) {
                        const d = new Date(now);
                        d.setDate(d.getDate() - i);
                        buckets[d.toISOString().slice(0, 10)] = 0;
                    }
                    const cutoff = new Date(now);
                    cutoff.setDate(cutoff.getDate() - 30);
                    for (const p of successfulPayments) {
                        const date = new Date(p.timestamp);
                        if (date < cutoff) continue;
                        const key = date.toISOString().slice(0, 10);
                        if (key in buckets) buckets[key] += p.amount;
                    }
                    return Object.entries(buckets).map(([date, volume]) => ({
                        date,
                        volume: parseFloat(volume.toFixed(2)),
                    }));
                })(),
            },
        });
    } catch (error: any) {
        console.error('Admin stats error:', error);
        return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }
}
