"use client";

// src/app/payroll-chat/page.tsx
// Chat-style payroll interface. The page DETECTS who opened it:
//   - consumer (Flow session cookie)  -> rendered inside Flow's shell
//     (same theme/header/bottom-nav as /consumer), vault = the session
//     wallet, payroll executes via Flow's send path (initialize + settle)
//     per contractor, recurring via /api/payments/scheduled.
//   - merchant (merchant_token cookie) -> merchant-styled shell, vault =
//     the merchant's own wallet, payroll executes via /api/payroll/run
//     (the server resolves the merchant's signing wallet).
//   - anonymous                        -> sign-in prompt.
//
// Natural language: PRIMARY path is the LLM route
// (/api/merchant/payroll-assistant, merchant OR consumer auth). The regex
// parser in payrollChatParser.ts stays as the offline fallback.

import React, { useState, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { parsePayrollCommand, extractPartialAdd, EXAMPLE_COMMANDS, FREQUENCY_TO_DAYS, Frequency, ParsedIntent } from "@/lib/payrollChatParser";
import { useSecurePinDialog } from "@/components/SecurePinDialog";
import { runPayrollChat, type PayrollChatReceipt } from "@/lib/payrollChatRun";
import { classifyPayrollSession, selectPayrollAccount, payrollDraftKey, loadPayrollDraft, savePayrollDraft, type PayrollAccount, type PayrollSession, type PayrollSelection } from "@/lib/payrollChatIdentity";

interface Contractor {
  name: string;
  address: string;
  amount: number;
  frequency: Frequency;
  /** Exact interval in days — set for "every N weeks/months" phrasings. */
  intervalDays?: number;
}

interface ChatMessage {
  role: "user" | "assistant";
  text: string;
}

type Receipt = PayrollChatReceipt;

const NAV_ITEMS: { view: string; label: string; icon: string }[] = [
  { view: "home", label: "Home", icon: "🏠" },
  { view: "send", label: "Send", icon: "💸" },
  { view: "save", label: "Save", icon: "🐷" },
  { view: "request", label: "Request", icon: "📥" },
  { view: "crosschain", label: "Bridge", icon: "🌉" },
];

// ── Flow look (same tokens as /consumer) ──────────────────────────────────
const FONT_IMPORT = `
  @import url('https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600&family=Inter:wght@400;500;600;700&display=swap');
  .flow-app {
    --flow-bg: #FFFFFF;
    --flow-text: #1C1B19;
    --flow-text-muted: #5C5850;
    --flow-text-faint: #8a7560;
    --flow-surface: #FBF8F3;
    --flow-surface-2: #EDE6D8;
    --flow-border: #E5DDC9;
  }
  .flow-app[data-theme="dark"] {
    --flow-bg: #0e0b08;
    --flow-text: #f0ece6;
    --flow-text-muted: #a89985;
    --flow-text-faint: #8a7560;
    --flow-surface: #1a1410;
    --flow-surface-2: #241c14;
    --flow-border: #2d2015;
  }
  /* The page column is centered under a max-width cap. Without this the
     dark body shows through as side gutters ("black bars") around the
     light column on wider viewports, reading as a floating box. Match
     the backdrop to the active theme so the column edge disappears;
     content layout is unchanged. Values mirror --flow-bg above. */
  body:has(.flow-app:not([data-theme="dark"])) { background: #FFFFFF; }
  body:has(.flow-app[data-theme="dark"]) { background: #0e0b08; }
  @media (min-width: 720px) {
    .flow-app { max-width: 720px !important; padding: 0 24px !important; }
  }
  @media (min-width: 1080px) {
    .flow-app { max-width: 1040px !important; padding: 0 40px !important; }
  }
`;

export default function PayrollChatPage() {
  const [selection, setSelection] = useState<PayrollSelection | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const hint = new URLSearchParams(window.location.search).get("account");
    const readSession = async (kind: "merchant" | "consumer"): Promise<PayrollSession> => {
      try {
        const res = await fetch(kind === "merchant" ? "/api/merchant/me" : "/api/consumer/session", { cache: "no-store" });
        return classifyPayrollSession(kind, res.status, await res.json());
      } catch {
        return { state: "error", message: `Could not verify your ${kind} session. Retry before continuing; no other account has been selected.` };
      }
    };
    setSelection(null);
    (async () => {
      const missing: PayrollSession = { state: "missing" };
      // An explicit hint never probes or falls back to the other session.
      const [merchant, consumer] = await Promise.all([
        hint === null || hint === "merchant" ? readSession("merchant") : missing,
        hint === null || hint === "consumer" ? readSession("consumer") : missing,
      ]);
      if (!cancelled) setSelection(selectPayrollAccount(hint, merchant, consumer));
    })();
    return () => { cancelled = true; };
  }, [attempt]);

  if (selection?.kind === "selected") {
    // Keyed workspace unmounts all chat, pending-add, receipts and draft state
    // on account changes; no old-account async state can enter a new account.
    return <PayrollWorkspace key={payrollDraftKey(selection.account)} identity={selection.account} />;
  }
  return (
    <main className="flareHQ flow-app" style={styles.page}>
      <style>{FONT_IMPORT}</style>
      <section style={styles.flowCard}>
        <h1 style={styles.title}>Payroll Assistant</h1>
        {!selection ? <p role="status">Verifying payroll account...</p> : selection.kind === "choose" ? <>
          <h2 style={styles.flowTitle}>Pay from:</h2>
          {selection.accounts.map((account) => <button key={account.kind} style={{ ...styles.secondaryButton, marginBottom: 12, overflowWrap: "anywhere" }}
            onClick={() => window.location.assign(`/payroll-chat?account=${account.kind}`)}>
            {account.name} {account.kind === "merchant" ? "merchant vault" : "personal Flow wallet"} {account.walletAddress}
          </button>)}
        </> : <>
          <p role="alert">{selection.message}</p>
          <button style={styles.secondaryButton} onClick={() => setAttempt((n) => n + 1)}>Retry account check</button>
          <p><a href="/merchant/login">Sign in as merchant</a> · <a href="/consumer">Sign in as consumer</a></p>
        </>}
      </section>
    </main>
  );
}

