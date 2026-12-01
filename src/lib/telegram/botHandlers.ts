/**
 * botHandlers.ts
 *
 * Command logic for the Telegram bot. Wallet address is never shown to
 * the user until they explicitly request withdrawal — everything else
 * (apply, deliver, check balance in USD terms) works without ever
 * surfacing an address, per the original product intent.
 *
 * This file does NOT call the Telegram API directly for sending messages
 * — it returns plain { text, ... } objects. The webhook route (below)
 * owns actual message-sending, keeping this file testable without a live
 * bot connection.
 *
 * Wiring notes (what each handler actually calls):
 *  - /jobs, /apply, /deliver, /history → FlareHQ Jobs (FlareHQJob, backed by
 *    FlareHQEscrow). /apply and /deliver call the REAL
 *    src/app/api/flarehq-jobs/[id]/{apply,submit} routes with a
 *    consumer_token cookie, so verifyCallerControlsAddress() decides who may
 *    act. Neither moves funds; the client funds and approves on the web.
 *    Job ids are `job<N>` (FlareHQJob.seq); the raw cuid is also accepted.
 *  - /release → the REAL src/app/api/flarehq-jobs/[id]/release route (the
 *    worker's second confirmation, after client approval). Logic and replies
 *    live in src/lib/telegram/releaseCommand.ts.
 *  - /balance → getUsdcBalance() from src/lib/wallet/usdcBalance.ts
 *    (same logic as /api/consumer/balance).
 *  - /withdraw → two-step: /withdraw stores a DB-backed intent
 *    (TelegramWithdrawalIntent, 15-minute TTL), /confirm executes via
 *    transferUsdc() from src/lib/circle/transfers.ts (the settlement
 *    Path B transfer pattern). A withdrawal NEVER executes on the first
 *    message.
 *  - handleAccept (ERC-8183) and handleGasRetry are kept but no longer
 *    dispatched: ERC-8183 is not on Arc mainnet, and mainnet gas is covered
 *    by Circle Gas Station.
 */

import { authenticateOrCreateTelegramConsumer, getTelegramConsumerSession } from '@/lib/telegram/telegramAuth';
import { retryGasSponsorship } from '@/lib/wallet/circleWalletProvisioning';
import { prisma } from '@/lib/prisma';
import { getUsdcBalance } from '@/lib/wallet/usdcBalance';
import { transferUsdc } from '@/lib/circle/transfers';
import { resolveConsumerWallet, requireServerSigning, ConsumerFeatureError } from '@/src/lib/auth/consumerWallet';
import { issueConsumerSessionToken } from '@/src/lib/auth/consumerSession';
import { CONSUMER_PIN_HEADER, verifyConsumerPinForBot } from '@/lib/auth/consumerStepUp';
import { NextRequest } from 'next/server';
import { formatJobUnits } from '@/lib/jobs/flarehqJob';
import { explorerTxUrl } from "@/lib/config/network";
import { runRelease } from '@/lib/telegram/releaseCommand';

export interface BotReply {
  text: string;
  parseMode?: 'Markdown' | 'HTML';
}

const AMOUNT_RE = /^\d+(\.\d{1,6})?$/;
const WITHDRAWAL_TTL_MS = 15 * 60 * 1000;

// Step-up PIN plumbing for bot commands that reach value-moving or
// account-control routes. The PIN is used immediately for one verification
// and never stored, logged, or echoed. Commands accept it as an explicit
// `pin=XXXX` token (unambiguous — never position-guessed, so a wrong guess
// can never burn a lockout attempt on a misparsed amount).
export function extractTrailingPinToken(parts: string[]): { rest: string[]; pin?: string } {
  const rest = [...parts];
  let pin: string | undefined;
  const idx = rest.findIndex((p) => /^pin=\d{4,6}$/.test(p));
  if (idx >= 0) pin = rest.splice(idx, 1)[0].slice(4);
  return { rest, pin };
}

function stepUpReply(code: unknown): string | null {
  const c = String(code ?? "");
  if (c === "STEP_UP_REQUIRED") return `This action needs your payment PIN. Resend with pin=XXXX appended (e.g. pin=1234). Set one in Flow: Wallet security → Set payment PIN.`;
  if (c === "STEP_UP_FAILED") return `Wrong payment PIN. Check it in Flow and try again.`;
  if (c === "STEP_UP_LOCKED") return `Too many wrong attempts — step-up is locked for a while. Try again later.`;
  return null;
}

