// src/lib/agents/spendLimitEnforcer.ts
//
// LIVE version of the spend-limit pre-flight used to sit in stubs/dead-code/.
// The trust primitive is ArcFlareSpendLimit.sol's on-chain per-address cap:
// nothing a backend bug or compromised API key can bypass. This file is the
// backend-facing pre-flight wrapper around that contract.
//
// Scope note (payroll wiring, Batch 5): only the on-chain cap layer engages
// for payroll — fundPayrollViaX402 passes no taskId/counterparty, so the
// per-task/per-counterparty backend caps documented in the dead-code version
// are intentionally not re-created here (no schema for them, and payroll is a
// single-funder flow). If those are ever needed again, they go on top of this
// file without touching the contract.

import { Contract } from "ethers";
import { getRelayerSigner } from "@/lib/wallet/jobEscrowClient";
import { prisma } from "@/lib/prisma";
import { getArcChain } from "@/lib/config/network";
import { assertMainnetOperationContract } from '@/lib/wallet/mainnetOperationGuard';

const SPEND_LIMIT_CONTRACT_ADDRESS = process.env.SPEND_LIMIT_CONTRACT_ADDRESS ?? "";

// ── H3 default limit ──────────────────────────────────────────────────────────
// A freshly provisioned agent payment EOA must NEVER sit in the contract's
// "no limit configured = no cap enforced" state (the bootstrap first-caller-
// becomes-owner slot is exactly what an attacker would front-run). Every new
// agent wallet gets an explicit default cap signed by the RELAYER the moment
// it is created — the relayer becomes the limit owner, an attacker can no
// longer bootstrap, and the agent is never uncapped by default. Merchants
// then raise/lower the cap via POST /api/agents/[id]/policy (owner-gated).
// Product decision: 100 USDC per 24h rolling window (fail-safe default; the
// merchant raises it explicitly for larger flows).
export const DEFAULT_AGENT_SPEND_CAP_USDC = 100;
export const DEFAULT_AGENT_SPEND_WINDOW_SECONDS = 24 * 60 * 60;

// ── H4 fail-closed suspension bookkeeping ────────────────────────────────────
// If the default setLimit can't be confirmed on-chain, the wallet must NOT
// sit uncapped in the contract's "no limit configured = no cap enforced"
// state. It is marked SUSPENDED until getLimit proves owner==relayer &&
// active; the suspension is consulted by checkSpendAllowed BEFORE any spend.
const SUSPENSION_MAX_ATTEMPTS = 3;
const SUSPENSION_RETRY_DELAY_MS = 1_500;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

const suspendedCache = new Set<string>();

export async function isAgentSuspended(agentAddress: string): Promise<boolean> {
  const key = agentAddress.toLowerCase();
  if (suspendedCache.has(key)) return true;
  try {
    const row = await prisma.stuckSettlement.findFirst({
      where: {
        agentAddress,
        jobCriteriaId: "agent-wallet-provisioning-suspended",
        status: "PENDING_REVIEW",
      },
    });
    if (row) suspendedCache.add(key);
    return !!row;
  } catch (e: any) {
    console.error("[spendLimitEnforcer] suspension lookup failed (fail-closed):", e?.message ?? e);
    return true; // fail closed — can't prove unsuspended
  }
}