function PayrollWorkspace({ identity }: { identity: PayrollAccount }) {
  const router = useRouter();
  const [darkMode, setDarkMode] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([
    { role: "assistant", text: "Hi! I'm your payroll assistant. Try: \"Add flare 0xAbC123... as a contractor at 2 USDC monthly\" — or just say hi." },
  ]);
  const [input, setInput] = useState("");
  const [contractors, setContractors] = useState<Contractor[]>([]);
  const [schedule, setSchedule] = useState<Frequency | null>(null);
  const [scheduleIntervalDays, setScheduleIntervalDays] = useState<number | null>(null);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const { requestPin, dialog: pinDialog } = useSecurePinDialog();
  const [pendingAdd, setPendingAdd] = useState<Partial<Contractor> | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // ── Draft persistence (localStorage, account-scoped) ────────────────────
  // Chat working state only — NEVER authorization. The actual payout is
  // still authorized server-side by the caller's own credential.
  const accountKey = payrollDraftKey(identity);
  const [hydratedKey, setHydratedKey] = useState<string | null>(null);

  useEffect(() => {
    const saved = loadPayrollDraft(() => localStorage, accountKey);
    setContractors(saved.contractors);
    setSchedule(saved.schedule);
    setScheduleIntervalDays(saved.scheduleIntervalDays);
    setHydratedKey(accountKey);
  }, [accountKey]);

  useEffect(() => {
    savePayrollDraft(() => localStorage, accountKey, hydratedKey, { contractors, schedule, scheduleIntervalDays });
  }, [accountKey, hydratedKey, contractors, schedule, scheduleIntervalDays]);

  useEffect(() => {
    try { if (localStorage.getItem("flow-theme") === "dark") setDarkMode(true); } catch { /* private mode */ }
  }, []);
  useEffect(() => {
    try { localStorage.setItem("flow-theme", darkMode ? "dark" : "light"); } catch { /* private mode */ }
  }, [darkMode]);

  useEffect(() => {
    scrollRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const addMessage = (role: "user" | "assistant", text: string) => {
    setMessages((prev) => [...prev, { role, text }]);
  };

  // ── Vault: whose wallet payroll pays from ───────────────────────────────
  const vaultAddress =
    identity.kind === "consumer" ? identity.walletAddress : identity.kind === "merchant" ? identity.walletAddress || "" : "";

  // ── Payroll execution ────────────────────────────────────────────────────
  const registerSchedules = async (payerSCA: string): Promise<number> => {
    let scheduledCount = 0;
    for (const c of contractors) {
      try {
        const schedRes = await fetch("/api/payments/scheduled", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            payerSCA,
            receiverSCA: c.address,
            amount: c.amount,
            intervalDays: c.intervalDays ?? scheduleIntervalDays ?? FREQUENCY_TO_DAYS[schedule!],
            description: `${c.name} — ${c.intervalDays ? `every ${c.intervalDays} days` : schedule} payroll`,
            startImmediately: false,
          }),
        });
        if (schedRes.ok) scheduledCount++;
      } catch { /* ignore individual errors */ }
    }
    return scheduledCount;
  };

  // ── Chat send ────────────────────────────────────────────────────────────
  const handleSend = async () => {
    if (!input.trim() || sendingRef.current) return;
    if (hydratedKey !== accountKey) return;
    sendingRef.current = true;
    const userText = input.trim();
    addMessage("user", userText);
    setInput("");
    setSending(true);

    // Merge any add-shaped fragments (address/amount/cadence/name) from this
    // message into the pending add so a greeting ("hi") can't reset a
    // partially-typed contractor. Sent along to the LLM as extra context.
    const partial = extractPartialAdd(userText);
    if (partial && Object.keys(partial).length > 0) {
      setPendingAdd((prev) => ({ ...(prev || {}), ...partial }));
    }
    const pendingRef = pendingAdd;

    // Primary path: LLM-backed intent parsing (merchant OR consumer auth).
    // Falls back to the local regex parser on any LLM failure so the
    // exact-phrase commands keep working during outages. Recent chat history
    // travels along so multi-turn flows (partial add, then the missing
    // cadence) complete instead of restarting.
    let intent: ParsedIntent | null = null;
    let llmReply: string | null = null;
    try {
      const res = await fetch("/api/merchant/payroll-assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          account: identity.kind,
          message: userText,
          contractors,
          schedule,
          vaultAddress,
          pendingAdd: { ...(pendingRef || {}), ...partial },
          history: messages.slice(-12).map((m) => ({ role: m.role, text: m.text })),
        }),
        signal: AbortSignal.timeout(20000),
      });
      if (res.status === 401 || res.status === 403) {
        addMessage("assistant", `Sign in as ${identity.kind} again before continuing. No payroll was run.`);
        sendingRef.current = false;
        setSending(false);
        return;
      }
      if (res.ok) {
        const data = await res.json();
        if (data.success) {
          llmReply = data.reply ?? null;
          intent = data.intent ?? null;
        }
      }
    } catch {
      // LLM unavailable — fall through to the regex parser.
    }

    if (llmReply && !intent) {
      // Pure conversational reply (e.g. "hi") — no state change to apply.
      addMessage("assistant", llmReply);
      sendingRef.current = false;
      setSending(false);
      return;
    }
    if (!intent) {
      intent = parsePayrollCommand(userText);
    }

    try {
      switch (intent.type) {
        case "add_contractor": {
          // Merge with any fields already collected in the pending add (the
          // LLM's intent is always validated/complete, but the pending add
          // may hold details the LLM omitted on a partial turn).
          const merged: Contractor = {
            name: intent.name || pendingRef?.name || "Unnamed",
            address: intent.address || pendingRef?.address || "",
            amount: intent.amount ?? pendingRef?.amount ?? 0,
            frequency: intent.frequency,
            intervalDays: intent.intervalDays ?? pendingRef?.intervalDays,
          };
          setPendingAdd(null);
          // Dedup by address (case-insensitive) — a retry/partial LLM turn
          // must never create a second row for the same wallet. Update the
          // existing row in place instead.
          setContractors((prev) => {
            const idx = prev.findIndex((c) => c.address.toLowerCase() === merged.address.toLowerCase());
            if (idx >= 0) {
              const next = [...prev];
              next[idx] = { ...next[idx], ...merged };
              return next;
            }
            return [...prev, merged];
          });
          const cadence = merged.intervalDays && merged.intervalDays !== FREQUENCY_TO_DAYS[merged.frequency]
            ? `every ${merged.intervalDays} days`
            : merged.frequency;
          // Always surface a reply. When the LLM answered with a tool call it
          // also returns prose (e.g. "Got it! Job14 will receive 0.01 USDC
          // monthly"); dropping it left the user staring at their own message
          // with no confirmation that the contractor was added.
          addMessage("assistant", llmReply || `Got it. Added ${merged.name} (${merged.address.slice(0, 10)}...) at ${merged.amount} USDC, paid ${cadence}. They'll be included in your next payroll run.`);
          break;
        }

        case "list_contractors": {
          if (contractors.length === 0) {
            addMessage("assistant", "No contractors added yet.");
          } else {
            // Render the real cadence the user asked for ("every 2 days")
            // instead of the bucketed frequency ("daily") — matches the
            // "add" reply so the list never lies about cadence.
            const list = contractors
              .map((c, i) => {
                const cadence = c.intervalDays && c.intervalDays !== FREQUENCY_TO_DAYS[c.frequency]
                  ? `every ${c.intervalDays} days`
                  : c.frequency;
                return `${i + 1}. ${c.name} (${c.address.slice(0, 10)}...) — ${c.amount} USDC ${cadence}`;
              })
              .join("\n");
            addMessage("assistant", `📋 Current contractors:\n${list}`);
          }
          break;
        }

        case "clear_contractors": {
          setContractors([]);
          addMessage("assistant", "🧹 Removed all contractors from the list.");
          break;
        }

        case "check_balance": {
          // Real balance — same on-chain lookup the Telegram /balance command
          // uses (getUsdcBalance), served by the payroll-assistant route.
          try {
            const res = await fetch(`/api/merchant/payroll-assistant?account=${identity.kind}&vaultAddress=${encodeURIComponent(vaultAddress)}`, {
              signal: AbortSignal.timeout(15000),
            });
            const data = await res.json();
            if (data.success) {
              addMessage("assistant", `💰 Your vault balance: $${Number(data.balance).toFixed(2)} USDC`);
            } else {
              addMessage("assistant", `Couldn't fetch your balance right now: ${data.error}`);
            }
          } catch {
            addMessage("assistant", "Couldn't fetch your balance right now. Try again shortly.");
          }
          break;
        }

        case "remove_contractor": {
          // Match by name OR address — "remove 0xb592..." works as well as
          // "remove deji", so an ambiguous duplicate can always be targeted.
          const target = intent.name.toLowerCase();
          setContractors((prev) =>
            prev.filter(
              (c) => c.name.toLowerCase() !== target && c.address.toLowerCase() !== target
            )
          );
          addMessage("assistant", llmReply || `Removed ${intent.name} from your contractor list (if they were on it).`);
          break;
        }

        case "set_schedule": {
          setSchedule(intent.frequency);
          setScheduleIntervalDays(intent.intervalDays ?? null);
          const cadence = intent.intervalDays && intent.intervalDays !== FREQUENCY_TO_DAYS[intent.frequency]
            ? `every ${intent.intervalDays} days`
            : intent.frequency;
          addMessage("assistant", `Payroll schedule set to run ${cadence}. I'll create a recurring schedule for each contractor when you run payroll.`);
          break;
        }

        case "run_payroll": {
          if (contractors.length === 0) {
            addMessage("assistant", "You haven't added anyone yet. Try: \"Add Manny 0xAbC123... as a contractor at 2 USDC monthly\"");
            break;
          }
          if (identity.kind === "merchant" && !vaultAddress) {
            addMessage("assistant", "Your merchant account has no wallet address set. Add one in your merchant dashboard first (Settings → Wallet) so I know which vault pays.");
            break;
          }

          addMessage("assistant", `Running payroll for ${contractors.length} contractor(s) from ${vaultAddress} · ${identity.kind === "merchant" ? "Merchant vault" : "Personal wallet"} · ${identity.name}`);
          addMessage("assistant", contractors.map((c) => `• ${c.name}: ${c.amount} USDC`).join("\n"));

          const run = await runPayrollChat(identity.kind === "consumer" ? "consumer" : "merchant", contractors, { fetch, requestPin });
          addMessage("assistant", run.summary);
          setReceipts((prev) => [...run.results, ...prev]);

          // If a schedule was set, also register recurring payments.
          if (run.ok && schedule && vaultAddress) {
            const scheduledCount = await registerSchedules(vaultAddress);
            if (scheduledCount > 0) {
              addMessage("assistant", `Also registered recurring ${schedule} payments for ${scheduledCount} contractor(s) — they'll run automatically going forward.`);
            } else {
              addMessage("assistant", "Heads up: I couldn't register the recurring schedules (the paying wallet may not be Circle-custodied). The one-off payments above still went through.");
            }
          }
          break;
        }

        case "show_receipts": {
          if (receipts.length === 0) {
            addMessage("assistant", "No payroll receipts yet. Run payroll first.");
            break;
          }
          const summary = receipts
            .slice(0, 10)
            .map((r) => `• ${r.label}: ${r.status === "SUCCESS" ? `✅ ${r.amount} USDC${r.txHash ? ` — ${r.txHash.slice(0, 12)}...` : ""}` : `❌ ${r.status}`}`)
            .join("\n");
          addMessage("assistant", `Here are your most recent receipts:\n${summary}`);
          break;
        }

        case "unrecognized": {
          addMessage(
            "assistant",
            `I didn't quite catch that. Try one of these:\n${EXAMPLE_COMMANDS.map((e) => `• ${e}`).join("\n")}`
          );
          break;
        }
      }
    } catch (e: any) {
      addMessage("assistant", e instanceof Error ? e.message : "Payroll request failed.");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  // ── Shells ───────────────────────────────────────────────────────────────
  // Merchant shell — matches the merchant dashboard (dark) tone.
  if (identity.kind === "merchant") {
    return (
      <main style={{ minHeight: "100vh", background: "#0e0b08", color: "#f0ece6", display: "flex", flexDirection: "column", fontFamily: "'Inter', system-ui, sans-serif" }}>
        {pinDialog}
        <header style={{ padding: "18px 20px", borderBottom: "1px solid #2d2015", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <div>
            <h1 style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>Payroll Assistant</h1>
            <p style={{ fontSize: 12, color: "#a89985", margin: "2px 0 0 0", overflowWrap: "anywhere" }}>
              Merchant vault · {identity.name} · {vaultAddress}
            </p>
          </div>
          <button onClick={() => router.push("/merchant/dashboard")} style={{ background: "#1a1410", border: "1px solid #2d2015", borderRadius: 8, padding: "6px 12px", color: "#c8975a", fontSize: 12, cursor: "pointer" }}>
            ← Dashboard
          </button>
        </header>
        <div style={{ flex: 1, overflowY: "auto", padding: "20px", display: "flex", flexDirection: "column", gap: 14, maxHeight: "60vh" }}>
          {messages.map((m, i) => (
            <div key={i} style={merchantBubble(m.role)}>{m.text}</div>
          ))}
          <div ref={scrollRef} />
        </div>
        <div style={{ padding: "16px 20px", borderTop: "1px solid #2d2015", display: "flex", gap: 10 }}>
          <input
            style={{ flex: 1, background: "#1a1410", border: "1px solid #2d2015", borderRadius: 12, padding: "12px 14px", color: "#f0ece6", fontSize: 14, outline: "none" }}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !sending) handleSend(); }}
            placeholder="Type a payroll command..."
            disabled={sending || hydratedKey !== accountKey}
          />
          <button
            style={{ padding: "0 20px", borderRadius: 12, border: "none", background: sending ? "#6b5a45" : "#c8975a", color: "#0e0b08", fontWeight: 700, fontSize: 14, cursor: "pointer" }}
            onClick={handleSend}
            disabled={sending || hydratedKey !== accountKey}
          >
            {sending ? "..." : "Send"}
          </button>
        </div>
      </main>
    );
  }

  // Consumer shell — the Flow look, identical chrome to /consumer.
  return (
    <main className="flareHQ flow-app" style={styles.page} data-theme={darkMode ? "dark" : "light"}>
      {pinDialog}
      <style>{FONT_IMPORT}</style>
      <header style={styles.header}>
        <div style={styles.headerLeft}>
          <Image src="/arcflare-logo.png" alt="ArcFlare" width={32} height={32} style={{ borderRadius: 6, flexShrink: 0 }} />
          <span style={styles.appName}>FlareHQ Flow</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button style={styles.themeToggle} onClick={() => setDarkMode((d) => !d)} title={darkMode ? "Switch to light mode" : "Switch to dark mode"}>
            {darkMode ? "☀️" : "🌙"}
          </button>
        </div>
        <p style={{ fontSize: 12, width: "100%", margin: "4px 0", overflowWrap: "anywhere" }}>Personal wallet · {identity.name} · {vaultAddress}</p>
      </header>

      <div style={styles.contentArea}>
        <section style={styles.flowCard}>
          <h2 style={styles.flowTitle}>Payroll Assistant</h2>
          <p style={{ fontSize: 13, color: "var(--flow-text-muted)", margin: "0 0 16px" }}>
            Chat your payroll — paying from your Flow wallet. Ask me anything, or try a command.
          </p>
          <div style={styles.chatArea}>
            {messages.map((m, i) => (
              <div key={i} style={bubble(m.role)}>{m.text}</div>
            ))}
            <div ref={scrollRef} />
          </div>
          <div style={styles.inputRow}>
            <input
              style={styles.chatInput}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !sending) handleSend(); }}
              placeholder="Type a payroll command..."
              disabled={sending || hydratedKey !== accountKey}
            />
            <button style={styles.sendButton} onClick={handleSend} disabled={sending || hydratedKey !== accountKey}>
              {sending ? "..." : "Send"}
            </button>
          </div>
        </section>
      </div>

      {/* ── Bottom Nav (same items as /consumer; Payroll active) ── */}
      <nav style={styles.bottomNav}>
        {NAV_ITEMS.map((item) => (
          <button
            key={item.view}
            style={styles.navItem}
            onClick={() => router.push(`/consumer?view=${item.view}`)}
          >
            <span style={styles.navIcon}>{item.icon}</span>
            <span style={styles.navLabel}>{item.label}</span>
          </button>
        ))}
        <button style={styles.navItemActive}>
          <span style={styles.navItemActiveIcon}>💬</span>
          <span style={styles.navLabel}>Payroll</span>
        </button>
      </nav>
    </main>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────