/**
 * /start — first contact. Creates the account + wallet if new, greets
 * back if returning. Never mentions "wallet" or shows an address.
 */
export async function handleStart(telegramUserId: string, displayName: string): Promise<BotReply> {
  const auth = await authenticateOrCreateTelegramConsumer(telegramUserId, displayName);

  if (auth.isNewAccount) {
    return {
      text:
        `Welcome, ${displayName}! You're all set up.\n\n` +
        `You can now apply to jobs, deliver work, and get paid — no setup needed.\n\n` +
        `Type /jobs to see what's available, or /help for all commands.`,
    };
  }

  return {
    text: `Welcome back, ${displayName}. Type /jobs to browse open work, or /help for commands.`,
  };
}

/**
 * FlareHQ Jobs lookup by human id (`job<N>` → FlareHQJob.seq) or raw cuid.
 * Never throws on odd input: out-of-range seq values return null instead of
 * reaching Prisma's int4 column.
 */
async function findFlareHQJob(ref: string): Promise<any | null> {
  const trimmed = ref.trim();
  const seqMatch = /^job(\d{1,10})$/i.exec(trimmed);
  try {
    if (seqMatch) {
      const seq = Number(seqMatch[1]);
      if (!Number.isSafeInteger(seq) || seq < 1 || seq > 2_147_483_647) return null;
      return await (prisma as any).flareHQJob.findUnique({ where: { seq } });
    }
    if (!/^[a-z0-9]{20,40}$/i.test(trimmed)) return null;
    return await (prisma as any).flareHQJob.findUnique({ where: { id: trimmed } });
  } catch {
    return null;
  }
}

function jobLabel(job: { seq: number }): string {
  return `job${job.seq}`;
}

function jobAmount(units: unknown): string {
  try { return formatJobUnits(BigInt(String(units))); } catch { return '?'; }
}

// Strips one layer of matching surrounding quotes from a Telegram pitch, so
// `/apply job112 "I can build this"` stores the pitch without the quotes.
function stripQuotes(text: string): string {
  const t = text.trim();
  if (t.length >= 2) {
    const first = t[0];
    const last = t[t.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return t.slice(1, -1).trim();
    }
  }
  return t;
}

