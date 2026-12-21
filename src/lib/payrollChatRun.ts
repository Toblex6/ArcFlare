// Client-only orchestration; dependencies are injected so tests never load a
// wallet provider, database, environment file, or live transport.
export interface PayrollChatRecipient {
  name: string;
  address: string;
  amount: number;
}

export interface PayrollChatReceipt {
  label: string;
  amount: number;
  status: string;
  txHash?: string;
  explorerUrl?: string;
}

interface RunDependencies {
  fetch: typeof fetch;
  requestPin: (options: { title: string; description: string; confirmLabel: string }) => Promise<string | null>;
}

class PayrollRequestError extends Error {
  constructor(message: string, readonly stopRun = false) {
    super(message);
  }
}

function failureText(error: unknown): string {
  return error instanceof Error ? error.message : "Payroll request failed.";
}

function summarize(results: PayrollChatReceipt[], expected: number, complete: boolean, batchRef?: string) {
  const successful = results.filter((r) => r.status === "SUCCESS");
  const total = successful.reduce((sum, r) => sum + r.amount, 0);
  const heading = complete ? "✅ Payroll complete" : successful.length > 0 ? "⚠️ Payroll partially completed" : "⚠️ Payroll not completed";
  const details = results.filter((r) => r.status !== "SUCCESS").map((r) => `${r.label}: ${r.status}`);
  return `${heading} — ${successful.length}/${expected} payments succeeded, totalling ${total.toFixed(2)} USDC.${batchRef ? ` Batch ref: ${batchRef}` : ""}${details.length ? `\n${details.join("\n")}` : ""}`;
}

export async function runPayrollChat(
  kind: "consumer" | "merchant",
  recipients: readonly PayrollChatRecipient[],
  deps: RunDependencies,
): Promise<{ ok: boolean; results: PayrollChatReceipt[]; summary: string }> {
  // Freeze the run across the dialog. Never restart the recipient loop after
  // authorization: earlier payments may already have succeeded.
  const contractors = recipients.map((c) => ({ ...c }));
  if (!contractors.length) throw new Error("No contractors to pay.");
  let pin: string | null = null;
  let prompted = false;

  const post = async (url: string, body: object, extraHeaders: Record<string, string> = {}) => {
    const serialized = JSON.stringify(body);
    const attempt = async () => {
      const response = await deps.fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...extraHeaders, ...(pin ? { "x-consumer-pin": pin } : {}) },
        body: serialized,
      });
      return { response, data: await response.json() };
    };
    let { response, data } = await attempt();
    if (data.code === "STEP_UP_REQUIRED" && !prompted) {
      prompted = true;
      pin = await deps.requestPin({
        title: "Authorize payroll",
        description: "Enter your payment PIN to continue this payroll run.",
        confirmLabel: "Authorize",
      });
      if (!pin) throw new PayrollRequestError("Payment PIN cancelled. Remaining payments were not attempted.", true);
      // One replay of this exact request only; no transport-error retries.
      ({ response, data } = await attempt());
    }
    if (!response.ok || !data.success) {
      throw new PayrollRequestError(
        data.error || "Payroll request failed.",
        typeof data.code === "string" && data.code.startsWith("STEP_UP_"),
      );
    }
    return data;
  };

  try {
    if (kind === "merchant") {
      const idempotencyKey = globalThis.crypto?.randomUUID?.()
        ?? `payroll-chat-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const data = await post("/api/payroll/run", {
        recipients: contractors.map((c) => ({ recipientSCA: c.address, amount: c.amount, label: c.name })),
        description: "Payroll via chat",
      }, { "Idempotency-Key": idempotencyKey });
      const results: PayrollChatReceipt[] = (Array.isArray(data.results) ? data.results : []).map((r: any) => ({
        label: r.label || (r.recipientSCA || "Recipient").slice(0, 10),
        amount: Number(r.amount) || 0,
        status: r.status === "SUCCESS" ? "SUCCESS" : r.status === "PENDING_SIGNATURE" ? "PENDING — wallet approval required" : `FAILED — ${r.error || r.status || "No confirmed payment result."}`,
        txHash: r.txHash,
        explorerUrl: r.explorerUrl,
      }));
      const ok = data.status === "COMPLETED"
        && data.recipientCount === contractors.length
        && data.successCount === contractors.length
        && results.length === contractors.length
        && results.every((r) => r.status === "SUCCESS");
      let summary = summarize(results, contractors.length, ok, data.batchRef);
      if (!ok && results.every((r) => r.status === "SUCCESS")) {
        summary += `\n${data.error || data.message || `Batch status: ${data.status || "unconfirmed"}. Not all payments are confirmed.`}`;
      }
      return { ok, results, summary };
    }

    const results: PayrollChatReceipt[] = [];
    let stopped: string | null = null;
    for (const c of contractors) {
      if (stopped) {
        results.push({ label: c.name, amount: c.amount, status: `NOT ATTEMPTED — ${stopped}` });
        continue;
      }
      try {
        const initialized = await post("/api/payments/initialize", {
          amount: c.amount,
          currency: "USDC",
          merchant: c.address,
          payoutAddress: c.address,
          direction: "send",
        });
        if (!initialized.reference) throw new Error("Could not start payment: missing payment reference.");
        const settled = await post("/api/payments/settle", { reference: initialized.reference });
        results.push({ label: c.name, amount: c.amount, status: "SUCCESS", txHash: settled.arcTxHash, explorerUrl: settled.explorerUrl });
      } catch (error) {
        const message = failureText(error);
        results.push({ label: c.name, amount: c.amount, status: `FAILED — ${message}` });
        if (error instanceof PayrollRequestError && error.stopRun) stopped = message;
      }
    }
    const ok = results.every((r) => r.status === "SUCCESS");
    return { ok, results, summary: summarize(results, contractors.length, ok) };
  } finally {
    // Authorization is scoped to this run, never persisted or logged.
    pin = null;
  }
}