function merchantBubble(role: "user" | "assistant"): React.CSSProperties {
  return {
    maxWidth: "85%",
    padding: "12px 16px",
    borderRadius: 16,
    fontSize: 14,
    lineHeight: 1.5,
    whiteSpace: "pre-wrap",
    alignSelf: role === "user" ? "flex-end" : "flex-start",
    background: role === "user" ? "#c8975a" : "#1a1410",
    color: role === "user" ? "#0e0b08" : "#f0ece6",
    border: role === "assistant" ? "1px solid #2d2015" : "none",
  };
}

function bubble(role: "user" | "assistant"): React.CSSProperties {
  return {
    maxWidth: "85%",
    padding: "12px 16px",
    borderRadius: 16,
    fontSize: 14,
    lineHeight: 1.5,
    whiteSpace: "pre-wrap",
    alignSelf: role === "user" ? "flex-end" : "flex-start",
    background: role === "user" ? "#1C1B19" : "var(--flow-surface)",
    color: role === "user" ? "#FBF8F3" : "var(--flow-text)",
    border: role === "assistant" ? "1px solid var(--flow-border)" : "none",
  };
}

const styles: Record<string, React.CSSProperties> = {
  page: {
    minHeight: "100vh",
    background: "var(--flow-bg)",
    color: "var(--flow-text)",
    fontFamily: "'Inter', system-ui, sans-serif",
    maxWidth: 560,
    margin: "0 auto",
    display: "flex",
    flexDirection: "column",
    boxSizing: "border-box",
    padding: "0 16px",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "16px 0 8px",
    flexWrap: "wrap",
    gap: 8,
  },
  headerLeft: { display: "flex", alignItems: "center", gap: 12 },
  appName: {
    fontFamily: "'Fraunces', serif",
    fontSize: 20,
    fontWeight: 600,
    letterSpacing: -0.3,
    color: "var(--flow-text)",
  },
  themeToggle: {
    fontSize: 16,
    background: "var(--flow-surface-2)",
    border: "none",
    borderRadius: "50%",
    width: 32,
    height: 32,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    flexShrink: 0,
  },
  walletPill: {
    fontSize: "clamp(10px, 1.2vw, 12px)",
    fontFamily: "monospace",
    color: "#5C7A5C",
    background: "var(--flow-surface-2)",
    padding: "6px 12px",
    borderRadius: 20,
    border: "none",
    whiteSpace: "nowrap",
  },
  contentArea: { flex: 1, padding: "0 0 80px", overflowY: "auto" },
  flowCard: { paddingTop: 16, display: "flex", flexDirection: "column" },
  flowTitle: { fontFamily: "'Fraunces', serif", fontSize: "clamp(22px, 4vw, 26px)", fontWeight: 500, margin: "0 0 8px" },
  title: { fontFamily: "'Fraunces', serif", fontSize: 24, fontWeight: 600, margin: "0 0 4px" },
  sub: { fontSize: 13, color: "var(--flow-text-muted)", margin: "0 0 16px" },
  eyebrow: { fontSize: 13, color: "var(--flow-text-muted)", margin: "24px 0" },
  chatArea: {
    display: "flex",
    flexDirection: "column",
    gap: 12,
    // Fixed 320px floor overflowed short viewports (landscape phones,
    // short laptop windows): page scroll + inner scroll at once. Cap the
    // floor at 50vh so the box collapses; unchanged on normal screens.
    minHeight: "min(320px, 50vh)",
    maxHeight: "52vh",
    overflowY: "auto",
    padding: "4px 0 12px",
  },
  inputRow: {
    display: "flex",
    gap: 8,
    paddingTop: 12,
    borderTop: "1px solid var(--flow-border)",
  },
  chatInput: {
    flex: 1,
    minWidth: 0,
    padding: "12px 16px",
    borderRadius: 12,
    border: "1px solid var(--flow-border)",
    background: "var(--flow-surface)",
    color: "var(--flow-text)",
    fontSize: 14,
    outline: "none",
    fontFamily: "inherit",
  },
  sendButton: {
    padding: "12px 20px",
    borderRadius: 12,
    border: "none",
    background: "#5C7A5C",
    color: "#fff",
    fontSize: 14,
    fontWeight: 600,
    cursor: "pointer",
  },
  primaryButton: {
    padding: "14px 24px",
    borderRadius: 14,
    border: "none",
    background: "#1C1B19",
    color: "#FBF8F3",
    fontSize: 15,
    fontWeight: 600,
    cursor: "pointer",
  },
  secondaryButton: {
    padding: "14px 24px",
    borderRadius: 14,
    border: "1px solid var(--flow-text)",
    background: "transparent",
    color: "var(--flow-text)",
    fontSize: 15,
    fontWeight: 600,
    cursor: "pointer",
  },
  bottomNav: {
    position: "sticky",
    bottom: 0,
    display: "flex",
    justifyContent: "space-around",
    background: "var(--flow-surface)",
    borderTop: "1px solid var(--flow-border)",
    padding: "8px 4px 12px",
    marginTop: "auto",
    // Six items in one row overflow phone widths and get clipped (body
    // hides x-overflow). Scroll the row instead of clipping; no overflow
    // on wider screens so desktop is unchanged.
    overflowX: "auto",
  },
  navItem: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 2,
    background: "none",
    border: "none",
    cursor: "pointer",
    color: "var(--flow-text-faint)",
    padding: "4px 8px",
    flexShrink: 0,
  },
  navItemActive: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 2,
    background: "none",
    border: "none",
    cursor: "pointer",
    color: "var(--flow-text)",
    padding: "4px 8px",
    flexShrink: 0,
  },
  navIcon: {
    fontSize: "clamp(18px, 1.8vw, 21px)",
    lineHeight: 1.2,
    padding: "2px 10px",
    borderRadius: 12,
    background: "transparent",
  },
  navItemActiveIcon: {
    fontSize: "clamp(18px, 1.8vw, 21px)",
    lineHeight: 1.2,
    padding: "2px 10px",
    borderRadius: 12,
    background: "rgba(92, 122, 92, 0.16)",
  },
  navLabel: { fontSize: "clamp(9px, 0.8vw, 11px)", fontWeight: 600 },
};