// A request to a real FlareHQ Jobs route as this Telegram worker. The route
// itself runs verifyCallerControlsAddress() against the consumer session.
async function consumerRouteRequest(account: any, path: string, body: unknown, extraHeaders: Record<string, string> = {}): Promise<NextRequest> {
  // M4: bind the token to the account's current sessionVersion.
  const token = await issueConsumerSessionToken(account.id, account.walletAddress, (account as any).sessionVersion ?? 0);
  return new NextRequest(`http://internal${path}`, {
    method: 'POST',
    headers: { ...extraHeaders, cookie: `consumer_token=${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/**
 * /apply <jobId> <pitch> — applies to an OPEN FlareHQ Job as the worker's
 * own wallet. The applicant address always comes from the Telegram consumer
 * session, never from the message.
 */
export async function handleApply(
  telegramUserId: string,
  jobId: string,
  pitchText: string
): Promise<BotReply> {
  const session = await getTelegramConsumerSession(telegramUserId);
  if (!session) {
    return { text: `You need to /start first before applying to jobs.` };
  }
  const cleanedPitch = stripQuotes(pitchText || "");
  if (!cleanedPitch) {
    return { text: `Please provide a pitch after the job id, e.g. /apply ${jobId} "I can deliver in 2 days" — put your pitch in quotes.` };
  }

  const job = await findFlareHQJob(jobId);
  if (!job) return { text: `Job ${jobId} not found. Use /jobs to see open work.` };
  const label = jobLabel(job);
  if (job.status !== 'OPEN') {
    return { text: `${label} is no longer open for applications.` };
  }

  const account = await prisma.consumerAccount.findUnique({ where: { walletAddress: session.walletAddress } });
  if (!account) return { text: `You need to /start first before applying to jobs.` };

  try {
    const { POST } = await import('@/app/api/flarehq-jobs/[id]/apply/route');
    const request = await consumerRouteRequest(account, `/api/flarehq-jobs/${job.id}/apply`, {
      applicantAddress: account.walletAddress,
      pitch: cleanedPitch,
    });
    const res = await POST(request, { params: Promise.resolve({ id: job.id }) });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.success) {
      return { text: `Application sent for ${label}. If the client picks you and funds the job, you can deliver with /deliver ${label}.` };
    }
    if (res.status === 409 && /already applied/i.test(String(data?.error ?? ''))) {
      return { text: `You've already applied to ${label}.` };
    }
    if (res.status === 503) return { text: `Jobs are temporarily unavailable. Please try again later.` };
    return { text: `Couldn't submit your application: ${data?.error ?? `error ${res.status}`}` };
  } catch (err) {
    return { text: `Couldn't submit your application: ${(err as Error).message}` };
  }
}

/**
 * /jobs — lists OPEN FlareHQ Jobs, the only jobs that accept applications.
 * Plain text on purpose: job titles are user-written and could break
 * Telegram Markdown parsing.
 */
export async function handleListJobs(): Promise<BotReply> {
  const jobs = await (prisma as any).flareHQJob.findMany({
    where: { status: 'OPEN' },
    take: 10,
    orderBy: { createdAt: 'desc' },
  });

  if (jobs.length === 0) {
    return { text: `No open jobs right now. Check back soon.` };
  }

  const lines = jobs.map((j: any) => {
    const title = j.title || j.description?.slice(0, 50) || 'Untitled';
    return `• ${title} — ${jobAmount(j.budget)} USDC\n  /apply ${jobLabel(j)} "<your pitch>"`;
  });
  return { text: `Open jobs:\n\n${lines.join('\n\n')}` };
}

/**
 * /accept <jobId> [amount] — provider-side budget authorization.
 * Calls the REAL /api/jobs/[jobId]/accept route (src/app/api/jobs/[jobId]/accept/
 * route.ts) through its auth wrapper (withApiKeyOrAnySession, which admits
 * consumer_token sessions) with a consumer_token cookie. No bypass: job lookup,
 * providerSCA match, verifyCallerControlsAddress, provider policy and the Circle
 * setBudget tx all happen inside the route. The wallet id is resolved from the
 * DB (ConsumerAccount/AgentRegistry) by the route — never from this command.
 *
 * Amount is optional: the route prefers the job's intended budget (persisted at
 * hire time); a supplied amount is used only when the job has none.
 */
export async function handleAccept(
  telegramUserId: string,
  jobId: string,
  amount?: string,
  pin?: string
): Promise<BotReply> {
  const session = await getTelegramConsumerSession(telegramUserId);
  if (!session) {
    return { text: `You need to /start first.` };
  }

  if (!/^\d+$/.test(jobId)) {
    return { text: `Invalid job id. Usage: /accept <jobId> [amount]` };
  }

  if (amount !== undefined && amount !== '') {
    if (!AMOUNT_RE.test(amount) || Number(amount) <= 0) {
      return { text: `Invalid amount. Use a positive number with up to 6 decimals, e.g. /accept ${jobId} 1.5` };
    }
  }

  const account = await prisma.consumerAccount.findUnique({ where: { walletAddress: session.walletAddress } });
  // H8: canonical custody check (presence alone is not authority — the
  // accept route re-verifies live before anything signs).
  if (!account || !resolveConsumerWallet(account)?.canServerSign) {
    return { text: `Your account has no Circle wallet to sign the budget.` };
  }

  try {
    const { POST } = await import('@/app/api/jobs/[jobId]/accept/route');
    // M4: bind the token to the account's current sessionVersion.
    const token = await issueConsumerSessionToken(account.id, account.walletAddress, (account as any).sessionVersion ?? 0);
    const headers: Record<string, string> = { cookie: `consumer_token=${token}`, 'content-type': 'application/json' };
    // Forward the step-up credential (if supplied) so the route's canonical
    // gate sees the same proof — the PIN travels in the header only.
    if (pin) headers[CONSUMER_PIN_HEADER] = pin;
    const request = new NextRequest(`http://internal/api/jobs/${jobId}/accept`, {
      method: 'POST',
      headers,
      body: JSON.stringify(amount !== undefined && amount !== '' ? { budget: amount } : {}),
    });

    const res = await POST(request, { params: Promise.resolve({ jobId }) });
    const data = await res.json();

    if (!res.ok) {
      if (data?.replayed) {
        return { text: `Job #${jobId} already has its budget set (${data.budget ?? '?'} USDC) — nothing more to do.` };
      }
      const stepUpMessage = stepUpReply(data?.code);
      if (stepUpMessage) return { text: stepUpMessage };
      const message = String(data?.error ?? `error ${res.status}`);
      if (res.status === 403) {
        return { text: `You can only accept jobs assigned to your wallet.` };
      }
      return { text: `Couldn't accept job #${jobId}: ${message}` };
    }

    if (data?.replayed) {
      return { text: `Job #${jobId} already has its budget set (${data.budget ?? '?'} USDC).` };
    }

    return {
      text:
        `Budget set for job #${jobId} (${data.budget ?? '?'} USDC).\n` +
        `Tx: ${explorerTxUrl(data.txHash)}\n` +
        `The client can now fund the escrow.`,
    };
  } catch (err) {
    return { text: `Couldn't accept job #${jobId}: ${(err as Error).message}` };
  }
}

/**
 * /deliver <jobId> <submission text/link> — submits work for a FUNDED
 * FlareHQ Job through the REAL src/app/api/flarehq-jobs/[id]/submit route.
 * The route checks that this worker is the selected provider. No funds move;
 * the client reviews and approves on the web, then the worker sends /release.
 */
export async function handleDeliver(
  telegramUserId: string,
  jobId: string,
  submissionText: string
): Promise<BotReply> {
  const session = await getTelegramConsumerSession(telegramUserId);
  if (!session) {
    return { text: `You need to /start first.` };
  }
  const deliverable = submissionText.trim();
  if (!deliverable) return { text: `Usage: /deliver <jobId> <link or description>` };

  const job = await findFlareHQJob(jobId);
  if (!job) return { text: `Job ${jobId} not found. Use /history to see your jobs.` };
  const label = jobLabel(job);

  try {
    const account = await prisma.consumerAccount.findUnique({ where: { walletAddress: session.walletAddress } });
    if (!account) return { text: `You need to /start first.` };

    const { POST } = await import('@/app/api/flarehq-jobs/[id]/submit/route');
    const request = await consumerRouteRequest(account, `/api/flarehq-jobs/${job.id}/submit`, { deliverable });
    const res = await POST(request, { params: Promise.resolve({ id: job.id }) });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.success) {
      return { text: `Work delivered for ${label}. The client will review it. Once they approve, send /release ${label} to receive your payment.` };
    }
    if (res.status === 403 || (res.status === 409 && /No provider/i.test(String(data?.error ?? '')))) {
      return { text: `Only the worker selected for ${label} can deliver it.` };
    }
    if (res.status === 409) {
      return { text: `${label} can't take a delivery right now. Work is delivered after the client has funded the job.` };
    }
    if (res.status === 503) return { text: `Jobs are temporarily unavailable. Please try again later.` };
    return { text: `Couldn't submit your work: ${data?.error ?? `error ${res.status}`}` };
  } catch (err) {
    return { text: `Couldn't submit your work: ${(err as Error).message}` };
  }
}