async function suspendAgent(
  agentAddress: string,
  failureReason: string
): Promise<void> {
  const key = agentAddress.toLowerCase();
  suspendedCache.add(key);
  await prisma.stuckSettlement
    .create({
      data: {
        agentAddress,
        amount: "0",
        jobCriteriaId: "agent-wallet-provisioning-suspended",
        gatewayRef: "none",
        settlementTxHash: "none",
        failureReason,
        status: "PENDING_REVIEW",
      },
    })
    .catch((e: any) =>
      console.error("[spendLimitEnforcer] suspension row failed:", e?.message ?? e)
    );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SPEND_LIMIT_ABI = [
  "function wouldExceedLimit(address agent, uint256 amount) external view returns (bool)",
  "function checkAndRecordSpend(address agent, uint256 amount) external",
  "function getLimit(address agent) external view returns (tuple(uint256 capPerWindow,uint256 windowSeconds,uint256 windowStart,uint256 spentInWindow,address owner,bool active))",
  "function setLimit(address agent, uint256 capPerWindow, uint256 windowSeconds) external",
];

export function getSpendLimitContract(): Contract {
  if (!SPEND_LIMIT_CONTRACT_ADDRESS) {
    throw new Error("SPEND_LIMIT_CONTRACT_ADDRESS is not configured — deploy ArcFlareSpendLimit.sol first");
  }
  return new Contract(SPEND_LIMIT_CONTRACT_ADDRESS, SPEND_LIMIT_ABI, getRelayerSigner());
}

/**
 * H3 — secures the bootstrap slot for a NEW agent payment wallet. Called at
 * provisioning time (getOrCreateAgentWallet creation branch). The relayer
 * signs the default setLimit, so the relayer becomes the on-chain limit
 * owner BEFORE any attacker can call setLimit(agent, ...) first and become
 * owner themselves (the contract's first-caller-wins bootstrap). If the
 * slot was already taken by a non-relayer, the default cannot be applied —
 * that's a front-run and is flagged for review; the setAgentPolicy guard
 * will refuse policy changes for that wallet.
 *
 * Never throws to the caller: provisioning must not fail because the chain
 * is flaky. A failure leaves the wallet without a default (rare, and
 * backstopped by the setAgentPolicy front-run guard), logged loudly.
 */
export async function ensureAgentDefaultSpendLimit(agentAddress: string): Promise<void> {
  const relayer = await getRelayerSigner().getAddress();

  // ── Recovery pass (H4): if this wallet is currently SUSPENDED, retry the
  // default setLimit first; only clear the suspension when getLimit
  // PROVES owner==relayer && active. A suspended wallet is never silently
  // reactivated by a failed attempt.
  if (await isAgentSuspended(agentAddress)) {
    const recovered = await trySetDefaultLimit(agentAddress, relayer);
    if (!recovered) {
      console.error(
        `[spendLimitEnforcer] agent ${agentAddress.slice(0, 10)}… remains SUSPENDED — default limit still unconfirmed.`
      );
      return;
    }
    // Recovery proven — clear the suspension row + cache.
    await prisma.stuckSettlement
      .updateMany({
        where: {
          agentAddress,
          jobCriteriaId: "agent-wallet-provisioning-suspended",
          status: "PENDING_REVIEW",
        },
        data: { status: "REFUNDED" }, // terminal "resolved" state for the audit trail
      })
      .catch(() => {});
    suspendedCache.delete(agentAddress.toLowerCase());
  }

  const contract = getSpendLimitContract();
  await assertMainnetOperationContract(SPEND_LIMIT_CONTRACT_ADDRESS, 'recorder', getRelayerSigner());
  const limit = await contract.getLimit(agentAddress);
  if (limit?.owner && limit.owner !== ZERO_ADDRESS) {
    if (limit.owner.toLowerCase() !== relayer.toLowerCase()) {
      console.error(
        `[spendLimitEnforcer] FRONT-RUN: agent ${agentAddress.slice(0, 10)}… limit owner is ${limit.owner}, not the relayer — refusing to touch it.`
      );
      await suspendAgent(
        agentAddress,
        `spend-limit bootstrap front-run: owner is ${limit.owner}, expected the relayer`
      );
    } else if (!limit.active) {
      // Owned by the relayer but deactivated — treat as uncapped-shaped and
      // suspend until an operator reactivates via policy.
      await suspendAgent(
        agentAddress,
        `spend-limit exists but active=false (owner ${limit.owner}) — wallet treated as uncapped, suspended`
      );
    }
    return;
  }

  // No limit configured — the bootstrap slot is open. Attempt the default
  // setLimit with bounded retries; on exhaustion, FAIL CLOSED by suspending
  // the wallet (uncapped-by-default is the state an attacker front-runs).
  const ok = await trySetDefaultLimit(agentAddress, relayer);
  if (!ok) {
    await suspendAgent(
      agentAddress,
      `provisioning failure: default setLimit unconfirmed after ${SUSPENSION_MAX_ATTEMPTS} attempts — wallet suspended rather than left uncapped`
    );
  }
}

/** Bounded-retry attempt to sign + confirm the relayer-owned default limit. */
async function trySetDefaultLimit(
  agentAddress: string,
  relayer: string
): Promise<boolean> {
  for (let attempt = 1; attempt <= SUSPENSION_MAX_ATTEMPTS; attempt++) {
    try {
      const contract = getSpendLimitContract();
      await assertMainnetOperationContract(SPEND_LIMIT_CONTRACT_ADDRESS, 'recorder', getRelayerSigner());
      const cap = BigInt(DEFAULT_AGENT_SPEND_CAP_USDC) * 1_000_000n;
      const tx = await contract.setLimit(agentAddress, cap, BigInt(DEFAULT_AGENT_SPEND_WINDOW_SECONDS));
      await tx.wait();

      // H4: confirmation REQUIRES getLimit to prove owner==relayer && active
      // — a mined tx alone is not acceptance (the recorder/owner ACL could
      // have silently no-oped).
      const limit = await contract.getLimit(agentAddress);
      if (
        limit?.owner &&
        limit.owner.toLowerCase() === relayer.toLowerCase() &&
        limit.active
      ) {
        console.log(
          `[spendLimitEnforcer] default limit set for agent EOA ${agentAddress.slice(0, 10)}… (${DEFAULT_AGENT_SPEND_CAP_USDC} USDC / ${DEFAULT_AGENT_SPEND_WINDOW_SECONDS}s)`
        );
        return true;
      }
      console.error(
        `[spendLimitEnforcer] attempt ${attempt}/${SUSPENSION_MAX_ATTEMPTS}: tx mined but getLimit owner=${limit?.owner} active=${limit?.active} — not accepted`
      );
    } catch (e: any) {
      console.error(
        `[spendLimitEnforcer] attempt ${attempt}/${SUSPENSION_MAX_ATTEMPTS} failed for ${agentAddress.slice(0, 10)}…: ${e?.message ?? e}`
      );
    }
    if (attempt < SUSPENSION_MAX_ATTEMPTS) await sleep(SUSPENSION_RETRY_DELAY_MS);
  }
  return false;
}

export interface SpendCheckParams {
  agentAddress: string;
  amount: bigint;
}

export interface SpendCheckResult {
  allowed: boolean;
  reason?: string;
}

/**
 * Pre-flight — call BEFORE the agent's payment moves (before x402 settlement,
 * so an over-cap agent gets a clean rejection instead of pay-then-fail).
 * `wouldExceedLimit` is a view call; no state changes.
 */
export async function checkSpendAllowed(params: SpendCheckParams): Promise<SpendCheckResult> {
  const { agentAddress, amount } = params;

  // H4 fail-closed: a SUSPENDED wallet (default limit unconfirmed after
  // provisioning retries, or a front-run/bootstrap anomaly) is uncapped by
  // definition — it never passes the pre-flight until the suspension clears.
  if (await isAgentSuspended(agentAddress)) {
    return {
      allowed: false,
      reason: "agent wallet is SUSPENDED (spend limit not confirmed active — provisioning or bootstrap failed)",
    };
  }

  const contract = getSpendLimitContract();
  await assertMainnetOperationContract(SPEND_LIMIT_CONTRACT_ADDRESS, 'recorder', getRelayerSigner());
  const wouldExceed: boolean = await contract.wouldExceedLimit(agentAddress, amount);
  if (wouldExceed) {
    const limit = await contract.getLimit(agentAddress);
    const cap = limit?.capPerWindow ?? 0n;
    const windowSeconds = limit?.windowSeconds ?? 0n;
    return {
      allowed: false,
      reason: `would exceed agent's on-chain spending cap (cap ${cap} per ${windowSeconds}s window)`,
    };
  }

  return { allowed: true };
}

/**
 * Backend bookkeeping AFTER a spend has succeeded on-chain. The on-chain
 * total is already recorded by checkAndRecordSpend() — this writes a durable
 * audit row (PaymentLog) so backend-side queries can see per-agent spend
 * history. Mirrors the role of the dead-code recordSpend (task/counterparty
 * ledgers) without the per-task schema: payroll is a single-funder flow with
 * no taskId/counterparty, so only the on-chain cap layer and this audit row
 * engage — exactly the approved Batch 4-5 design.
 *
 * Fire-and-forget: a failed audit row must never gate the payment outcome.
 */
export async function recordSpend(params: SpendCheckParams): Promise<void> {
  const { agentAddress, amount } = params;
  await prisma.paymentLog
    .create({
      data: {
        reference: `spend_${agentAddress.toLowerCase()}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        amount: Number(amount) / 1e6,
        currency: "USDC",
        chain: `${getArcChain().name} x402`,
        senderEmail: agentAddress,
        merchant: "payroll/x402-spend-record",
        status: "SUCCESS",
        arcTxHash: null,
        gatewayReference: null,
      },
    })
    .catch((e: any) => console.error("[spendLimitEnforcer] recordSpend row failed:", e.message));
}
