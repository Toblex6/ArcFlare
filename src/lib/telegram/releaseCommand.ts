// src/lib/telegram/releaseCommand.ts
//
// /release <jobId> [PIN] for Telegram workers: the selected worker's
// confirmation that releases a client-approved FlareHQ Job from
// FlareHQEscrow to the worker's own wallet. Pure over injected deps so the
// whole decision table runs without DB, RPC or funds; botHandlers.ts wires
// the real deps (the REAL /api/flarehq-jobs/[id]/release route).
//
// Authority stays in the route: requireFlareHQJobActor (provider only),
// requireConsumerStepUpForActor (PIN, lockout, rate limit) and the on-chain
// dual-confirmation check. The checks here only produce clearer replies.
//
// The PIN is passed to callRelease once and is never logged, stored or
// echoed. Every reply and error string goes through redactPin.

import { formatJobUnits } from "@/lib/jobs/flarehqJob";

// FlareHQEscrow FEE_BPS / BPS_DENOMINATOR (contracts/FlareHQEscrow.sol).
export const RELEASE_FEE_BPS = 25n;

export interface ReleaseJob {
  id: string;
  seq: number;
  status: string;
  providerAddress: string | null;
  budget: unknown;
}

export interface ReleaseRouteResult {
  status: number;
  data: any;
}

export interface ReleaseDeps {
  getSession(telegramUserId: string): Promise<{ walletAddress: string } | null>;
  findJob(ref: string): Promise<ReleaseJob | null>;
  callRelease(input: { telegramUserId: string; walletAddress: string; jobId: string; pin?: string }): Promise<ReleaseRouteResult>;
  explorerTxUrl(txHash: string): string;
}

export interface ParsedReleaseArgs {
  jobRef?: string;
  pin?: string;
  // True when the message carried anything after the job id. That token is
  // treated as a PIN attempt: the message gets deleted even if it is malformed.
  pinSupplied: boolean;
  pinMalformed: boolean;
}

export const RELEASE_USAGE = "Usage: /release <jobId> [PIN], for example /release job12 1234";

export function parseReleaseArgs(args: string[]): ParsedReleaseArgs {
  const [jobRef, rawPin, ...extra] = args;
  if (rawPin === undefined) return { jobRef, pinSupplied: false, pinMalformed: false };
  const candidate = rawPin.replace(/^pin=/i, "");
  const valid = extra.length === 0 && /^\d{4,6}$/.test(candidate);
  return { jobRef, pin: valid ? candidate : undefined, pinSupplied: true, pinMalformed: !valid };
}

export function redactPin(text: string, pin?: string): string {
  if (!pin) return text;
  return text.split(pin).join("[redacted]");
}

export function releaseSplit(budget: unknown): { gross: bigint; fee: bigint; net: bigint } | null {
  try {
    const gross = BigInt(String(budget));
    if (gross <= 0n) return null;
    const fee = (gross * RELEASE_FEE_BPS) / 10_000n;
    return { gross, fee, net: gross - fee };
  } catch {
    return null;
  }
}

const NOT_READY: Record<string, string> = {
  OPEN: "is still open. Payment can be released after you are selected, the client funds the job and approves your work.",
  SELECTED: "isn't funded yet. Wait for the client to fund it, then deliver with /deliver.",
  FUNDED: "has no delivery yet. Send your work with /deliver first.",
  DISPUTED: "is in dispute. The payment stays held until the dispute is resolved.",
  REFUNDED: "was refunded to the client, so there is no payment to release.",
  CANCELLED: "was cancelled, so there is no payment to release.",
};

export async function runRelease(
  deps: ReleaseDeps,
  telegramUserId: string,
  jobRef: string,
  pin?: string
): Promise<string> {
  const session = await deps.getSession(telegramUserId);
  if (!session) return "You need to /start first.";

  const job = await deps.findJob(jobRef);
  if (!job) return `Job ${jobRef} not found. Use /history to see your jobs.`;
  const label = `job${job.seq}`;

  if (!job.providerAddress || job.providerAddress.toLowerCase() !== session.walletAddress.toLowerCase()) {
    return `Only the worker selected for ${label} can release its payment.`;
  }
  if (job.status === "COMPLETED") return `Payment for ${label} was already released. Check /balance.`;
  if (job.status !== "SUBMITTED") return `${label} ${NOT_READY[job.status] ?? `can't be released while it is ${job.status}.`}`;

  let result: ReleaseRouteResult;
  try {
    result = await deps.callRelease({ telegramUserId, walletAddress: session.walletAddress, jobId: job.id, pin });
  } catch (err) {
    return redactPin(`Couldn't release the payment for ${label}: ${(err as Error)?.message ?? "unknown error"}. Please try again.`, pin);
  }

  const { status, data } = result;
  const code = String(data?.code ?? "");
  const error = String(data?.error ?? "");

  if (status === 200 && data?.success) {
    if (data.replayed) return `Payment for ${label} was already released. Check /balance.`;
    const split = releaseSplit(job.budget);
    const amounts = split
      ? `You received ${formatJobUnits(split.net)} USDC (${formatJobUnits(split.gross)} USDC minus the 0.25% fee of ${formatJobUnits(split.fee)} USDC).`
      : "The payment, minus the 0.25% fee, is in your FlareHQ balance.";
    const tx = typeof data.txHash === "string" && data.txHash ? `\nTx: ${deps.explorerTxUrl(data.txHash)}` : "";
    return `Payment released for ${label}. ${amounts}${tx}\nCheck it with /balance.`;
  }

  if (code === "STEP_UP_REQUIRED") return `Releasing payment needs your payment PIN. Send /release ${label} <PIN>.`;
  if (code === "STEP_UP_FAILED") {
    const left = Number(data?.remainingAttempts);
    const suffix = Number.isFinite(left) ? ` ${left} ${left === 1 ? "attempt" : "attempts"} left before PIN actions lock for 15 minutes.` : "";
    return `Wrong payment PIN.${suffix}`;
  }
  if (code === "STEP_UP_LOCKED" || status === 423) return "Too many wrong PIN attempts. PIN actions are locked for 15 minutes. Try again later.";
  if (status === 429) return "Too many attempts. Wait a minute, then try again.";
  if (status === 401 || status === 403) return `Only the worker selected for ${label} can release its payment.`;
  if (status === 409 && /must approve/i.test(error)) {
    return `The client hasn't approved your delivery for ${label} yet. You can release the payment once they approve.`;
  }
  if (status === 409 && /COMPLETED/.test(error)) return `Payment for ${label} was already released. Check /balance.`;
  if (status === 422) {
    return `The release for ${label} isn't confirmed on-chain yet. Check /history in a few minutes. If it hasn't completed, send /release again.`;
  }
  if (status === 503) return "Jobs are temporarily unavailable. Please try again later.";
  return redactPin(`Couldn't release the payment for ${label}: ${error || `error ${status}`}`, pin);
}