/**
 * /release <jobId> [PIN] — the selected worker's confirmation that releases a
 * client-approved FlareHQ Job to the worker's own wallet. Calls the REAL
 * src/app/api/flarehq-jobs/[id]/release route, which enforces provider-only
 * access, the consumer step-up PIN (lockout + "withdraw" rate limit) and the
 * on-chain dual confirmation. The PIN travels only in the x-consumer-pin header.
 */
export async function handleRelease(telegramUserId: string, jobId: string, pin?: string): Promise<BotReply> {
  const text = await runRelease(
    {
      getSession: getTelegramConsumerSession,
      findJob: findFlareHQJob,
      explorerTxUrl,
      async callRelease({ walletAddress, jobId: id, pin: releasePin }) {
        const account = await prisma.consumerAccount.findUnique({ where: { walletAddress } });
        if (!account) return { status: 401, data: { success: false, error: 'Sign in required.' } };
        const headers: Record<string, string> = {
          // Per-worker rate-limit bucket. Server-set on an internal request,
          // so the Telegram user can't spoof it.
          'x-forwarded-for': `telegram:${telegramUserId}`,
        };
        if (releasePin) headers[CONSUMER_PIN_HEADER] = releasePin;
        const request = await consumerRouteRequest(account, `/api/flarehq-jobs/${id}/release`, {}, headers);
        const { POST } = await import('@/app/api/flarehq-jobs/[id]/release/route');
        const res = await POST(request, { params: Promise.resolve({ id }) });
        return { status: res.status, data: await res.json().catch(() => ({})) };
      },
    },
    telegramUserId,
    jobId,
    pin
  );
  return { text };
}

/**
 * /balance — shows the USDC balance, never the raw wallet address.
 * Reuses the same on-chain lookup as the consumer dashboard's
 * /api/consumer/balance route (getUsdcBalance).
 */
export async function handleBalance(telegramUserId: string): Promise<BotReply> {
  const session = await getTelegramConsumerSession(telegramUserId);
  if (!session) {
    return { text: `You need to /start first.` };
  }
  try {
    const balance = await getUsdcBalance(session.walletAddress);
    return { text: `Your balance: $${balance.toFixed(2)} USDC` };
  } catch {
    return { text: `Couldn't fetch your balance right now. Try again shortly.` };
  }
}

/**
 * /withdraw <destination address> [amount] — the ONLY command that ever
 * surfaces or asks about a wallet address, per the original product
 * intent ("the word wallet never comes up until you withdraw").
 *
 * CONFIRMATION STEP (deliberate): the first /withdraw only STORES a
 * DB-backed intent (TelegramWithdrawalIntent, 15-minute TTL). Nothing
 * moves until the user sends /confirm — a single stray message can
 * never move funds. /cancel clears the intent.
 */
export async function handleWithdraw(
  telegramUserId: string,
  destinationAddress: string,
  amount?: string
): Promise<BotReply> {
  const session = await getTelegramConsumerSession(telegramUserId);
  if (!session) {
    return { text: `You need to /start first.` };
  }

  if (!/^0x[a-fA-F0-9]{40}$/.test(destinationAddress)) {
    return { text: `That doesn't look like a valid wallet address. Please double-check and try again.` };
  }

  let amountValue = 'ALL';
  if (amount !== undefined && amount !== '') {
    if (!AMOUNT_RE.test(amount) || Number(amount) <= 0) {
      return { text: `Invalid amount. Use a positive number with up to 6 decimals, e.g. /withdraw 0x… 5.5` };
    }
    amountValue = amount;
  }

  await prisma.telegramWithdrawalIntent.upsert({
    where: { telegramUserId },
    create: { telegramUserId, destinationAddress, amount: amountValue },
    update: { destinationAddress, amount: amountValue, createdAt: new Date() },
  });

  const amountText = amountValue === 'ALL' ? 'your full balance' : `${amountValue} USDC`;
  return {
    text:
      `Withdrawal requested: ${amountText} → \`${destinationAddress}\`.\n\n` +
      `To execute it, send /confirm within 15 minutes. /cancel aborts.`,
    parseMode: 'Markdown',
  };
}

/**
 * /confirm — executes a previously stored withdrawal intent (see
 * handleWithdraw). The transfer itself reuses the settlement engine's
 * transfer pattern (transferUsdc in src/lib/circle/transfers.ts).
 *
 * DOUBLE-WITHDRAWAL PROTECTION (H6): Telegram retries undelivered webhook
 * POSTs with the SAME update_id, so /confirm can arrive twice. The intent
 * row is claimed ATOMICALLY first (status PENDING → EXECUTING via a
 * conditional updateMany — exactly one /confirm wins the claim), the
 * transfer carries a deterministic Circle idempotency key derived from the
 * intent, and the intent is deleted only after the transfer confirms.
 * A retry during an in-flight transfer gets "already processing" instead
 * of a second transfer; a failed transfer rolls the intent back to
 * PENDING so the user can retry.
 */
export async function handleConfirmWithdraw(telegramUserId: string, pin?: string): Promise<BotReply> {
  const intent = await prisma.telegramWithdrawalIntent.findUnique({ where: { telegramUserId } });
  if (!intent) {
    return { text: `No pending withdrawal. Start one with /withdraw <address> [amount].` };
  }

  if (Date.now() - intent.createdAt.getTime() > WITHDRAWAL_TTL_MS) {
    await prisma.telegramWithdrawalIntent.delete({ where: { telegramUserId } });
    return { text: `That withdrawal request expired. Send /withdraw <address> [amount] to start a new one.` };
  }

  // Consumer step-up (Stage 2): executing a withdrawal moves funds. When a
  // payment PIN is enrolled, /confirm requires it (/confirm <PIN>) — checked
  // through the same canonical credential implementation as the HTTP helper
  // (same hash, same counters, same lockout). The PIN is used for this one
  // verification only and is never stored, logged, or echoed.
  const confirmAccount = await prisma.consumerAccount.findFirst({ where: { telegramUserId } });
  if (confirmAccount?.pinHash) {
    const pinCheck = await verifyConsumerPinForBot(confirmAccount.id, pin);
    if (!pinCheck.ok) {
      return {
        text: pinCheck.locked
          ? `Too many wrong attempts — step-up is locked for a while. Try again later.`
          : `This withdrawal needs your payment PIN. Send /confirm <PIN> within 15 minutes.`,
      };
    }
  }

  // Atomic claim: exactly one /confirm (or webhook retry) may execute the
  // transfer. A claim failure means another attempt is in flight.
  const claim = await prisma.telegramWithdrawalIntent.updateMany({
    where: { telegramUserId, status: 'PENDING' },
    data: { status: 'EXECUTING' },
  });
  if (claim.count === 0) {
    return { text: `That withdrawal is already being processed. It will land on-chain shortly.` };
  }

  const account = await prisma.consumerAccount.findFirst({ where: { telegramUserId } });
  // H8: custody is decided by the canonical resolver + server-signing gate —
  // circleWalletId presence alone is NOT authority. EXTERNAL rows (or CIRCLE
  // rows missing their binding) fail closed here and never reach transferUsdc.
  // Invariant (regression-tested): no EXTERNAL row may carry circleWalletId.
  let signing: { walletAddress: string; circleWalletId: string };
  try {
    signing = requireServerSigning(resolveConsumerWallet(account));
  } catch (e: any) {
    await prisma.telegramWithdrawalIntent.delete({ where: { telegramUserId } }).catch(() => {});
    if (e instanceof ConsumerFeatureError) {
      return { text: `${e.message} — withdrawals aren't available for this account.` };
    }
    return { text: `Your account has no Circle wallet — withdrawals aren't available for this account.` };
  }

  let amount = intent.amount;
  if (amount === 'ALL') {
    const balance = await getUsdcBalance(signing.walletAddress);
    if (balance <= 0) {
      await prisma.telegramWithdrawalIntent.delete({ where: { telegramUserId } });
      return { text: `You have no USDC balance to withdraw.` };
    }
    amount = balance.toFixed(6);
  }

  try {
    const { arcTxHash, circleTxId } = await transferUsdc({
      walletId: signing.circleWalletId,
      walletAddress: signing.walletAddress,
      destinationAddress: intent.destinationAddress,
      amount,
      idempotencyKey: `telegram-withdraw-${telegramUserId}-${intent.createdAt.getTime()}`,
    });
    await prisma.telegramWithdrawalIntent.delete({ where: { telegramUserId } });
    return {
      text:
        `Withdrawn ${amount} USDC to \`${intent.destinationAddress}\`.\n` +
        `Tx: ${explorerTxUrl(arcTxHash)}\n` +
        `(Circle tx ${circleTxId})`,
      parseMode: 'Markdown',
    };
  } catch (err) {
    // Roll the claim back so the user can retry (/confirm again) — only a
    // failure releases the intent; a retry mid-flight never re-transfers.
    await prisma.telegramWithdrawalIntent
      .updateMany({ where: { telegramUserId, status: 'EXECUTING' }, data: { status: 'PENDING' } })
      .catch(() => {});
    return { text: `Withdrawal failed: ${(err as Error).message} — send /confirm again to retry, or /cancel.` };
  }
}

/**
 * /cancel — clears any pending withdrawal intent without moving funds.
 */
export async function handleCancelWithdraw(telegramUserId: string): Promise<BotReply> {
  const deleted = await prisma.telegramWithdrawalIntent.deleteMany({ where: { telegramUserId } });
  return deleted.count > 0
    ? { text: `Withdrawal cancelled. No funds moved.` }
    : { text: `No pending withdrawal to cancel.` };
}

export async function handleHelp(): Promise<BotReply> {
  return {
    text:
      `Commands:\n` +
      `/jobs — see open jobs\n` +
      `/apply <jobId> "<your pitch>" — apply to a job (put your pitch in quotes, e.g. /apply job12 "I can build this")\n` +
      `/deliver <jobId> <link/text> — submit your work once the client has funded the job\n` +
      `/release <jobId> [PIN] — receive your payment after the client approves (PIN required when set)\n` +
      `/history — your active jobs, completed jobs and what you were paid\n` +
      `/balance — check your balance\n` +
      `/withdraw <address> [amount] — withdraw funds to your own wallet\n` +
      `/confirm [PIN] — execute a pending withdrawal (PIN required when set)\n` +
      `/cancel — cancel a pending withdrawal`,
  };
}

export async function handleGasRetry(telegramUserId: string): Promise<BotReply> {
  try {
    const txHash = await retryGasSponsorship(telegramUserId);
    if (!txHash) return { text: `Network fees are covered automatically. There is nothing to retry.` };
    return { text: `Gas sponsorship retried successfully.` };
  } catch (err) {
    return { text: `Couldn't retry gas sponsorship: ${(err as Error).message}` };
  }
}

const ACTIVE_STATUS_TEXT: Record<string, string> = {
  SELECTED: 'you were selected; waiting for the client to fund it',
  FUNDED: 'funded; deliver your work with /deliver',
  SUBMITTED: 'delivered; once the client approves, send /release to get paid',
};

// FlareHQEscrow releases the job budget minus its 25 bps fee to the worker.
function netOfReleaseFee(units: bigint): bigint {
  return units - (units * 25n) / 10_000n;
}

export async function handleHistory(telegramUserId: string): Promise<BotReply> {
  const session = await getTelegramConsumerSession(telegramUserId);
  if (!session) {
    return { text: `You need to /start first.` };
  }
  try {
    const jobs = await (prisma as any).flareHQJob.findMany({
      where: { providerAddress: { equals: session.walletAddress, mode: 'insensitive' }, status: 'COMPLETED' },
      take: 10,
      orderBy: { completedAt: 'desc' },
    });
    const active = await (prisma as any).flareHQJob.findMany({
      where: { providerAddress: { equals: session.walletAddress, mode: 'insensitive' }, status: { in: ['SELECTED', 'FUNDED', 'SUBMITTED'] } },
      take: 10,
      orderBy: { updatedAt: 'desc' },
    });
    const activeText = active.length === 0
      ? ''
      : `Your active jobs:\n${(active as any[]).map((j) => `• ${jobLabel(j)} — ${ACTIVE_STATUS_TEXT[j.status] ?? j.status}`).join('\n')}\n\n`;
    if (jobs.length === 0) {
      return { text: `${activeText}No completed jobs yet. Find work with /jobs, apply with /apply and deliver with /deliver.` };
    }
    let total = 0n;
    const lines = (jobs as any[]).map((j) => {
      let net = 0n;
      try { net = netOfReleaseFee(BigInt(j.budget)); } catch {}
      total += net;
      const title = (j.title || j.description || '').slice(0, 40);
      return `• ${jobLabel(j)} — ${jobAmount(net)} USDC — ${title}`;
    });
    return {
      text: `${activeText}Completed jobs (${jobs.length}):\n${lines.join('\n')}\n\nPaid to you across these jobs: ${jobAmount(total)} USDC`,
    };
  } catch (err) {
    return { text: `Couldn't fetch history: ${(err as Error).message}` };
  }
}
