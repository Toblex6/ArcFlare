// src/app/consumer/page.tsx
"use client";

import React, { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { useAccount, useSignMessage } from "wagmi";
import type { Address } from "viem";
import { useNetwork, useExplorer, useArcLabel } from "@/src/components/NetworkContext";
import { friendlyWalletError } from "@/lib/wallet/walletErrors";
import { friendlyConnectorLabel, hasInjectedProvider } from "@/lib/wallet/walletLabels";
import { useGuardedConnect } from "@/hooks/useGuardedConnect";
import {
  buildDiscoveryParams,
  isServiceable,
  serviceabilityLabel,
  getIdentifierLabels,
  formatScaShort,
  formatTrust,
  formatPricing,
  isolateValidAgents,
  getAppropriateAction,
} from "@/lib/consumer/discoveryHelpers";
import { useSecurePinDialog } from "@/components/SecurePinDialog";
import ConsumerPinSettings from "@/components/ConsumerPinSettings";
import { ConnectorLogo } from "@/components/ConnectorLogo";
import { FlowSwapView } from "@/components/swap/FlowSwapView";
import ExternalBridge from "@/components/bridge/ExternalBridge";
import { signingModelForWallet } from "@/lib/wallet/signingModel";
import { paymentStatusLabel } from "@/src/lib/payments/statusDisplay";
import { isFeatureEnabled, type FeatureId } from "@/lib/config/publicFeatures";

type View = "onboarding" | "home" | "send" | "save" | "request" | "payroll-chat" | "crosschain" | "discover" | "swap";

// Customer-facing wallet identity: only two consumer wallet modes exist.
// CIRCLE = FlareHQ wallet (backend-controlled; ordinary in-app UX).
// EXTERNAL = a wallet the user connected and controls themselves (the user
// signs in their browser wallet). Never expose raw walletType enums, and
// never claim the FlareHQ wallet is self-custody.
function friendlyWalletKind(walletType: string | null): string {
  const t = (walletType ?? "").toUpperCase();
  if (t === "EXTERNAL") return "Connected wallet · you control it";
  return "FlareHQ wallet";
}

/** Honest product copy for backend wallet capability codes. Raw server
 *  messages stay in collapsible technical surfaces; these headlines are
 *  what ordinary consumers read. */
function friendlyCapabilityError(code: string | undefined, fallback: string): string {
  const c = (code ?? "").toUpperCase();
  if (c === "EXTERNAL_REQUIRES_BROWSER_SIGNATURE") {
    return "Your connected wallet remains controlled by you — FlareHQ cannot move funds from it. No funds moved.";
  }
  if (c === "EXTERNAL_WALLET") {
    return "This needs a FlareHQ wallet. Your connected wallet stays yours — create a free FlareHQ wallet with your email to use this feature.";
  }
  if (c === "CIRCLE_WALLET_UNBOUND") {
    return "Your FlareHQ wallet needs attention before it can move money — no funds moved. Try again later or contact support.";
  }
  if (c === "BRIDGE_SOURCE_UNSUPPORTED") {
    return "Bridging from that chain is not supported for this wallet yet — fund your FlareHQ wallet on Arc first.";
  }
  if (c === "WALLET_UNSUPPORTED") {
    return "This wallet type is no longer supported. Connect a wallet or continue with email to get a FlareHQ wallet.";
  }
  return fallback;
}

interface ActionResult {
  success: boolean;
  message?: string;
  error?: string;
  reference?: string;
  txHash?: string;
  explorerUrl?: string;
}

// Views owned by an optional feature (src/lib/config/publicFeatures.ts).
// Hidden features drop out of the nav, the action grid and deep links.
const VIEW_FEATURE: Partial<Record<View, FeatureId>> = {
  save: "scheduled-payments",
  swap: "swap",
  "payroll-chat": "payroll",
  discover: "agents",
};
const isViewVisible = (v: View) => {
  const feature = VIEW_FEATURE[v];
  return !feature || isFeatureEnabled(feature);
};

const NAV_ITEMS: { id: View; label: string; icon: string }[] = ([
  { id: "home", label: "Home", icon: "🏠" },
  { id: "send", label: "Send", icon: "💸" },
  { id: "save", label: "Save", icon: "🐷" },
  { id: "request", label: "Request", icon: "📥" },
  { id: "crosschain", label: "Bridge", icon: "🌉" },
  { id: "swap", label: "Swap", icon: "🔄" },
  { id: "payroll-chat", label: "Payroll", icon: "💼" },
] as { id: View; label: string; icon: string }[]).filter((item) => isViewVisible(item.id));

// A saving plan = a scheduled self-transfer (payer == receiver). Rows the
// caller controls that pay OTHER people (e.g. payroll schedules) are not
// "savings" and are filtered out of the Save view.
interface SavingsPlan {
  reference: string;
  payerSCA: string;
  receiverSCA: string;
  amount: number;
  intervalDays: number;
  nextRunAt: string;
  runCount: number;
  maxRuns?: number | null;
  description?: string | null;
  status: string;
}

// Shape returned by /api/consumer/activity. explorerUrl is present only when
// the row has a real arcTxHash (null while a transfer is still pending).
interface ActivityItem {
  reference: string;
  direction: "in" | "out";
  counterparty?: string;
  amount: number;
  currency?: string;
  token?: { symbol: string; address: string; decimals: number } | null;
  status: string; // displayStatus — derived (EXPIRED when past expiresAt)
  rawStatus?: string;
  displayStatus?: string;
  isExpired?: boolean;
  expiresAt?: string | null;
  timestamp: string;
  explorerUrl?: string | null;
  // Flow Swap rows (kind === "swap"): verified self-custody conversions.
  // Rendered with input→output amounts; PaymentLog rows never carry kind.
  kind?: string;
  inputSymbol?: string;
  outputSymbol?: string;
  inputAmountDisplay?: string;
  outputAmountDisplay?: string;
}

function ConsumerAppInner() {
  // Faucet affordances are testnet-only (hidden on mainnet). Server-resolved
  // via NetworkProvider: production-safe hidden until /api/network proves
  // testnet — never a test label on the live site.
  const { isTestnet } = useNetwork();
  // Server-resolved network label (production-safe "Arc" default until
  // /api/network resolves) — never client-side env (testnet fallback).
  const arcName = useArcLabel();
  // Server-resolved explorer base (production-safe fallback until
  // /api/network resolves) for tx links.
  const { txUrl: explorerTx } = useExplorer();
  const router = useRouter();
  const { signMessageAsync } = useSignMessage();
  // Consumer auth is the backend consumer_token session (+ walletType /
  // circleWalletId / mode / canServerSign from /api/consumer/session and
  // /api/consumer/email-auth). There is no second client-side wallet
  // authority — view navigation never restarts authentication.
  // A4: "Use this wallet" needs an ACTIVE wagmi connection before it can sign
  // the server challenge — with no extension connected, signMessageAsync used
  // to fail immediately with an unhelpful error. These hooks let onboarding
  // detect "nothing connected" and open the connector picker instead (same
  // connectors configured in providers.tsx via src/lib/wagmi.ts).
  const { address: connectedAddress, isConnected } = useAccount();
  // Guarded connect: synchronous ref lock suppresses double-fire re-entry
  // (a second tap before re-render no-ops instead of opening a second
  // WalletConnect session). Post-connect challenge/sign/redirect logic in
  // switchViaConnector and the picker is unchanged.
  const { connectAsync: guardedConnectAsync, isConnecting, dedupedConnectors } = useGuardedConnect();
  const [view, setView] = useState<View>("home");
  const [checkingSession, setCheckingSession] = useState(true);
  const [walletAddress, setWalletAddress] = useState("");
  const [walletType, setWalletType] = useState<string | null>(null);
  // Circle developer-controlled binding for the active session (CIRCLE
  // only; null for EXTERNAL). Feeds signingModelForWallet alongside
  // walletType — the single authority for Save/bridge UX branching.
  const [circleWalletId, setCircleWalletId] = useState<string | null>(null);
  const [justCreatedWallet, setJustCreatedWallet] = useState(false);
  // Mainnet display-gate verdict from the server (session-check GET /
  // email-auth PUT via a real Circle getWallet ARC+LIVE check, cached
  // 10 min). True ONLY when the server proved the wallet — the badge below
  // renders solely on this, and never on testnet.
  const [walletVerified, setWalletVerified] = useState(false);
  // Stale-wallet signal: the server refused to serve the address (409
  // WALLET_NEEDS_UPDATE) because it is not ARC+LIVE under the production
  // key. The address stays hidden; re-login runs the repair migration.
  const [walletStaleMessage, setWalletStaleMessage] = useState<string | null>(null);
  const [darkMode, setDarkMode] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem("flow-theme");
    if (saved === "dark") setDarkMode(true);
  }, []);

  useEffect(() => {
    localStorage.setItem("flow-theme", darkMode ? "dark" : "light");
  }, [darkMode]);
  const [onboardingError, setOnboardingError] = useState<string | null>(null);
  const [creatingWallet, setCreatingWallet] = useState(false);
  // A4: onboarding connector picker — shown when "Use this wallet" is tapped
  // while no wallet extension is connected to the page yet.
  const [connectPickerOpen, setConnectPickerOpen] = useState(false);
  // When true, the next successful wagmi connect resumes the pending
  // "Connect a wallet" sign-challenge flow with the connected wallet. It is
  // set true ONLY when the user explicitly starts a connect flow — never on
  // page load — so a wallet extension that reconnects on load cannot silently
  // sign the user in without their intent.
  const resumeConnectRef = useRef(false);
  // ── Wallet switch (managed → external, Part 1+3) ──
  // Opens the existing connector picker WITHOUT destroying the current
  // session. The active session is replaced only after the new wallet
  // completes the full nonce/signature challenge. Cancel/failure leaves the
  // current session untouched — never a silent disconnect.
  const [switchOpen, setSwitchOpen] = useState(false);
  const [switchBusy, setSwitchBusy] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const switchReturnRef = useRef<View>("home");
  // ── Bridge → email onboarding return path ──
  // When an EXTERNAL bridge user has no linked FlareHQ wallet, the ONLY
  // supported creation path is the existing email-auth flow (OTP → verified
  // consumer identity → create/retrieve CIRCLE wallet). These states carry
  // the user into that flow and back to the Bridge view with context intact
  // (the bridge component stays mounted — no new onboarding panel).
  const [bridgeEmailOpen, setBridgeEmailOpen] = useState(false);
  const [bridgeEmailNote, setBridgeEmailNote] = useState<string | null>(null);
  const [bridgeReconnectHint, setBridgeReconnectHint] = useState(false);
  // Set only when "Continue with email" is invoked FROM the bridge; holds the
  // EXTERNAL wallet address the user must return to (never trusted for the
  // bridge destination itself — the destination is always re-resolved
  // server-side from the stored link).
  const bridgeEmailReturnRef = useRef<{ prevWalletAddress: string } | null>(null);
  // Bumped whenever the destination-link state may have changed while the
  // Bridge component stayed MOUNTED (email onboarding return, explicit wallet
  // reconnect). The destination preview is keyed on [sessionAddress, this] —
  // the returning session is usually the SAME external address, so without
  // this signal the Bridge would keep showing the stale "not linked yet" gate
  // even though the server recorded the link. Bumping re-runs the
  // server-authoritative preview only; the component keeps its state, so the
  // selected source chain and amount are preserved.
  const [bridgeDestinationRefreshKey, setBridgeDestinationRefreshKey] = useState(0);
  const refreshBridgeDestination = () => setBridgeDestinationRefreshKey((k) => k + 1);
  // ── Email OTP resend cooldowns (Part 4, seconds remaining) ──
  const [emailCooldown, setEmailCooldown] = useState(0);
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("");
  const [frequency, setFrequency] = useState("7");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [walletMenuOpen, setWalletMenuOpen] = useState(false);
  const [addressCopied, setAddressCopied] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [bridgeAddrCopied, setBridgeAddrCopied] = useState(false);

  // ── Cross‑chain state ──
  // The FlareHQ wallet lives on Arc; source-chain bridging is not currently
  // available in Flow, so there is no source-chain picker and no per-chain
  // balance polling here. crossResult surfaces upgrade-flow outcomes only.
  const [crossResult, setCrossResult] = useState<ActionResult | null>(null);
  const [balance, setBalance] = useState<string | null>(null);
  const [balanceCurrency, setBalanceCurrency] = useState<"USDC" | "EURC">("USDC");
  const [balanceLoading, setBalanceLoading] = useState(false);
  // Phase 2B: the send form names its own token (USDC | EURC — both settle
  // natively via settle Path B). Request likewise. Save (scheduled) and
  // Bridge (CCTP, USDC-only) intentionally stay untouched.
  const [sendCurrency, setSendCurrency] = useState<"USDC" | "EURC">("USDC");
  const [requestCurrency, setRequestCurrency] = useState<"USDC" | "EURC">("USDC");
  const [sendBalance, setSendBalance] = useState<string | null>(null);
  const [sendBalanceLoading, setSendBalanceLoading] = useState(false);
  const [activity, setActivity] = useState<ActivityItem[]>([]);

  // ── Wallet security (Stage 2: recovery email + payment-PIN step-up) ──
  // security holds BOOLEANS only (hasRecoveryEmail/maskedEmail/hasPin) —
  // no secrets ever live in component state except the in-memory PIN cache
  // below, which is deliberately never persisted (no localStorage) and is
  // dropped on wrong-PIN responses.
  const [security, setSecurity] = useState<{
    hasRecoveryEmail: boolean;
    maskedEmail: string | null;
    hasPin: boolean;
  } | null>(null);
  // Recovery-email + payment-PIN rows are FlareHQ/Circle-managed-wallet
  // concepts: the server can only attach recovery and enforce a PIN on
  // wallets it custodies. They render for CIRCLE wallets only, reusing the
  // same walletType gate as the rest of this file. EXTERNAL (self-custody)
  // wallets keep the wallet-kind row ("Connected wallet · you control it")
  // plus a self-custody line — FlareHQ has no ability to add recovery or a
  // PIN to a wallet it doesn't hold.
  const showCircleSecurityRows = (walletType ?? "").toUpperCase() === "CIRCLE";
  // Signing-model authority for Save UX branching. Never branch on
  // a raw walletType string — a CIRCLE row without circleWalletId is not
  // server-signable and must not render the automatic Save path.
  const signingModel = signingModelForWallet({ walletType, circleWalletId });
  const pinRef = useRef<string | null>(null);
  // Masked, in-memory PIN dialog that replaced the browser prompt for step-up.
  const { requestPin, dialog: pinDialog } = useSecurePinDialog();
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [emailInput, setEmailInput] = useState("");
  const [emailOtp, setEmailOtp] = useState("");
  const [emailStep, setEmailStep] = useState<"enter" | "code">("enter");
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailMsg, setEmailMsg] = useState<string | null>(null);
  const [showPinForm, setShowPinForm] = useState(false);
  const [pinInput, setPinInput] = useState("");
  const [pinConfirm, setPinConfirm] = useState("");
  const [pinBusy, setPinBusy] = useState(false);
  const [pinMsg, setPinMsg] = useState<string | null>(null);
  // ── Email onboarding (backend email-auth flow) ──
  // Continue with email → request OTP → enter OTP → the server resolves the
  // existing ConsumerAccount OR creates the Circle-managed SCA for a new
  // consumer, then issues the consumer_token session and Flow opens. The
  // frontend never touches Circle's Web SDK and there is no Google OAuth
  // flow here. A returning email resolves to the SAME wallet.
  const [emailAuthOpen, setEmailAuthOpen] = useState(false);
  const [loginEmail, setLoginEmail] = useState("");
  const [loginCode, setLoginCode] = useState("");
  const [loginStep, setLoginStep] = useState<"enter" | "code">("enter");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginMsg, setLoginMsg] = useState<string | null>(null);
  const [loginCooldown, setLoginCooldown] = useState(0);
  // Backend wallet capability for the active session (mode + canServerSign
  // from /api/consumer/session and email-auth responses). Read where
  // helpful for honest feature gating — never a second authority.
  const [walletMode, setWalletMode] = useState<string | null>(null);
  const [canServerSign, setCanServerSign] = useState(false);
  const applySessionAccount = (account: any, isNew?: boolean) => {
    setWalletAddress(account.walletAddress);
    setWalletType(account.walletType ?? null);
    setCircleWalletId(account.circleWalletId ?? null);
    setWalletMode(account.mode ?? null);
    setCanServerSign(!!account.canServerSign);
    // Server-proved only — absent/false means unverified (never assume).
    setWalletVerified(account.walletVerified === true);
    setWalletStaleMessage(null);
    // Hiring/FlareHQ-wallet features key off the bound Circle wallet id.
    if (account.circleWalletId) setConsumerWalletId(account.circleWalletId);
    else setConsumerWalletId(null);
    if (typeof isNew === "boolean") setJustCreatedWallet(isNew);
  };

  // ── Savings plans (scheduled self-transfers) ──
  const [savingsPlans, setSavingsPlans] = useState<SavingsPlan[]>([]);
  const [savingsLoading, setSavingsLoading] = useState(false);
  const [savingsBusyRef, setSavingsBusyRef] = useState<string | null>(null);
  const [editingRef, setEditingRef] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState("");
  const [editFrequency, setEditFrequency] = useState("7");

  // ── Consumer discovery (Discover → inspect → trust → hire) ──
  const [discoverAgents, setDiscoverAgents] = useState<any[]>([]);
  const [discoverLoading, setDiscoverLoading] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [discoverSearch, setDiscoverSearch] = useState("");
  const [discoverSkill, setDiscoverSkill] = useState("");
  const [discoverMinTrust, setDiscoverMinTrust] = useState("");
  const [discoverSortBy, setDiscoverSortBy] = useState("trust");
  const [discoverHasMore, setDiscoverHasMore] = useState(false);
  const [selectedAgent, setSelectedAgent] = useState<any | null>(null);
  const [cardData, setCardData] = useState<any | null>(null);
  const [cardLoading, setCardLoading] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);
  const [consumerWalletId, setConsumerWalletId] = useState<string | null>(null);
  const [hireBusy, setHireBusy] = useState(false);
  const [hireResult, setHireResult] = useState<ActionResult | null>(null);
  const [hireBudget, setHireBudget] = useState("5");
  const [hireDescription, setHireDescription] = useState("");

  // ── Deep links (/consumer?view=save etc.) — captured once at mount so the
  // payroll page's bottom nav can land on a specific view ──
  const initialViewRef = useRef<View | null>(null);
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("view");
    const valid: View[] = ["home", "discover", "send", "save", "request", "crosschain", "swap"];
    if (requested && valid.includes(requested as View) && isViewVisible(requested as View)) {
      initialViewRef.current = requested as View;
    }
  }, []);

  const refreshSavings = () => {
    if (!walletAddress) return;
    setSavingsLoading(true);
    fetch("/api/payments/scheduled?status=ACTIVE")
      .then((r) => r.json())
      .then((data) => {
        if (data.success) {
          const selfPay = (data.scheduledPayments || []).filter(
            (s: SavingsPlan) => (s.receiverSCA || "").toLowerCase() === (s.payerSCA || "").toLowerCase()
          );
          setSavingsPlans(selfPay);
        }
      })
      .catch(console.error)
      .finally(() => setSavingsLoading(false));
  };

  useEffect(() => {
    if (view === "save" && walletAddress) refreshSavings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, walletAddress]);


  const refreshBalance = (currency: "USDC" | "EURC" = balanceCurrency) => {
    if (!walletAddress) return;
    setBalanceLoading(true);
    fetch(`/api/consumer/balance?currency=${currency}`)
      .then((r) => r.json())
      .then((data) => {
        if (data.success) {
          setBalance(data.balance);
          if (data.currency === "USDC" || data.currency === "EURC") setBalanceCurrency(data.currency);
        }
      })
      .catch(console.error)
      .finally(() => setBalanceLoading(false));
  };

  useEffect(() => {
    if (!walletAddress) return;
    refreshBalance();
    fetch("/api/consumer/security")
      .then((r) => r.json())
      .then((data) => {
        if (data.success) {
          setSecurity({
            hasRecoveryEmail: !!data.hasRecoveryEmail,
            maskedEmail: data.maskedEmail ?? null,
            hasPin: !!data.hasPin,
          });
        }
      })
      .catch(console.error);
    fetch("/api/consumer/activity")
      .then((r) => r.json())
      .then((data) => {
        if (data.success) setActivity(data.activity || []);
      })
      .catch(console.error);
  }, [walletAddress]);

  // ── Refresh Recent Activity whenever the user comes back to Home ──
  // (a Flow Swap verified in the Swap view lands here without a reload).
  const refreshActivity = () => {
    fetch("/api/consumer/activity")
      .then((r) => r.json())
      .then((data) => {
        if (data.success) setActivity(data.activity || []);
      })
      .catch(console.error);
  };
  useEffect(() => {
    if (view === "home" && walletAddress) refreshActivity();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, walletAddress]);

  // ── Refresh the home balance whenever the user comes back to Home ──
  useEffect(() => {
    if (view === "home" && walletAddress) refreshBalance();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, walletAddress]);

  // ── Send-form balance in the SELECTED token (never a wrong-token balance) ──
  useEffect(() => {
    if (view !== "send" || !walletAddress) return;
    let cancelled = false;
    setSendBalanceLoading(true);
    fetch(`/api/consumer/balance?currency=${sendCurrency}`)
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled && data.success) setSendBalance(data.balance);
      })
      .catch(() => {
        if (!cancelled) setSendBalance(null);
      })
      .finally(() => {
        if (!cancelled) setSendBalanceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [view, sendCurrency, walletAddress]);

  // ── Check for existing session ──
  // The authenticated consumer session survives navigation between Send /
  // Swap / Bridge / Save / Request / History — no view change re-prompts.
  useEffect(() => {
    fetch("/api/consumer/session")
      .then((r) => r.json())
      .then((data) => {
        if (data.success && data.account?.walletAddress) {
          applySessionAccount(data.account);
          setView(initialViewRef.current ?? "home");
        } else if (data?.code === "WALLET_NEEDS_UPDATE") {
          // Server hid the address: not ARC+LIVE under the production key.
          // Stay signed out and say so — re-login runs the repair migration.
          setWalletStaleMessage(String(data?.error || "Your wallet needs updating, please log in again."));
          setView("onboarding");
        } else if (data?.code === "WALLET_CHECK_FAILED") {
          // Transient Circle failure (timeout/5xx): NOT stale — retry, and
          // never claim the wallet needs updating.
          setOnboardingError(String(data?.error || "Could not verify your wallet right now. Try again."));
          setView("onboarding");
        } else {
          setView("onboarding");
        }
      })
      .catch(() => setView("onboarding"))
      .finally(() => setCheckingSession(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Email login (backend email-auth flow) ──
  const requestLoginCode = async () => {
    const email = loginEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setLoginMsg("Enter a valid email address first.");
      return;
    }
    setLoginBusy(true);
    setLoginMsg(null);
    try {
      const res = await fetch("/api/consumer/email-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      await res.json().catch(() => ({}));
      // Always generic (anti-enumeration): a code is on its way when the
      // address can receive one. Codes expire after a few minutes.
      setLoginStep("code");
      setLoginMsg("Check your inbox for the sign-in code (and spam/junk). It expires in a few minutes.");
      setLoginCooldown(30);
    } catch {
      setLoginMsg("Could not request a code. Check your connection and try again.");
    } finally {
      setLoginBusy(false);
    }
  };

  const confirmLoginCode = async () => {
    const email = loginEmail.trim().toLowerCase();
    const code = loginCode.trim();
    if (!/^\d{6}$/.test(code)) {
      setLoginMsg("Enter the 6-digit code from your email.");
      return;
    }
    setLoginBusy(true);
    setLoginMsg(null);
    try {
      const res = await fetch("/api/consumer/email-auth", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, code }),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.code === "WALLET_NEEDS_UPDATE") {
        // Server hid the address (stale wallet) — surface the repair path,
        // never a dead deposit target.
        setWalletStaleMessage(String(data?.error || "Your wallet needs updating, please log in again."));
        setLoginCode("");
        setLoginStep("enter");
        return;
      }
      if (!res.ok || !data?.success || !data?.account?.walletAddress) {
        const raw = String(data?.error || "That code did not verify.");
        setLoginMsg(
          /invalid|expired/i.test(raw)
            ? `${raw} Codes expire after a few minutes and can be used only once — request a new code below if needed.`
            : raw
        );
        return;
      }
      // Session cookie is set server-side; the SAME wallet resolves for a
      // returning email — never a second wallet-creation panel.
      if (bridgeEmailOpen) {
        // Opened from the Bridge screen: complete the invariant path —
        // verified consumer identity → CIRCLE wallet → return to Bridge
        // with the external wallet re-verified (signature challenge).
        await completeBridgeEmailOnboarding(data);
        setLoginCode("");
        setLoginStep("enter");
        return;
      }
      applySessionAccount(data.account, data.isNew === true);
      setEmailAuthOpen(false);
      setLoginCode("");
      setLoginStep("enter");
      setOnboardingError(null);
      setView("home");
    } catch {
      setLoginMsg("Could not verify the code. Check your connection and try again.");
    } finally {
      setLoginBusy(false);
    }
  };

  // ── Consumer discovery: load consumer walletId for hiring + discovery fetching ──
  useEffect(() => {
    if (!walletAddress) return;
    fetch("/api/consumer/session")
      .then((r) => r.json())
      .then((data) => {
        if (data.success && data.account) {
          if (data.account.circleWalletId) setConsumerWalletId(data.account.circleWalletId);
        }
      })
      .catch(() => {});
  }, [walletAddress]);

  const fetchDiscovery = async () => {
    setDiscoverLoading(true);
    setDiscoverError(null);
    try {
      const params = buildDiscoveryParams({
        search: discoverSearch || undefined,
        skill: discoverSkill || undefined,
        minTrust: discoverMinTrust ? Number(discoverMinTrust) : null,
        sortBy: discoverSortBy,
        limit: 20,
      });
      const res = await fetch(`/api/agents/discover?${params}`);
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Discovery unavailable (${res.status})`);
      if (!data || !Array.isArray(data.agents)) throw new Error("Discovery response malformed");
      const valid = isolateValidAgents(data.agents);
      setDiscoverAgents(valid);
      setDiscoverHasMore(!!data.pagination?.hasMore);
      if (valid.length < (data.agents?.length ?? 0)) {
        console.warn(`[discover] filtered ${data.agents.length - valid.length} malformed agent(s)`);
      }
    } catch (e: any) {
      setDiscoverError(e.message || "Could not load discovery");
      setDiscoverAgents([]);
    } finally {
      setDiscoverLoading(false);
    }
  };

  useEffect(() => {
    if (view === "discover") fetchDiscovery();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  const openAgentDetail = async (agent: any) => {
    setSelectedAgent(agent);
    setCardData(null);
    setCardError(null);
    setHireResult(null);
    setCardLoading(true);
    const id = agent?.id;
    if (!id) {
      setCardError("Agent record missing registry ID");
      setCardLoading(false);
      return;
    }
    try {
      const res = await fetch(`/api/agents/${id}/card`);
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Card unavailable (${res.status})`);
      const card = data?.agentCard ?? data;
      if (!card || typeof card !== "object") throw new Error("Card response malformed");
      setCardData(card);
      // Prefill hire description from agent context
      if (card.description) setHireDescription(`Hire ${card.name}: ${String(card.description).slice(0, 80)}`);
    } catch (e: any) {
      setCardError(e.message);
    } finally {
      setCardLoading(false);
    }
  };

  const handleHire = async () => {
    if (!selectedAgent || !cardData) return;
    if (!walletAddress) {
      setHireResult({ success: false, error: "Connect a wallet before hiring." });
      return;
    }
    if (!consumerWalletId) {
      setHireResult({ success: false, error: "Hiring needs a FlareHQ wallet. Create one with email, or connect a wallet that already has one." });
      return;
    }
    if (!isServiceable(cardData.status ?? selectedAgent.status)) {
      setHireResult({ success: false, error: "This agent is not currently serviceable — hiring would fail validation." });
      return;
    }
    setHireBusy(true);
    setHireResult(null);
    try {
      const data = await protectedFetch(`/api/agents/${selectedAgent.id}/hire`, { method: "POST" }, {
        clientWalletId: consumerWalletId,
        description: hireDescription || `Hire ${cardData.name}`,
        criteria: { requirements: [hireDescription || "Deliver as described"] },
        budget: Number(hireBudget) || 1,
      });
      setHireResult({ success: true, message: `Hire started — job ${data.jobId} created`, reference: data.jobId, txHash: data.txHash, explorerUrl: `${explorerTx(data.txHash)}` });
    } catch (e: any) {
      setHireResult({ success: false, error: e.message });
    } finally {
      setHireBusy(false);
    }
  };

  // ── Wallet / session functions ──
  const connectExisting = async () => {
    // Wallet-connect path: the ONLY way to connect an existing wallet is a
    // real wallet integration (wagmi EIP-6963 injected providers on desktop,
    // WalletConnect where configured) — never a typed/pasted address. If
    // nothing is connected yet, open the connector picker and resume this
    // flow once a wallet actually connects (resumeConnectRef).
    if (!isConnected || !connectedAddress) {
      setConnectPickerOpen(true);
      resumeConnectRef.current = true;
      setOnboardingError(
        hasInjectedProvider()
          ? "Connect your wallet extension first — pick it below, then this connection continues."
          : "No wallet extension detected. Pick one below, or continue with email instead — no extension needed."
      );
      return;
    }

    setOnboardingError(null);
    setCreatingWallet(true);
    try {
      const address = connectedAddress;
      // 1. Get a challenge from the server (nonce cookie + SIWE-style
      // message). The challenge is bound to the address being claimed, so
      // a signature for one address can't be replayed against another.
      const challengeRes = await fetch(`/api/consumer/session?nonce=1&address=${address}`);
      const challengeData = await challengeRes.json();
      if (!challengeData.success || !challengeData.message) {
        throw new Error(challengeData.error || "Could not start wallet connection.");
      }

      // 2. Ask the user's connected wallet to sign the challenge from the
      // connected address. If they don't control that address, the wallet
      // refuses — nothing is sent to the server.
      const signature = await signMessageAsync({
        message: challengeData.message,
        account: address as Address,
      });

      // 3. Exchange signature → session cookie.
      const res = await fetch("/api/consumer/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ walletAddress: address, message: challengeData.message, signature }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || "Could not connect that wallet.");
      applySessionAccount(data.account);
      setView("home");
    } catch (e: any) {
      const lower = String(e?.shortMessage ?? e?.message ?? '').toLowerCase();
      const message = lower.includes('user rejected') || lower.includes('user denied')
        ? 'Signature was cancelled. No changes were made.'
        : friendlyWalletError(e);
      setOnboardingError(message);
    } finally {
      setCreatingWallet(false);
    }
  };

  // A4: when a wallet gets connected (via the picker, or automatically on
  // page load while a connection flow is pending), resume the sign-challenge
  // flow with the address the user typed.
  useEffect(() => {
    if (!isConnected || !resumeConnectRef.current) return;
    resumeConnectRef.current = false;
    setConnectPickerOpen(false);
    setOnboardingError(null);
    connectExisting();
    // connectExisting reads connectedAddress at call time — after the
    // picker's connectAsync resolves, useAccount() already exposes the fresh
    // connected address.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConnected]);

  // ── OTP resend cooldown ticker (Part 4) ──
  useEffect(() => {
    if (emailCooldown <= 0 && loginCooldown <= 0) return;
    const t = setTimeout(() => {
      setEmailCooldown((s) => Math.max(0, s - 1));
      setLoginCooldown((s) => Math.max(0, s - 1));
    }, 1000);
    return () => clearTimeout(t);
  }, [emailCooldown, loginCooldown]);

  // ── Wallet switch: challenge → sign → replace session (Part 1) ──
  // Same nonce/signature ownership challenge as connectExisting — the ONLY
  // auth system (wagmi connectAsync + signMessageAsync + POST
  // /api/consumer/session). Resolves the session ONLY on success; throws
  // otherwise so the caller never partially switches wallets.
  const authenticateWalletAddress = async (address: string) => {
    const challengeRes = await fetch(`/api/consumer/session?nonce=1&address=${address}`);
    const challengeData = await challengeRes.json();
    if (!challengeData.success || !challengeData.message) {
      throw new Error(challengeData.error || "Could not start wallet connection.");
    }
    const signature = await signMessageAsync({
      message: challengeData.message,
      account: address as Address,
    });
    const res = await fetch("/api/consumer/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ walletAddress: address, message: challengeData.message, signature }),
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || "Could not connect that wallet.");
    return data;
  };

  const openWalletSwitch = () => {
    setSwitchError(null);
    setSwitchOpen(true);
    switchReturnRef.current = view;
    setWalletMenuOpen(false);
  };

  const completeWalletSwitch = async (address: string) => {
    setSwitchBusy(true);
    setSwitchError(null);
    try {
      const data = await authenticateWalletAddress(address);
      // Explicit switch only: the previous session is replaced exactly
      // here, after the new wallet proved ownership — never silently.
      applySessionAccount(data.account);
      setJustCreatedWallet(false);
      setSwitchOpen(false);
      // A reconnect re-proves the external wallet, which is what writes the
      // bridge-destination link when it is unset or dangling — including the
      // case where the reconnected address is the SAME one already in session
      // (no sessionAddress change would otherwise re-resolve the preview).
      refreshBridgeDestination();
      // from there) — never onboarding, never a blank state.
      setView(switchReturnRef.current);
    } catch (e: any) {
      // Session preserved: walletAddress/walletType are untouched, so the
      // managed-wallet session survives cancel, connection failure, and
      // signature failure alike.
      const lower = String(e?.shortMessage ?? e?.message ?? '').toLowerCase();
      setSwitchError(
        lower.includes('user rejected') || lower.includes('user denied')
          ? 'Signature was cancelled. Your current wallet session is unchanged.'
          : friendlyWalletError(e)
      );
    } finally {
      setSwitchBusy(false);
    }
  };

  // Connect via a chosen connector, then run the ownership challenge for the
  // newly connected address. A cancelled picker or failed connect never
  // touches the existing session.
  const switchViaConnector = async (connectorUid: string) => {
    setSwitchError(null);
    setSwitchBusy(true);
    try {
      const target = dedupedConnectors.find((c) => c.uid === connectorUid);
      if (!target) throw new Error('Wallet connector unavailable.');
      const result = await guardedConnectAsync(target).catch((e) => {
        throw e;
      });
      // Suppressed double-fire (another attempt already in flight) — its
      // continuation owns the post-connect challenge work; do nothing here.
      if (!result) return;
      const picked = (result as unknown as { accounts?: string[] })?.accounts?.[0] ?? connectedAddress;
      if (!picked) throw new Error('Wallet connected, but no address was exposed. Try again.');
      await completeWalletSwitch(picked);
    } catch (e: any) {
      const lower = String(e?.shortMessage ?? e?.message ?? '').toLowerCase();
      if (lower.includes('user rejected') || lower.includes('user denied')) {
        // Picker/connection cancelled — stay on the Swap screen with the
        // managed-wallet session intact; a transient hint only.
        setSwitchError('Connection was cancelled. Your current wallet session is unchanged.');
      } else {
        setSwitchError(friendlyWalletError(e));
      }
      setSwitchBusy(false);
    }
  };

  // ── Bridge → email onboarding (the ONLY wallet-creation path) ──
  // INVARIANT: a FlareHQ CIRCLE wallet is NEVER provisioned directly from a
  // connected EXTERNAL wallet. "Continue with email" enters the EXISTING
  // email-auth flow (OTP → verified consumer identity → create/retrieve the
  // CIRCLE wallet server-side), then returns the user to the Bridge view —
  // the destination link is re-resolved server-side, never trusted from here.
  const startBridgeEmailOnboarding = () => {
    // Preserve bridge context: the bridge component stays mounted, so the
    // selected source chain, connected external wallet, and amount survive
    // automatically; only the email form overlays it.
    bridgeEmailReturnRef.current = { prevWalletAddress: walletAddress };
    setBridgeReconnectHint(false);
    setBridgeEmailNote(null);
    setLoginStep('enter');
    setLoginCode('');
    setLoginMsg(null);
    setBridgeEmailOpen(true);
  };

  const cancelBridgeEmailOnboarding = () => {
    setBridgeEmailOpen(false);
    setBridgeEmailNote(null);
    setBridgeReconnectHint(false);
    setLoginCode('');
    setLoginStep('enter');
    setLoginMsg(null);
    bridgeEmailReturnRef.current = null;
  };

  const completeBridgeEmailOnboarding = async (data: any) => {
    // data.account is the email-verified session account. For a NEW consumer
    // it is the freshly created CIRCLE wallet; for a returning email it is
    // the SAME existing wallet (the server resolves-or-creates — never a
    // second wallet for one email).
    const prev = bridgeEmailReturnRef.current;
    // Returning-email case: the row may already be the EXTERNAL wallet the
    // user came from — nothing to switch back to.
    const cameFromExternal = !!prev && prev.prevWalletAddress !== data.account.walletAddress;
    if (cameFromExternal) {
      // Switch the session BACK to the external wallet so the bridge can
      // continue exactly where it left off. The signature challenge proves
      // the same external wallet is still controlled by this browser.
      try {
        const challengeRes = await fetch(
          `/api/consumer/session?nonce=1&address=${prev!.prevWalletAddress}`
        );
        const challengeData = await challengeRes.json();
        if (!challengeData.success || !challengeData.message) {
          throw new Error(challengeData.error || 'Could not return to your wallet.');
        }
        const signature = await signMessageAsync({
          message: challengeData.message,
          account: prev!.prevWalletAddress as Address,
        });
        const res = await fetch('/api/consumer/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            walletAddress: prev!.prevWalletAddress,
            message: challengeData.message,
            signature,
          }),
        });
        const switchData = await res.json();
        if (!switchData.success) throw new Error(switchData.error || 'Could not return to your wallet.');
        // The server records the bridge-destination link (CIRCLE wallet this
        // session just created/verified ← proven external wallet) when unset
        // or dangling. The session is back on the SAME external address, so
        // signal the Bridge to re-resolve the preview — otherwise it would keep
        // showing the stale "not linked yet" gate after this successful link.
        applySessionAccount(switchData.account);
        setJustCreatedWallet(false);
        refreshBridgeDestination();
      } catch (e: any) {
        // The CIRCLE wallet exists and the email is verified, but the user
        // did not complete the signature to return. Keep the CIRCLE session
        // active and tell them exactly how to finish: reconnect the external
        // wallet — reconnecting records the link server-side and returns to
        // Bridge.
        applySessionAccount(data.account, data.isNew === true);
        setBridgeEmailOpen(false);
        setView('crosschain');
        // Surface the ACTUAL reason (cancelled signature, wallet unavailable)
        // in the reconnect card — never a generic failure claim.
        setBridgeEmailNote(friendlyWalletError(e));
        setBridgeReconnectHint(true);
        return;
      }
    } else {
      applySessionAccount(data.account, data.isNew === true);
    }
    refreshBridgeDestination();
    setBridgeEmailOpen(false);
    setBridgeEmailNote(null);
    setBridgeReconnectHint(false);
    bridgeEmailReturnRef.current = null;
    // Return to the Bridge view: the destination now resolves to the
    // verified FlareHQ wallet (server-side), and the form state is intact.
    setView('crosschain');
  };

  // ── The ONE email-OTP form (shared surface) ──
  // Rendered inline on the onboarding screen and inside the bridge overlay.
  // Same state, same handlers, same endpoints — never a second panel.
  const emailAuthFormCard = (
    <div
      style={{
        width: "100%",
        maxWidth: 440,
        marginInline: "auto",
        display: "flex",
        flexDirection: "column",
        gap: 10,
        marginTop: 12,
        border: "1px solid var(--flow-border, var(--border))",
        borderRadius: 14,
        padding: 16,
        background: "var(--flow-surface, var(--surface))",
        boxSizing: "border-box",
      }}
      aria-label="Continue with email"
    >
      <p style={{ margin: 0, fontSize: 14, fontWeight: 800 }}>FlareHQ wallet</p>
      {bridgeEmailOpen && (
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: "var(--text-secondary)" }}>
          Verify your email to create your free FlareHQ wallet to receive bridged funds.
          Your bridge (source chain, wallet, and amount) is kept and you return to it after.
        </p>
      )}
      {loginStep === "enter" ? (
        <>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: "var(--text-secondary)" }}>
            Enter your email — we will send a sign-in code. New here? Your FlareHQ wallet is created automatically.
          </p>
          <input
            style={styles.input}
            value={loginEmail}
            onChange={(e) => setLoginEmail(e.target.value)}
            placeholder="you@example.com"
            inputMode="email"
            autoComplete="email"
            aria-label="Email address"
          />
          <button style={styles.primaryButton} disabled={loginBusy} onClick={requestLoginCode}>
            {loginBusy ? "Sending…" : "Send sign-in code"}
          </button>
        </>
      ) : (
        <>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: "var(--text-secondary)" }}>
            Enter the 6-digit code sent to {loginEmail.trim() || "your email"}.
          </p>
          <input
            style={styles.input}
            value={loginCode}
            onChange={(e) => setLoginCode(e.target.value)}
            placeholder="6-digit code"
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-label="Sign-in code"
          />
          <button style={styles.primaryButton} disabled={loginBusy} onClick={confirmLoginCode}>
            {loginBusy ? "Verifying…" : "Verify & continue"}
          </button>
          <button
            style={styles.secondaryButton}
            onClick={requestLoginCode}
            disabled={loginBusy || loginCooldown > 0}
          >
            {loginCooldown > 0 ? `Resend code in ${loginCooldown}s` : "Resend code"}
          </button>
          <button
            style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: 12, cursor: "pointer", padding: 0 }}
            onClick={() => { setLoginStep("enter"); setLoginCode(""); setLoginMsg(null); }}
          >
            Use a different email
          </button>
        </>
      )}
      {loginMsg && <p style={{ margin: 0, fontSize: 13, color: "#3F7A57" }}>{loginMsg}</p>}
      <button
        style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: 12, cursor: "pointer", padding: 0 }}
        onClick={() => {
          if (bridgeEmailOpen) cancelBridgeEmailOnboarding();
          else { setEmailAuthOpen(false); setLoginMsg(null); }
        }}
      >
        Back
      </button>
    </div>
  );

  const disconnectWallet = async () => {
    try {
      await fetch("/api/consumer/session", { method: "DELETE" });
    } catch { }
    setWalletAddress("");
    setWalletType(null);
    setCircleWalletId(null);
    setWalletMode(null);
    setCanServerSign(false);
    setBridgeReconnectHint(false);
    setView("onboarding");
  };

  const resetActionState = () => {
    setRecipient("");
    setAmount("");
    setResult(null);
    setSendCurrency("USDC");
    setRequestCurrency("USDC");
    setSendBalance(null);
    setCrossResult(null);
  };

  const goTo = (v: View) => {
    resetActionState();
    if (!isViewVisible(v)) return;
    if (v === "payroll-chat") {
      router.push("/payroll-chat?account=consumer");
      return;
    }
    setView(v);
  };

  // ── Step-up-aware fetch for value-moving actions (Stage 2) ──
  // Injects the in-memory payment PIN (prompting once per session when a PIN
  // is enrolled) into the x-consumer-pin header. Drops the cached PIN when
  // the server reports a step-up failure so the next attempt re-prompts.
  // Read routes keep using plain fetch — they are intentionally un-gated.
  const protectedFetch = async (url: string, init: RequestInit, body: unknown) => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (security?.hasPin) {
      if (!pinRef.current) {
        const entered = await requestPin({
          title: "Authorize this action",
          description: "Enter your payment PIN to continue.",
          confirmLabel: "Authorize",
        });
        if (!entered) throw new Error("Payment PIN required.");
        pinRef.current = entered;
      }
      headers["x-consumer-pin"] = pinRef.current;
    }
    const res = await fetch(url, { ...init, headers, body: JSON.stringify(body) });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success) {
      if (data?.code === "STEP_UP_FAILED" || data?.code === "STEP_UP_REQUIRED") {
        pinRef.current = null;
      }
      // Wallet-upgrade signal (bridge needs a FlareHQ wallet) is caller
      // UX, not a failure — return it for the caller to handle.
      if (data?.code === "EXTERNAL_WALLET") return data;
      // Attach the server code/status so callers can branch on typed
      // capability codes (EXTERNAL_*, CIRCLE_WALLET_UNBOUND,
      // BRIDGE_SOURCE_UNSUPPORTED, WALLET_UNSUPPORTED) — message-only
      // callers are unaffected.
      const err = new Error(data?.error || `Request failed (${res.status})`) as any;
      err.code = data?.code;
      err.status = res.status;
      throw err;
    }
    return data;
  };

  // ── Action Handlers ──
  // CIRCLE (FlareHQ wallet): ordinary in-app execution — the server moves
  // the funds, no browser popup. EXTERNAL (connected wallet): the backend
  // answers with typed capability codes; those are rendered as honest
  // product copy (the server cannot sign for a wallet it does not
  // control), never as raw errors.
  const handleSend = async () => {
    setLoading(true);
    setResult(null);
    try {
      const initData = await protectedFetch(`/api/payments/initialize`, { method: "POST" }, { amount, currency: sendCurrency, payoutAddress: recipient, merchant: recipient, direction: "send" });

      const settleData = await protectedFetch(`/api/payments/settle`, { method: "POST" }, { reference: initData.reference });

      setResult({ success: true, message: `Sent ${amount} ${sendCurrency} to ${recipient}.`, txHash: settleData.arcTxHash, explorerUrl: settleData.explorerUrl });
    } catch (e: any) {
      setResult({ success: false, error: friendlyCapabilityError(e?.code, e.message) });
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    setLoading(true);
    setResult(null);
    try {
      const data = await protectedFetch(`/api/payments/scheduled`, { method: "POST" }, { payerSCA: walletAddress, receiverSCA: walletAddress, amount, intervalDays: parseInt(frequency), description: "Automatic savings" });
      setResult({ success: true, message: `Saving ${amount} USDC every ${frequency} day(s).`, reference: data.scheduledPayment?.reference });
      refreshSavings();
    } catch (e: any) {
      setResult({ success: false, error: friendlyCapabilityError(e?.code, e.message) });
    } finally {
      setLoading(false);
    }
  };

  // ── Savings plan management (edit / cancel via /api/payments/scheduled) ──
  const startEditSavings = (plan: SavingsPlan) => {
    setEditingRef(plan.reference);
    setEditAmount(String(plan.amount));
    setEditFrequency(String(plan.intervalDays));
  };

  const handleSaveEdit = async () => {
    if (!editingRef) return;
    setSavingsBusyRef(editingRef);
    try {
      await protectedFetch(`/api/payments/scheduled`, { method: "PATCH" }, {
        reference: editingRef,
        amount: parseFloat(editAmount),
        intervalDays: parseInt(editFrequency),
      });
      setEditingRef(null);
      refreshSavings();
    } catch (e: any) {
      setResult({ success: false, error: e.message });
    } finally {
      setSavingsBusyRef(null);
    }
  };

  const handleCancelSavings = async (reference: string) => {
    setSavingsBusyRef(reference);
    try {
      await protectedFetch(`/api/payments/scheduled`, { method: "DELETE" }, { reference });
      if (editingRef === reference) setEditingRef(null);
      refreshSavings();
    } catch (e: any) {
      setResult({ success: false, error: e.message });
    } finally {
      setSavingsBusyRef(null);
    }
  };

  const handleRequest = async () => {
    setLoading(true);
    setResult(null);
    try {
      // This form always requests payment to the session wallet; no funds move.
      const res = await fetch('/api/payments/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount, currency: requestCurrency, merchant: 'Payment request', direction: 'request' }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Could not create request.');
      setResult({ success: true, message: `Your ${amount} ${requestCurrency} payment link is ready to share.`, reference: data.checkoutUrl });
    } catch (e: any) {
      setResult({ success: false, error: e.message });
    } finally {
      setLoading(false);
    }
  };

  const submitHandlers: Record<string, () => void> = { send: handleSend, save: handleSave, request: handleRequest };

  // ── Wallet security actions (Stage 2 / B4) ──
  const refreshSecurityState = async () => {
    try {
      const r = await fetch("/api/consumer/security");
      const data = await r.json();
      if (data.success) {
        setSecurity({
          hasRecoveryEmail: !!data.hasRecoveryEmail,
          maskedEmail: data.maskedEmail ?? null,
          hasPin: !!data.hasPin,
        });
      }
    } catch (e) {
      console.error(e);
    }
  };

  const requestEmailCode = async () => {
    const email = emailInput.trim();
    if (!email) {
      setEmailMsg("Enter an email address first.");
      return;
    }
    setEmailBusy(true);
    setEmailMsg(null);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (security?.hasPin) {
        const entered = await requestPin({
          title: "Change recovery email",
          description: "Enter your payment PIN to send the verification code.",
          confirmLabel: "Send code",
        });
        if (!entered) throw new Error("Payment PIN required.");
        headers["x-consumer-pin"] = entered;
      }
      const res = await fetch("/api/consumer/email", {
        method: "POST",
        headers,
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || "Could not send a code.");
      setEmailStep("code");
      // Anti-enumeration safe: the backend returns generic success even when
      // no code was sent (email attached elsewhere), so the guidance must
      // cover both cases without revealing which happened.
      setEmailMsg(
        "Code requested — check your inbox (and spam/junk). Codes expire after 10 minutes and can be used once. " +
        "If no code arrives within a few minutes, this email may already be linked to another FlareHQ wallet — " +
        "sign out and continue with that email from the sign-in screen, or try a different email."
      );
      setEmailCooldown(30);
    } catch (e: any) {
      setEmailMsg(e.message);
    } finally {
      setEmailBusy(false);
    }
  };

  const confirmEmailCode = async () => {
    setEmailBusy(true);
    setEmailMsg(null);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (security?.hasPin) {
        const entered = await requestPin({
          title: "Confirm recovery email",
          description: "Enter your payment PIN to attach the new recovery email.",
          confirmLabel: "Confirm",
        });
        if (!entered) throw new Error("Payment PIN required.");
        headers["x-consumer-pin"] = entered;
      }
      const res = await fetch("/api/consumer/email", {
        method: "PUT",
        headers,
        body: JSON.stringify({ email: emailInput.trim(), code: emailOtp.trim() }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || "Could not verify the code.");
      setEmailMsg("Recovery email attached.");
      setShowEmailForm(false);
      setEmailInput("");
      setEmailOtp("");
      setEmailStep("enter");
      await refreshSecurityState();
    } catch (e: any) {
      const raw = String(e?.message ?? '');
      // Expired-code path: codes are single-use with a 10-minute window, so
      // a failure usually means expiry or a typo — say so and offer resend.
      setEmailMsg(
        /invalid|expired/i.test(raw)
          ? `${raw} Codes expire after 10 minutes and can be used only once — request a new code below if needed.`
          : raw
      );
    } finally {
      setEmailBusy(false);
    }
  };

  const savePin = async () => {
    if (!/^\d{4,6}$/.test(pinInput)) {
      setPinMsg("PIN must be 4–6 digits.");
      return;
    }
    if (pinInput !== pinConfirm) {
      setPinMsg("PINs do not match.");
      return;
    }
    setPinBusy(true);
    setPinMsg(null);
    try {
      const res = await fetch("/api/consumer/pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: pinInput }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || "Could not set PIN.");
      setPinMsg("Payment PIN set.");
      setShowPinForm(false);
      setPinInput("");
      setPinConfirm("");
      await refreshSecurityState();
    } catch (e: any) {
      setPinMsg(e.message);
    } finally {
      setPinBusy(false);
    }
  };

  // ── Onboarding view ──
  if (checkingSession) {
    return (
      <main style={styles.page} className="flarehq flow-app" data-theme={darkMode ? "dark" : "light"}>
        <style>{FONT_IMPORT}</style>
        <div style={styles.onboardingWrap}>
          <p style={{ ...styles.onboardingSub, textAlign: "center" }}>Loading...</p>
        </div>
      </main>
    );
  }

  if (view === "onboarding") {
    return (
      <main style={styles.page} className="flareHQ flow-app" data-theme={darkMode ? "dark" : "light"}>
        <style>{FONT_IMPORT}</style>
        <div style={styles.onboardingWrap}>
          <div style={styles.headerLeft}>
            <Image
              src="/arcflare-logo.png"
              alt="FlareHQ"
              width={40}
              height={40}
              style={{ borderRadius: 8, flexShrink: 0 }}
            />
            <span style={styles.appName}>FlareHQ Flow</span>
          </div>
          <h1 style={styles.onboardingTitle}>Welcome to FlareHQ</h1>
          <p style={styles.onboardingSub}>
            Use Flow with a FlareHQ wallet or connect your own.
          </p>
          {/* ── Primary: FlareHQ wallet via email. The backend email-auth
              flow (OTP) resolves the existing wallet for a returning email
              or creates the Circle-managed SCA for a new one — no browser
              wallet, no second wallet-creation panel after login.
              Mutual exclusivity: the email UI (button or form) renders only
              while the connect-wallet picker is closed, and the connect UI
              renders only while the email form is closed — exactly one entry
              surface is ever visible. */}
          {!connectPickerOpen && !emailAuthOpen && !bridgeEmailOpen && (
            <>
              <button
                style={styles.primaryButton}
                disabled={creatingWallet || isConnecting}
                onClick={() => { setConnectPickerOpen(false); resumeConnectRef.current = false; setEmailAuthOpen(true); setOnboardingError(null); setLoginMsg(null); setWalletStaleMessage(null); }}
              >
                Continue with email
              </button>
              <div style={styles.orDivider}><span>or</span></div>
            </>
          )}
          {/*
            SHARED email-OTP form — the ONE email onboarding surface. Rendered
            from the onboarding screen (emailAuthOpen) or as an overlay over
            the Bridge screen (bridgeEmailOpen). Never a second onboarding
            panel: both entry points drive the same /api/consumer/email-auth
            flow; the bridge entry returns to the Bridge view after
            verification (completeBridgeEmailOnboarding).
          */}
          {(emailAuthOpen || bridgeEmailOpen) && emailAuthFormCard}
          {!emailAuthOpen && !connectPickerOpen && (
          <button style={styles.secondaryButton} disabled={creatingWallet || isConnecting} onClick={connectExisting}>
            {isConnecting ? "Connecting..." : "Connect a wallet"}
          </button>
          )}
          {/* Onboarding offers exactly: Continue with email, Connect a
              wallet. No Google flow, no Circle SDK ceremony, no duplicate
              wallet-creation panel. */}
          {onboardingError && <p style={styles.onboardingError}>{onboardingError}</p>}
          {/* Stale-wallet signal from the display gate (409 WALLET_NEEDS_UPDATE):
              the server hid the address — re-login repairs via migration. */}
          {walletStaleMessage && <p style={styles.onboardingError}>{walletStaleMessage}</p>}

          {/* A4: connector picker — appears only when "Use this wallet" is
              tapped without an active wallet connection. Uses the same wagmi
              connectors configured in providers.tsx (EIP-6963 injected
              discovery on desktop, WalletConnect QR where configured).
              Hidden while the email form is open (mutual exclusivity). */}
          {connectPickerOpen && !emailAuthOpen && (
            <div
              style={{
                marginTop: 16,
                width: "100%",
                maxWidth: 440,
                marginInline: "auto",
                border: "1px solid var(--flow-border, var(--border))",
                borderRadius: 14,
                padding: 16,
                background: "var(--flow-surface, var(--surface))",
                boxSizing: "border-box",
              }}
            >
              <p style={{ margin: "0 0 10px", fontSize: 12, fontWeight: 700, letterSpacing: 0.5, textTransform: "uppercase", color: "var(--text-secondary)" }}>
                Connect a wallet
              </p>
              {(() => {
                // Real connector detection result (EIP-6963 injected
                // providers + configured WalletConnect) — never faked.
                const pickers = dedupedConnectors;
                if (pickers.length === 0) {
                  return (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <p style={{ margin: 0, fontSize: 14, fontWeight: 800 }}>No wallet found</p>
                      <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
                        You don&apos;t have a browser wallet available right now.
                        Create a free FlareHQ wallet with your email instead.
                      </p>
                      <button
                        style={styles.primaryButton}
                        onClick={() => {
                          setConnectPickerOpen(false);
                          resumeConnectRef.current = false;
                          setOnboardingError(null);
                          setEmailAuthOpen(true);
                          setLoginMsg(null);
                        }}
                      >
                        Continue with email
                      </button>
                      <button
                        style={styles.secondaryButton}
                        onClick={() => {
                          // Re-read live detection: close and let the user
                          // retry once a wallet is installed and detected.
                          setConnectPickerOpen(false);
                          resumeConnectRef.current = false;
                          setOnboardingError(
                            hasInjectedProvider()
                              ? "Still checking — install or unlock your wallet extension, then tap “Connect a wallet” again."
                              : "No wallet extension detected yet — install one, then tap “Connect a wallet” again, or continue with email."
                          );
                        }}
                      >
                        Try connecting again
                      </button>
                    </div>
                  );
                }
                return pickers.map((c) => (
                  <button
                    key={c.uid}
                    disabled={isConnecting}
                    onClick={() => {
                      // Guarded: a second tap before re-render no-ops inside
                      // guardedConnectAsync instead of opening a second
                      // WalletConnect session.
                      guardedConnectAsync(c).catch((e) =>
                        setOnboardingError(friendlyWalletError(e))
                      );
                    }}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      width: "100%",
                      padding: "11px 14px",
                      marginBottom: 8,
                      borderRadius: 10,
                      border: "1px solid var(--flow-border, var(--border))",
                      background: "transparent",
                      color: "var(--flow-text, var(--text))",
                      fontSize: 14,
                      fontWeight: 600,
                      cursor: isConnecting ? "not-allowed" : "pointer",
                      boxSizing: "border-box",
                    }}
                  >
                    <ConnectorLogo c={c} />
                    {friendlyConnectorLabel(c)}
                    <span style={{ marginLeft: "auto", fontSize: 12, color: "var(--text-secondary)" }}>→</span>
                  </button>
                ));
              })()}
              <button
                onClick={() => setConnectPickerOpen(false)}
                style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: 12, cursor: "pointer", padding: 0, marginTop: 4 }}
              >
                Cancel
              </button>
            </div>
          )}

          <p style={styles.footnote}>Built on Arc · Settled in USDC or EURC</p>
        </div>
      </main>
    );
  }

  // ── Main Dashboard ──
  return (
    <main style={styles.page} className="flareHQ flow-app" data-theme={darkMode ? "dark" : "light"}>
      <style>{FONT_IMPORT}</style>
      <header style={styles.header}>
        <div style={styles.headerLeft}>
          <Image
            src="/arcflare-logo.png"
            alt="FlareHQ"
            width={32}
            height={32}
            style={{ borderRadius: 6, flexShrink: 0 }}
          />
          <span style={styles.appName}>FlareHQ Flow</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            style={styles.themeToggle}
            onClick={() => setDarkMode((d) => !d)}
            title={darkMode ? "Switch to light mode" : "Switch to dark mode"}
          >
            {darkMode ? "☀️" : "🌙"}
          </button>
          <div style={{ position: 'relative' }}>
            <button
              style={styles.walletPill}
              onClick={() => setWalletMenuOpen((o) => !o)}
              title={friendlyWalletKind(walletType)}
              aria-label="Wallet options"
            >
              {walletAddress.slice(0, 6)}...{walletAddress.slice(-4)}
            </button>
            {/* Server-proved mainnet liveness only — never on testnet. */}
            {walletVerified && !isTestnet && (
              <span
                title="Server-verified Arc Mainnet wallet"
                style={{ display: 'block', textAlign: 'right', fontSize: 10, color: '#0D7C5F', fontWeight: 700, marginTop: 2 }}
              >
                Arc Mainnet ✓ verified
              </span>
            )}
            {walletMenuOpen && (
              <>
                <div
                  style={{ position: 'fixed', inset: 0, zIndex: 10 }}
                  onClick={() => setWalletMenuOpen(false)}
                />
                <div
                  style={{
                    position: 'absolute', top: '110%', right: 0, zIndex: 11,
                    background: 'var(--flow-surface)', border: '1px solid var(--flow-border)', borderRadius: 12,
                    boxShadow: '0 8px 20px rgba(0,0,0,0.12)', overflow: 'hidden', minWidth: 180,
                  }}
                >
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(walletAddress);
                      setAddressCopied(true);
                      setTimeout(() => setAddressCopied(false), 1500);
                    }}
                    style={{
                      width: '100%', textAlign: 'left', padding: '10px 14px', background: 'none',
                      border: 'none', fontSize: 13, color: 'var(--flow-text)', cursor: 'pointer',
                    }}
                  >
                    {addressCopied ? '✓ Copied' : '📋 Copy address'}
                  </button>
                  <button
                    onClick={openWalletSwitch}
                    style={{
                      width: '100%', textAlign: 'left', padding: '10px 14px', background: 'none',
                      border: 'none', borderTop: '1px solid var(--flow-border)', fontSize: 13, color: 'var(--flow-text)', cursor: 'pointer',
                    }}
                  >
                    ⇄ Connect another wallet
                  </button>
                  <button
                    onClick={() => {
                      setWalletMenuOpen(false);
                      disconnectWallet();
                    }}
                    style={{
                      width: '100%', textAlign: 'left', padding: '10px 14px', background: 'none',
                      border: 'none', borderTop: '1px solid var(--flow-border)', fontSize: 13, color: '#C0563A', cursor: 'pointer',
                    }}
                  >
                    ⎋ Disconnect
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      <div style={styles.contentArea}>
        {view === "home" && (
          <>
            <section style={styles.hero}>
              <p style={styles.eyebrow}>Money, simplified</p>
              <h1 style={styles.heroTitle}>Your money,<br />moving on its own.</h1>
              <p style={styles.heroSub}>Send to anyone. Save without thinking. Get paid in seconds.</p>
            </section>

            {/* Recoverable account state from the backend session
                (mode/canServerSign): a FlareHQ wallet missing its signing
                identity cannot move money — say so plainly, move nothing. */}
            {(walletType ?? "").toUpperCase() === "CIRCLE" && (!canServerSign || !circleWalletId) && (
              <section style={styles.faucetBanner}>
                <div>
                  <p style={{ margin: "0 0 4px", fontWeight: 700, fontSize: 14 }}>Your FlareHQ wallet needs attention</p>
                  <p style={{ margin: 0, fontSize: 13, color: "var(--flow-text-muted)" }}>
                    Money-moving features are paused until it is repaired — no funds moved. Try again later or contact support.
                  </p>
                </div>
              </section>
            )}

            {isTestnet && justCreatedWallet && (
              <section style={styles.faucetBanner}>
                <div>
                  <p style={{ margin: "0 0 4px", fontWeight: 700, fontSize: 14 }}>🎉 Wallet created!</p>
                  <p style={{ margin: 0, fontSize: 13, color: "var(--flow-text-muted)" }}>
                    Grab some free test USDC to try sending, saving, and bridging.
                  </p>
                </div>
                <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                  <a
                    href="https://faucet.circle.com/"
                    target="_blank"
                    rel="noopener noreferrer"
                    style={styles.faucetButton}
                  >
                    Get Test USDC
                  </a>
                  <button style={styles.faucetDismiss} onClick={() => setJustCreatedWallet(false)}>✕</button>
                </div>
              </section>
            )}

            <section style={styles.balanceCard} aria-label="Wallet balance">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <p style={{ margin: 0, fontSize: 12, color: "var(--flow-text-faint)", textTransform: "uppercase", letterSpacing: 0.5 }}>
                  Balance
                </p>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <div role="group" aria-label="Balance currency" style={{ display: "flex", gap: 6, background: "rgba(255,255,255,0.08)", borderRadius: 14, padding: 3 }}>
                    {(["USDC", "EURC"] as const).map((c) => (
                      <button
                        key={c}
                        onClick={() => {
                          setBalanceCurrency(c);
                          setBalance(null);
                          refreshBalance(c);
                        }}
                        disabled={balanceLoading}
                        aria-label={`Show ${c} balance`}
                        aria-pressed={balanceCurrency === c}
                        title={`Show ${c} balance`}
                        style={{
                          padding: "3px 10px", borderRadius: 11, fontSize: 11, fontWeight: 700, cursor: "pointer",
                          border: "none",
                          background: balanceCurrency === c ? "#FBF8F3" : "transparent",
                          color: balanceCurrency === c ? "#1C1B19" : "rgba(251,248,243,0.65)",
                        }}
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                  <button
                    onClick={() => refreshBalance()}
                    disabled={balanceLoading}
                    aria-label="Refresh balance"
                    title="Refresh balance"
                    style={{
                      background: "rgba(255,255,255,0.1)", color: "#FBF8F3",
                      border: "none", borderRadius: 8, fontSize: 14, lineHeight: 1,
                      padding: "6px 10px", cursor: balanceLoading ? "default" : "pointer",
                      opacity: balanceLoading ? 0.6 : 1, flexShrink: 0,
                    }}
                  >
                    {balanceLoading ? "…" : "↻"}
                  </button>
                </div>
              </div>
              <p
                style={{ margin: "8px 0 0", fontSize: "clamp(28px, 5vw, 36px)", fontWeight: 700, fontFamily: "'Fraunces', serif" }}
                aria-live="polite"
                aria-label={`Balance: ${balance !== null ? parseFloat(balance).toFixed(2) : "unavailable"} ${balanceCurrency}`}
              >
                {balanceLoading ? "..." : balance !== null ? `${parseFloat(balance).toFixed(2)}` : "—"}
                <span style={{ fontSize: 16, fontWeight: 500, color: "rgba(251,248,243,0.6)", marginLeft: 6 }}>{balanceCurrency}</span>
              </p>
              <p style={{ margin: "4px 0 0", fontSize: 12, color: "rgba(251,248,243,0.6)" }}>
                {balanceCurrency} balance · settles on Arc
              </p>
            </section>

            {/* ── Wallet security panel (Stage 2 / B4) — a security panel, not
                a marketing settings page. Shows the states explicitly and
                flips each ⚠ to ✓ once configured. The wallet-kind row
                shows for everyone (FlareHQ wallet vs connected wallet);
                recovery-email + payment-PIN rows render for FlareHQ (CIRCLE)
                wallets only — connected wallets see the self-custody line
                instead, since FlareHQ cannot add recovery or a PIN to a
                wallet it doesn't custody. */}
            <section style={styles.securityCard} aria-label="Wallet security">
              <p style={{ margin: "0 0 10px", fontSize: 13, fontWeight: 700, color: "var(--flow-text-muted)" }}>Wallet security</p>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={styles.securityRow}>
                  <span style={styles.securityOk}>✓</span>
                  <span style={styles.securityLabel}>{friendlyWalletKind(walletType)}</span>
                  <span style={styles.securityAddr}>{walletAddress ? `${walletAddress.slice(0, 6)}...${walletAddress.slice(-4)}` : ""}</span>
                </div>
                {!showCircleSecurityRows && (
                  <div style={styles.securityRow}>
                    <span style={styles.securityOk}>✓</span>
                    <span style={styles.securityLabel}>Self-custody · recovery and approvals live in your wallet app</span>
                  </div>
                )}
                {showCircleSecurityRows && (
                  <>
                    <div style={styles.securityRow}>
                      <span style={security?.hasRecoveryEmail ? styles.securityOk : styles.securityWarn}>
                        {security?.hasRecoveryEmail ? "✓" : "⚠"}
                      </span>
                      <span style={styles.securityLabel}>
                        {security?.hasRecoveryEmail ? `Recovery email (${security.maskedEmail})` : "No recovery method"}
                      </span>
                      <button
                        style={styles.securityButton}
                        onClick={() => { setShowEmailForm((s) => !s); setEmailMsg(null); setEmailStep("enter"); }}
                      >
                        {security?.hasRecoveryEmail ? "Change" : "Add email recovery"}
                      </button>
                    </div>
                    {showEmailForm && (
                  <div style={styles.securityForm}>
                    {emailStep === "enter" ? (
                      <>
                        <input
                          style={styles.input}
                          value={emailInput}
                          onChange={(e) => setEmailInput(e.target.value)}
                          placeholder="you@example.com"
                          inputMode="email"
                          autoComplete="email"
                        />
                        <button style={styles.secondaryButton} onClick={requestEmailCode} disabled={emailBusy}>
                          {emailBusy ? "Sending..." : "Send code"}
                        </button>
                      </>
                    ) : (
                      <>
                        <input
                          style={styles.input}
                          value={emailOtp}
                          onChange={(e) => setEmailOtp(e.target.value)}
                          placeholder="6-digit code"
                          inputMode="numeric"
                        />
                        <button style={styles.secondaryButton} onClick={confirmEmailCode} disabled={emailBusy}>
                          {emailBusy ? "Verifying..." : "Verify & attach"}
                        </button>
                        <button
                          style={{ ...styles.secondaryButton, marginTop: 0 } as React.CSSProperties}
                          onClick={requestEmailCode}
                          disabled={emailBusy || emailCooldown > 0}
                        >
                          {emailCooldown > 0 ? `Resend code in ${emailCooldown}s` : "Resend code"}
                        </button>
                        <p style={{ margin: 0, fontSize: 12, color: "var(--flow-text-faint)", lineHeight: 1.5 }}>
                          No code? Check spam/junk, then resend. If it never arrives, this email may
                          already belong to another wallet — sign out and continue with that email
                          on the sign-in screen to get back into it.
                        </p>
                      </>
                    )}
                    {emailMsg && <p style={styles.securityMsg}>{emailMsg}</p>}
                  </div>
                )}
                <div style={styles.securityRow}>
                  <span style={security?.hasPin ? styles.securityOk : styles.securityWarn}>
                    {security?.hasPin ? "✓" : "⚠"}
                  </span>
                  <span style={styles.securityLabel}>
                    Payment PIN{" "}
                    <span style={{ fontWeight: 400, color: "var(--flow-text-faint)" }}>
                      {security?.hasPin ? "· Set" : "· Not set"}
                    </span>
                  </span>
                  {!security?.hasPin && (
                    <button
                      style={styles.securityButton}
                      onClick={() => { setShowPinForm((s) => !s); setPinMsg(null); }}
                    >
                      Set payment PIN
                    </button>
                  )}
                </div>
                {!security?.hasPin && (
                  <p style={{ margin: 0, fontSize: 12, color: "var(--flow-text-faint)", lineHeight: 1.5, paddingLeft: 24 }}>
                    Adds extra protection to payments and other money-moving actions.
                  </p>
                )}
                {security?.hasPin && <ConsumerPinSettings key={walletAddress}
                  hasRecoveryEmail={security.hasRecoveryEmail} maskedEmail={security.maskedEmail}
                  onChanged={refreshSecurityState} />}
                {showPinForm && !security?.hasPin && (
                  <div style={styles.securityForm}>
                    <input
                      style={styles.input}
                      value={pinInput}
                      onChange={(e) => setPinInput(e.target.value)}
                      placeholder="4–6 digit PIN"
                      inputMode="numeric"
                      type="password"
                      maxLength={6}
                    />
                    <input
                      style={styles.input}
                      value={pinConfirm}
                      onChange={(e) => setPinConfirm(e.target.value)}
                      placeholder="Confirm PIN"
                      inputMode="numeric"
                      type="password"
                      maxLength={6}
                    />
                    <button style={styles.secondaryButton} onClick={savePin} disabled={pinBusy}>
                      {pinBusy ? "Saving..." : "Save PIN"}
                    </button>
                    {pinMsg && <p style={styles.securityMsg}>{pinMsg}</p>}
                  </div>
                )}
                  </>
                )}
              </div>
            </section>

            <section style={styles.actionsGrid} className="flow-actions-grid">
              <a href="/escrow?view=incoming" style={{ ...styles.actionCard, textDecoration: "none", color: "inherit" }}>
                <span style={styles.actionIconBadge}><span style={styles.actionIcon}>🔒</span></span>
                <span style={styles.actionLabel}>Escrows</span>
                <span style={styles.actionSub}>Payments held for you until you confirm delivery</span>
              </a>
              <button style={styles.actionCard} onClick={() => goTo("send")}>
                <span style={styles.actionIconBadge}><span style={styles.actionIcon}>💸</span></span>
                <span style={styles.actionLabel}>Send money</span>
                <span style={styles.actionSub}>Pay anyone instantly</span>
              </button>
              {isViewVisible("save") && (
              <button style={styles.actionCard} onClick={() => goTo("save")}>
                <span style={styles.actionIconBadge}><span style={styles.actionIcon}>🐷</span></span>
                <span style={styles.actionLabel}>Save automatically</span>
                <span style={styles.actionSub}>Set money aside on a schedule</span>
              </button>
              )}
              <button style={styles.actionCard} onClick={() => goTo("request")}>
                <span style={styles.actionIconBadge}><span style={styles.actionIcon}>📥</span></span>
                <span style={styles.actionLabel}>Request payment</span>
                <span style={styles.actionSub}>Get a link to share</span>
              </button>
              <button style={styles.actionCard} onClick={() => goTo("crosschain")}>
                <span style={styles.actionIconBadge}><span style={styles.actionIcon}>🌉</span></span>
                <span style={styles.actionLabel}>Bridge to Arc</span>
                <span style={styles.actionSub}>Move USDC into Arc</span>
              </button>
              {isViewVisible("swap") && (
              <button style={styles.actionCard} onClick={() => goTo("swap")}>
                <span style={styles.actionIconBadge}><span style={styles.actionIcon}>🔄</span></span>
                <span style={styles.actionLabel}>Swap tokens</span>
                <span style={styles.actionSub}>Swap USDC, EURC, and cirBTC on Arc</span>
              </button>
              )}
              {isViewVisible("payroll-chat") && (
              <button style={styles.actionCard} onClick={() => goTo("payroll-chat")}>
                <span style={styles.actionIconBadge}><span style={styles.actionIcon}>💬</span></span>
                <span style={styles.actionLabel}>Payroll Chat</span>
                <span style={styles.actionSub}>Manage payroll with natural language</span>
              </button>
              )}
            </section>

            {isTestnet && (
              <section style={styles.faucetCard}>
                <div>
                  <p style={{ margin: "0 0 2px", fontWeight: 700, fontSize: 13 }}>Need more test USDC?</p>
                  <p style={{ margin: 0, fontSize: 12, color: "var(--flow-text-faint)" }}>Opens Circle's official Arc testnet faucet.</p>
                </div>
                <a href="https://faucet.circle.com/" target="_blank" rel="noopener noreferrer" style={styles.faucetCardLink}>
                  Open faucet ↗
                </a>
              </section>
            )}

            <section>
              <p style={{ margin: "0 0 10px", fontSize: 13, fontWeight: 700, color: "var(--flow-text-muted)" }}>Recent Activity</p>
              {activity.length === 0 ? (
                <p style={{ margin: 0, fontSize: 13, color: "var(--flow-text-faint)" }}>No transactions yet.</p>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {activity.map((a) => (
                    a.kind === "swap" ? (
                    <div key={a.reference} style={styles.activityRow}>
                      <div>
                        <p style={{ margin: "0 0 2px", fontSize: 13, fontWeight: 600 }}>
                          Swapped {a.inputAmountDisplay} {a.inputSymbol} → {a.outputAmountDisplay} {a.outputSymbol}
                        </p>
                        <p style={{ margin: 0, fontSize: 11, color: "#3F7A57" }}>
                          {new Date(a.timestamp).toLocaleString()} · <span style={{ fontWeight: 700, color: "#3F7A57" }}>SWAP COMPLETE</span>
                        </p>
                        {a.explorerUrl ? (
                          <a href={a.explorerUrl} target="_blank" rel="noopener noreferrer" style={styles.resultLink}>
                            View on ArcScan
                          </a>
                        ) : null}
                      </div>
                      <p style={{ margin: 0, fontWeight: 700, fontSize: 14, color: "#3F7A57" }}>
                        +{a.outputAmountDisplay} {a.outputSymbol}
                      </p>
                    </div>
                    ) : (
                    <div key={a.reference} style={styles.activityRow}>
                      <div>
                        <p style={{ margin: "0 0 2px", fontSize: 13, fontWeight: 600 }}>
                          {a.direction === "out" ? "Sent" : "Received"}
                          {a.counterparty ? ` ${a.direction === "out" ? "to" : "from"} ${a.counterparty.slice(0, 6)}...${a.counterparty.slice(-4)}` : ""}
                        </p>
                        <p style={{ margin: 0, fontSize: 11, color: a.status === "EXPIRED" ? "#C0563A" : a.status === "SUCCESS" ? "#3F7A57" : "var(--flow-text-faint)" }}>
                          {new Date(a.timestamp).toLocaleString()} · <span style={{ fontWeight: 700, color: a.status === "EXPIRED" ? "#C0563A" : a.status === "SUCCESS" ? "#3F7A57" : "#8a7560" }}>{paymentStatusLabel(a.status)}</span>
                        </p>
                        {a.explorerUrl ? (
                          <a href={a.explorerUrl} target="_blank" rel="noopener noreferrer" style={styles.resultLink}>
                            View on ArcScan
                          </a>
                        ) : (
                          <p style={{ margin: 0, fontSize: 11, color: a.status === "EXPIRED" ? "#C0563A" : "var(--flow-text-faint)" }}>
                            {a.status === "SUCCESS" ? null : paymentStatusLabel(a.status)}
                          </p>
                        )}
                      </div>
                      <p style={{ margin: 0, fontWeight: 700, fontSize: 14, color: a.direction === "out" ? "#C0563A" : "#3F7A57" }}>
                        {a.direction === "out" ? "-" : "+"}{a.amount.toFixed(2)} {a.currency || a.token?.symbol || "USDC"}
                      </p>
                    </div>
                    )
                  ))}
                </div>
              )}
            </section>

            <p style={styles.footnote}>Built on Arc · Settled in USDC or EURC · Every transfer is real and onchain</p>
          </>
        )}

        {/* ── Your savings plans (Save view) ── */}
        {view === "save" && walletAddress && (
          <section style={{ marginBottom: 24 }}>
            <p style={{ margin: "0 0 10px", fontSize: 13, fontWeight: 700, color: "var(--flow-text-muted)" }}>
              Your savings plans
            </p>
            {savingsLoading && savingsPlans.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, color: "var(--flow-text-faint)" }}>Loading your plans...</p>
            ) : savingsPlans.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, color: "var(--flow-text-faint)" }}>
                No active saving plans yet — set one up below and it will appear here.
              </p>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {savingsPlans.map((plan) => (
                  <div key={plan.reference} style={{ background: "var(--flow-surface-2)", borderRadius: 12, padding: "12px 14px" }}>
                    {editingRef !== plan.reference ? (
                      <>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                          <p style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>
                            ${plan.amount.toFixed(2)} <span style={{ fontWeight: 500, color: "var(--flow-text-muted)" }}>every {plan.intervalDays} day(s)</span>
                          </p>
                          <span style={{ fontSize: 11, fontWeight: 700, color: "#3F7A57", background: "rgba(63,122,87,0.12)", padding: "3px 8px", borderRadius: 8 }}>
                            ACTIVE
                          </span>
                        </div>
                        <p style={{ margin: "4px 0 0", fontSize: 11, color: "var(--flow-text-faint)" }}>
                          Next run {new Date(plan.nextRunAt).toLocaleString()} · {plan.runCount} run(s) so far
                        </p>
                        <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                          <button
                            style={{ flex: 1, padding: "8px 0", borderRadius: 10, border: "1px solid var(--flow-border)", background: "var(--flow-surface)", color: "var(--flow-text)", fontSize: 12, fontWeight: 600, cursor: "pointer" }}
                            onClick={() => startEditSavings(plan)}
                            disabled={savingsBusyRef === plan.reference}
                          >
                            ✏️ Edit
                          </button>
                          <button
                            style={{ flex: 1, padding: "8px 0", borderRadius: 10, border: "1px solid #F0D5C9", background: "var(--flow-surface)", color: "#C0563A", fontSize: 12, fontWeight: 600, cursor: "pointer" }}
                            onClick={() => handleCancelSavings(plan.reference)}
                            disabled={savingsBusyRef === plan.reference}
                          >
                            {savingsBusyRef === plan.reference ? "Cancelling..." : "✕ Cancel plan"}
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <p style={{ margin: "0 0 10px", fontSize: 13, fontWeight: 600 }}>Edit this plan</p>
                        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                          <div style={styles.field}>
                            <label style={styles.label}>Amount (USDC)</label>
                            <input style={styles.input} type="number" value={editAmount} onChange={(e) => setEditAmount(e.target.value)} placeholder="0.00" />
                          </div>
                          <div style={styles.field}>
                            <label style={styles.label}>How often? (days)</label>
                            <div style={styles.freqRow}>
                              {[{ label: "Daily", val: "1" }, { label: "Weekly", val: "7" }, { label: "Monthly", val: "30" }].map((f) => (
                                <button key={f.val} style={editFrequency === f.val ? styles.freqPillActive : styles.freqPill} onClick={() => setEditFrequency(f.val)}>
                                  {f.label}
                                </button>
                              ))}
                            </div>
                            <input style={{ ...styles.input, marginTop: 6 }} type="number" min="1" value={editFrequency} onChange={(e) => setEditFrequency(e.target.value)} placeholder="Custom interval in days" />
                          </div>
                          <div style={{ display: "flex", gap: 8 }}>
                            <button
                              style={{ flex: 1, padding: "10px 0", borderRadius: 10, border: "none", background: "#1C1B19", color: "#FBF8F3", fontSize: 13, fontWeight: 600, cursor: "pointer" }}
                              onClick={handleSaveEdit}
                              disabled={savingsBusyRef === plan.reference || !editAmount || parseInt(editFrequency) <= 0}
                            >
                              {savingsBusyRef === plan.reference ? "Saving..." : "Save changes"}
                            </button>
                            <button
                              style={{ flex: 1, padding: "10px 0", borderRadius: 10, border: "1px solid var(--flow-border)", background: "var(--flow-surface)", color: "var(--flow-text)", fontSize: 13, fontWeight: 600, cursor: "pointer" }}
                              onClick={() => setEditingRef(null)}
                              disabled={savingsBusyRef === plan.reference}
                            >
                              Discard
                            </button>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* ── Send / Save / Request ── */}
        {(view === "send" || view === "save" || view === "request") && (
          <section style={styles.flowCard}>
            <h2 style={styles.flowTitle}>
              {view === "send" && "Send money"}
              {view === "save" && "Set up automatic saving"}
              {view === "request" && "Request a payment"}
            </h2>
            <div style={styles.flowLine}>
              <span style={styles.flowDot} />
              <span style={styles.flowStroke} />
              <span style={styles.flowDot} />
            </div>

            {/* Save honesty: automatic scheduled saving runs on the
                FlareHQ wallet (the server executes each cycle). A
                connected wallet stays in the user's control, so FlareHQ
                cannot debit it on a schedule — automatic Save is
                unavailable for it. */}
            {view === "save" && (walletType ?? "").toUpperCase() === "EXTERNAL" && !result && (
              <div style={{ background: "var(--flow-surface)", border: "1px solid var(--flow-border)", borderRadius: 14, padding: "14px 16px", marginBottom: 12 }}>
                <p style={{ margin: "0 0 6px", fontWeight: 700, fontSize: 14 }}>Automatic saving isn&apos;t available for this wallet</p>
                <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: "var(--flow-text-muted)" }}>
                  Your connected wallet remains controlled by you — FlareHQ can&apos;t move funds from it on a schedule.
                  Create a FlareHQ wallet with your email to save automatically.
                </p>
              </div>
            )}
            {view === "send" && (walletType ?? "").toUpperCase() === "EXTERNAL" && !result && (
              <div style={{ background: "var(--flow-surface)", border: "1px solid var(--flow-border)", borderRadius: 14, padding: "14px 16px", marginBottom: 12 }}>
                <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: "var(--flow-text-muted)" }}>
                  Your connected wallet remains controlled by you — FlareHQ can&apos;t send from it automatically.
                  One-tap sending needs a FlareHQ wallet.
                </p>
              </div>
            )}

            {!result && (
              <div style={styles.form}>
                {view === "send" && (
                  <div style={styles.field}>
                    <label style={styles.label}>Who's this for?</label>
                    <input style={styles.input} value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder="Name or wallet address" />
                  </div>
                )}
                {view === "request" && (
                  <div style={styles.field}>
                    <label style={styles.label}>What's it for? (optional)</label>
                    <input style={styles.input} value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder="e.g. Rent, design work..." />
                  </div>
                )}
                <div style={styles.field}>
                  <label style={styles.label}>
                    Amount ({view === "send" ? sendCurrency : view === "request" ? requestCurrency : "USDC"})
                  </label>
                  <input style={styles.input} type="number" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
                </div>
                {(view === "send" || view === "request") && (
                  <div style={styles.field}>
                    <label style={styles.label}>Currency</label>
                    <select
                      value={view === "send" ? sendCurrency : requestCurrency}
                      onChange={(e) => {
                        const c = e.target.value as "USDC" | "EURC";
                        if (view === "send") {
                          setSendCurrency(c);
                          setSendBalance(null);
                        } else {
                          setRequestCurrency(c);
                        }
                      }}
                      aria-label="Select token currency"
                      style={styles.input as React.CSSProperties}
                    >
                      <option value="USDC">USDC — settles natively on Arc</option>
                      <option value="EURC">EURC — settles natively on Arc</option>
                    </select>
                    {view === "send" && (
                      <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--flow-text-faint)" }}>
                        Available:{" "}
                        <strong>
                          {sendBalanceLoading ? "…" : sendBalance !== null ? `${parseFloat(sendBalance).toFixed(2)} ${sendCurrency}` : "—"}
                        </strong>
                      </p>
                    )}
                    {view === "request" && (
                      <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--flow-text-faint)" }}>
                        They will pay you {amount || "…"} {requestCurrency} on {arcName}.
                      </p>
                    )}
                  </div>
                )}
                {view === "save" && (
                  <div style={styles.field}>
                    <label style={styles.label}>How often?</label>
                    <div style={styles.freqRow}>
                      {[{ label: "Daily", val: "1" }, { label: "Weekly", val: "7" }, { label: "Monthly", val: "30" }].map((f) => (
                        <button key={f.val} style={frequency === f.val ? styles.freqPillActive : styles.freqPill} onClick={() => setFrequency(f.val)}>
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <button
                  style={styles.submitButton}
                  disabled={loading || !amount || (view === "save" && (walletType ?? "").toUpperCase() === "EXTERNAL")}
                  onClick={submitHandlers[view]}
                >
                  {loading ? "Working on it..." : view === "send" ? "Send now" : view === "save" ? "Start saving" : "Create request"}
                </button>
                {view === "save" && (walletType ?? "").toUpperCase() === "EXTERNAL" && (
                  <p style={{ margin: "8px 0 0", fontSize: 12, color: "var(--flow-text-faint)", textAlign: "center" }}>
                    Automatic saving needs a FlareHQ wallet.
                  </p>
                )}
              </div>
            )}

            {result && (
              <div style={result.success ? styles.resultSuccess : styles.resultError}>
                <p style={styles.resultIcon}>{result.success ? "✓" : "!"}</p>
                <p style={styles.resultText}>{result.success ? result.message : result.error}</p>
                {result.explorerUrl && <a href={result.explorerUrl} target="_blank" rel="noopener noreferrer" style={styles.resultLink}>View transaction</a>}
                {result.reference && view === "request" && (
                  <div style={styles.linkRow}>
                    <div style={styles.linkBox}>{result.reference}</div>
                    <button
                      style={styles.copyLinkButton}
                      onClick={() => {
                        navigator.clipboard.writeText(result.reference!);
                        setLinkCopied(true);
                        setTimeout(() => setLinkCopied(false), 1500);
                      }}
                    >
                      {linkCopied ? "✓ Copied" : "📋 Copy link"}
                    </button>
                  </div>
                )}
                <button style={styles.doneButton} onClick={() => goTo("home")}>Done</button>
              </div>
            )}
          </section>
        )}

        {/* ── Cross‑chain view ── */}
        {view === "crosschain" && (
          <section style={styles.flowCard}>
            <h2 style={styles.flowTitle}>Bridge to Arc</h2>
            <p style={{ color: "var(--flow-text-faint)", fontSize: "clamp(13px, 1.2vw, 15px)", marginBottom: 20 }}>
              {walletType === "EXTERNAL"
                ? "Move USDC from another network into your FlareHQ wallet."
                : "Your FlareHQ wallet is on Arc."}
            </p>

            {/* Bridge posture: CIRCLE wallets are provisioned on Arc only
                (Arc funding UX below — no source-chain balances are
                pretended). EXTERNAL wallets bridge cross-chain through the
                browser-signed BridgeKit flow (source selector + real
                source-chain balances + server-resolved Arc destination). */}
            {walletType === "EXTERNAL" && !crossResult ? (
              <ExternalBridge
                sessionAddress={walletAddress}
                onBridgeCompleted={refreshActivity}
                onContinueWithEmail={startBridgeEmailOnboarding}
                destinationRefreshKey={bridgeDestinationRefreshKey}
              />
            ) : (
              <>
            {bridgeReconnectHint && !crossResult && (
              <div style={styles.flareWalletCard}>
                <p style={styles.flareWalletIcon}>✅</p>
                <p style={styles.flareWalletTitle}>Your FlareHQ wallet is ready</p>
                <p style={styles.flareWalletText}>
                  Bridged USDC will land in your FlareHQ wallet on Arc
                  {" "}{walletAddress.slice(0, 6)}…{walletAddress.slice(-4)}. Reconnect your own wallet to
                  continue the bridge from the source chain — reconnecting links
                  this FlareHQ wallet as the destination (server-verified).
                </p>
                <button
                  style={styles.submitButton}
                  onClick={() => {
                    // The EXISTING wallet switch flow (picker + signature
                    // challenge) — reconnecting the external wallet records
                    // the bridge-destination link server-side and returns to
                    // this Bridge view.
                    openWalletSwitch();
                  }}
                >
                  Reconnect your wallet
                </button>
                {bridgeEmailNote && (
                  <p style={{ margin: "8px 0 0", fontSize: 12, color: "#C0563A" }}>{bridgeEmailNote}</p>
                )}
              </div>
            )}
            {!crossResult && (
              <div style={styles.flareWalletCard}>
                <p style={styles.flareWalletIcon}>🌉</p>
                <p style={styles.flareWalletTitle}>Fund your wallet on Arc</p>
                <p style={styles.flareWalletText}>
                  Your FlareHQ wallet is on Arc. To get funds in, send USDC directly
                  to your FlareHQ wallet on Arc. Funds from another chain can be
                  bridged using an external wallet.
                </p>
                <div style={styles.linkRow}>
                  <div style={styles.linkBox}>{walletAddress}</div>
                  <button
                    style={styles.copyLinkButton}
                    onClick={() => {
                      navigator.clipboard.writeText(walletAddress);
                      setBridgeAddrCopied(true);
                      setTimeout(() => setBridgeAddrCopied(false), 1500);
                    }}
                  >
                    {bridgeAddrCopied ? "✓ Copied" : "📋 Copy"}
                  </button>
                </div>
                {/* Server-proved mainnet liveness only — never on testnet. */}
                {walletVerified && !isTestnet && (
                  <p style={{ margin: "6px 0 0", fontSize: 11, color: "#0D7C5F", fontWeight: 700 }}>
                    Arc Mainnet ✓ verified
                  </p>
                )}
                {isTestnet && (
                  <a
                    href="https://faucet.circle.com/"
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ ...styles.faucetCardLink, display: "inline-block", marginTop: 4 }}
                  >
                    Get free test USDC ↗
                  </a>
                )}
              </div>
            )}

            {crossResult && (
              <div style={crossResult.success ? styles.resultSuccess : styles.resultError}>
                <p style={styles.resultIcon}>{crossResult.success ? "✓" : "!"}</p>
                <p style={styles.resultText}>{crossResult.success ? crossResult.message : crossResult.error}</p>
                {crossResult.explorerUrl && (
                  <a href={crossResult.explorerUrl} target="_blank" rel="noopener noreferrer" style={styles.resultLink}>
                    View transaction
                  </a>
                )}
                <button style={styles.doneButton} onClick={() => goTo("home")}>Done</button>
              </div>
            )}
              </>
            )}
          </section>
        )}

        {/* ── Flow Swap view (USDC↔EURC↔cirBTC on Arc) ──
            CIRCLE = in-app server execution from the FlareHQ wallet;
            EXTERNAL = browser-wallet signing. PIN step-up rides on
            protectedFetch so an enrolled payment PIN is asked once. */}
        {view === "swap" && (
          <FlowSwapView
            walletAddress={walletAddress}
            walletType={walletType}
            circleWalletId={circleWalletId}
            onSwitchWallet={openWalletSwitch}
            onStayManaged={() => goTo("home")}
            onSwapVerified={refreshActivity}
            authedPost={(url, body) => protectedFetch(url, { method: "POST" }, body)}
          />
        )}

        {/* ── Discover view ── */}
        {/* Architectural note (no behavior change): Marketplace → Agents is
            the canonical discovery surface (same /api/agents/discover
            backend, richer inspect → trust → hire journey). This in-app
            Discover tab is kept as-is for the consumer persona — it calls
            the same backend, no second discovery system exists. */}
        {view === "discover" && (
          <section>
            <h2 style={styles.flowTitle}>Discover agents</h2>
            <p style={{ color: "var(--flow-text-faint)", fontSize: 13, margin: "0 0 14px", lineHeight: 1.5 }}>
              Browse available agents, inspect what they do and how they are rated, then hire in a few taps. Listings are live.
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 14 }}>
              <input
                style={styles.input}
                value={discoverSearch}
                onChange={(e) => setDiscoverSearch(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && fetchDiscovery()}
                placeholder="Search by name or description"
                aria-label="Search agents"
              />
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" as const }}>
                <input
                  style={{ ...styles.input, flex: "1 1 120px", minWidth: 120 }}
                  value={discoverSkill}
                  onChange={(e) => setDiscoverSkill(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && fetchDiscovery()}
                  placeholder="Skill / category (e.g. audit)"
                  aria-label="Filter by skill"
                />
                <input
                  style={{ ...styles.input, width: 110 }}
                  value={discoverMinTrust}
                  onChange={(e) => setDiscoverMinTrust(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && fetchDiscovery()}
                  placeholder="Min trust 0-100"
                  inputMode="numeric"
                  aria-label="Minimum trust"
                />
                <select
                  value={discoverSortBy}
                  onChange={(e) => setDiscoverSortBy(e.target.value)}
                  style={{ ...styles.input, width: 130, cursor: "pointer" } as any}
                  aria-label="Sort agents"
                >
                  <option value="trust">Trust ↓</option>
                  <option value="reputation">Reputation ↓</option>
                  <option value="createdAt">Newest</option>
                  <option value="price">Price</option>
                </select>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button style={styles.submitButton} onClick={fetchDiscovery} disabled={discoverLoading}>
                  {discoverLoading ? "Searching…" : "Search"}
                </button>
                <button
                  style={{ ...styles.secondaryButton, marginTop: 8, flex: 1 }}
                  onClick={() => { setDiscoverSearch(""); setDiscoverSkill(""); setDiscoverMinTrust(""); setDiscoverSortBy("trust"); setTimeout(fetchDiscovery, 0); }}
                >
                  Clear filters
                </button>
              </div>
            </div>

            {discoverError && (
              <div style={styles.resultError}>
                <p style={styles.resultText}>⚠️ {discoverError}</p>
                <button style={styles.doneButton} onClick={fetchDiscovery}>Retry</button>
              </div>
            )}

            {!discoverError && discoverLoading && (
              <p style={{ color: "var(--flow-text-faint)", fontSize: 13 }}>Loading agents…</p>
            )}

            {!discoverError && !discoverLoading && discoverAgents.length === 0 && (
              <div style={{ background: "var(--flow-surface-2)", borderRadius: 12, padding: "20px 16px", textAlign: "center" as const }}>
                <p style={{ margin: "0 0 6px", fontWeight: 700, fontSize: 14 }}>No agents found</p>
                <p style={{ margin: 0, fontSize: 12, color: "var(--flow-text-faint)" }}>
                  Try a broader search or lower the trust filter. Discovery is live — only agents that are ready to take jobs appear here.
                </p>
              </div>
            )}

            {!discoverError && !discoverLoading && discoverAgents.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {discoverAgents.map((a) => {
                  // Isolate malformed — never crash whole list
                  try {
                    const svc = serviceabilityLabel(a.status);
                    const trustText = formatTrust(a.trust);
                    const priceText = formatPricing(a.pricing);
                    const ids = getIdentifierLabels(a);
                    const action = getAppropriateAction(a, !!walletAddress);
                    const skills: any[] = Array.isArray(a.skills) ? a.skills.slice(0, 4) : [];
                    return (
                      <div key={String(a.id)} style={{ background: "var(--flow-surface)", border: "1px solid var(--flow-border)", borderRadius: 14, padding: "14px 16px", display: "flex", flexDirection: "column" as const, gap: 8 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <p style={{ margin: 0, fontWeight: 700, fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" as const }}>{a.name || `Agent ${a.id}`}</p>
                            {a.description ? <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--flow-text-muted)", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" as any, overflow: "hidden" }}>{String(a.description).slice(0, 160)}</p> : <p style={{ margin: "4px 0 0", fontSize: 11, color: "var(--flow-text-faint)", fontStyle: "italic" as const }}>No description listed</p>}
                          </div>
                          <span style={{ fontSize: 10, fontWeight: 700, padding: "3px 8px", borderRadius: 8, whiteSpace: "nowrap" as const, background: svc.tone === "ok" ? "rgba(63,122,87,0.12)" : svc.tone === "warn" ? "rgba(200,150,60,0.14)" : "rgba(0,0,0,0.06)", color: svc.tone === "ok" ? "#3F7A57" : svc.tone === "warn" ? "#8a6d2b" : "var(--flow-text-faint)" }}>{svc.label}</span>
                        </div>
                        {skills.length > 0 && (
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" as const }}>
                            {skills.map((s: any, i: number) => (
                              <span key={i} style={{ fontSize: 10, background: "var(--flow-surface-2)", border: "1px solid var(--flow-border)", borderRadius: 20, padding: "2px 8px", color: "var(--flow-text-muted)" }}>
                                {typeof s === "string" ? s : s?.name || String(s).slice(0, 20)}
                              </span>
                            ))}
                          </div>
                        )}
                        <div style={{ fontSize: 11, color: "var(--flow-text-faint)", display: "flex", flexDirection: "column" as const, gap: 2 }}>
                          {trustText ? <span style={{ fontWeight: 600, color: "var(--flow-text-muted)" }}>{trustText}{a.trust?.methodologyVersion ? ` · ${a.trust.methodologyVersion}` : ""}</span> : <span>Trust data unavailable</span>}
                          {priceText ? <span>Pricing: {priceText} · {a.pricing?.currency || "USDC"}</span> : <span style={{ fontStyle: "italic" as const }}>Pricing not listed</span>}
                          <span>Registry ID: {ids.registryId ?? "—"} · ERC-8004 Token: {ids.tokenId ?? "—"} · SCA: {formatScaShort(ids.scaAddress)}</span>
                          {a.trackRecord && <span>{a.trackRecord.completedJobs} completed · {a.trackRecord.validatedJobs} validated{a.trackRecord.validationPassRate !== null && a.trackRecord.validationPassRate !== undefined ? ` · ${Math.round(a.trackRecord.validationPassRate * 100)}% pass` : ""}</span>}
                        </div>
                        <div style={{ display: "flex", gap: 8 }}>
                          <button style={{ ...styles.submitButton, marginTop: 0, flex: 1, padding: "10px 0" } as any} onClick={() => openAgentDetail(a)}>Inspect</button>
                          <span title={action.hint} style={{ flex: 1, display: "flex" as const }}>
                            <button
                              style={{ flex: 1, padding: "10px 0", borderRadius: 12, border: "1px solid var(--flow-border)", background: action.disabled ? "var(--flow-surface-2)" : "var(--flow-surface)", color: action.disabled ? "var(--flow-text-faint)" : "var(--flow-text)", fontWeight: 600, cursor: action.disabled ? "not-allowed" : "pointer", fontSize: 12 }}
                              disabled={action.disabled}
                              onClick={() => openAgentDetail(a)}
                            >
                              {action.label}
                            </button>
                          </span>
                        </div>
                      </div>
                    );
                  } catch {
                    return null;
                  }
                })}
                {discoverHasMore && <p style={{ fontSize: 11, color: "var(--flow-text-faint)", textAlign: "center" as const }}>More agents available — refine filters to narrow results (limit 20).</p>}
              </div>
            )}
          </section>
        )}

        {/* ── Agent detail modal (inspect → trust/capability/economics → hire) ── */}
        {selectedAgent && (
          <div
            style={{ position: "fixed" as const, inset: 0, background: "rgba(0,0,0,0.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}
            onClick={() => { setSelectedAgent(null); setCardData(null); setCardError(null); setHireResult(null); }}
          >
            <div
              style={{ background: "var(--flow-surface)", border: "1px solid var(--flow-border)", borderRadius: 16, width: "100%", maxWidth: 520, maxHeight: "85vh", display: "flex", flexDirection: "column" as const, boxShadow: "0 12px 40px rgba(0,0,0,0.25)" }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 16px", borderBottom: "1px solid var(--flow-border)", flexShrink: 0 }}>
                <h3 style={{ margin: 0, fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" as const }}>{cardData?.name || selectedAgent?.name || `Agent ${selectedAgent?.id}`}</h3>
                <button aria-label="Close agent detail" onClick={() => { setSelectedAgent(null); setCardData(null); setCardError(null); setHireResult(null); }} style={{ background: "transparent", border: "1px solid var(--flow-border)", borderRadius: 8, width: 28, height: 28, cursor: "pointer", color: "var(--flow-text-muted)" }}>✕</button>
              </div>
              <div style={{ padding: 16, overflowY: "auto" as const, display: "flex", flexDirection: "column" as const, gap: 12, fontSize: 12 }}>
                {cardLoading && <p style={{ color: "var(--flow-text-faint)" }}>Loading card…</p>}
                {cardError && (
                  <div style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.2)", borderRadius: 10, padding: 12, color: "#C0563A" }}>
                    Card unavailable: {cardError}
                  </div>
                )}
                {!cardLoading && !cardError && cardData && (() => {
                  const d: any = cardData;
                  const svc = serviceabilityLabel(d.status ?? selectedAgent?.status);
                  const ids = getIdentifierLabels({ ...d, ...d.identity, id: selectedAgent?.id, tokenId: d.identity?.tokenId ?? d.tokenId ?? d.agentId });
                  const trust = d.trust ?? selectedAgent?.trust ?? null;
                  const tr = d.trackRecord ?? null;
                  const rep = d.reputationSummary ?? null;
                  const pricingText = formatPricing(d.pricing) ?? formatPricing(selectedAgent?.pricing);
                  const action = getAppropriateAction({ status: d.status ?? selectedAgent?.status }, !!walletAddress);
                  return (
                    <>
                      {d.description && <p style={{ margin: 0, color: "var(--flow-text-muted)", lineHeight: 1.5 }}>{String(d.description).slice(0, 400)}</p>}
                      {!d.description && <p style={{ margin: 0, color: "var(--flow-text-faint)", fontStyle: "italic" as const }}>No description provided by this agent.</p>}
                      {Array.isArray(d.capabilities) && d.capabilities.length > 0 && (
                        <div>
                          <p style={{ margin: "0 0 6px", fontWeight: 700, fontSize: 11, color: "var(--flow-text-muted)", textTransform: "uppercase" as const, letterSpacing: 0.5 }}>What this agent does</p>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" as const }}>
                            {d.capabilities.slice(0, 8).map((c: any, i: number) => (
                              <span key={i} style={{ fontSize: 11, background: "var(--flow-surface-2)", border: "1px solid var(--flow-border)", borderRadius: 20, padding: "3px 10px" }}>{typeof c === "string" ? c : c?.name || JSON.stringify(c).slice(0, 30)}</span>
                            ))}
                          </div>
                        </div>
                      )}
                      {(!d.capabilities || d.capabilities.length === 0) && Array.isArray(d.skills) && d.skills.length > 0 && (
                        <div>
                          <p style={{ margin: "0 0 6px", fontWeight: 700, fontSize: 11, color: "var(--flow-text-muted)", textTransform: "uppercase" as const, letterSpacing: 0.5 }}>Capabilities</p>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" as const }}>
                            {d.skills.slice(0, 8).map((s: any, i: number) => (
                              <span key={i} style={{ fontSize: 11, background: "var(--flow-surface-2)", border: "1px solid var(--flow-border)", borderRadius: 20, padding: "3px 10px" }}>{typeof s === "string" ? s : s?.name || JSON.stringify(s).slice(0, 30)}</span>
                            ))}
                          </div>
                        </div>
                      )}
                      <div style={{ background: svc.tone === "ok" ? "rgba(63,122,87,0.08)" : "rgba(200,150,60,0.08)", border: `1px solid ${svc.tone === "ok" ? "rgba(63,122,87,0.2)" : "rgba(200,150,60,0.2)"}`, borderRadius: 10, padding: 10, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase" as const, letterSpacing: 0.5, color: svc.tone === "ok" ? "#3F7A57" : "#8a6d2b" }}>Serviceability</span>
                        <span style={{ fontWeight: 700, fontSize: 12, color: svc.tone === "ok" ? "#3F7A57" : "#8a6d2b" }}>{svc.label}</span>
                      </div>
                      {trust && typeof trust.score === "number" ? (
                        <div style={{ background: "var(--flow-surface-2)", borderRadius: 10, padding: 10 }}>
                          <p style={{ margin: "0 0 4px", fontWeight: 700, fontSize: 12 }}>Trust {trust.score}/100 <span style={{ fontWeight: 400, color: "var(--flow-text-faint)", fontSize: 11 }}>(confidence {trust.confidence ?? "—"}{trust.methodologyVersion ? ` · ${trust.methodologyVersion}` : ""})</span></p>
                          {trust.breakdown && typeof trust.breakdown === "object" && Object.keys(trust.breakdown).length > 0 && (
                            <div style={{ fontSize: 11, color: "var(--flow-text-faint)", display: "flex", flexDirection: "column" as const, gap: 2 }}>
                              {Object.entries(trust.breakdown).map(([k, v]) => (
                                <span key={k} style={{ display: "flex", justifyContent: "space-between" }}><span>{k.replace(/([A-Z])/g, " $1").replace(/^./, (c: string) => c.toUpperCase())}</span><span>{String(v)}</span></span>
                              ))}
                            </div>
                          )}
                          {tr && <p style={{ margin: "6px 0 0", fontSize: 11, color: "var(--flow-text-faint)" }}>{tr.completedJobs ?? 0} completed · {tr.validatedJobs ?? 0} validated{tr.validationPassRate !== null && tr.validationPassRate !== undefined ? ` · ${Math.round(tr.validationPassRate * 100)}% pass` : ""} · {tr.validatedVolumeUSDC ?? "0.00"} USDC volume</p>}
                        </div>
                      ) : (
                        <p style={{ margin: 0, fontSize: 11, color: "var(--flow-text-faint)", fontStyle: "italic" as const }}>No trust score yet for this agent.</p>
                      )}
                      {rep || tr ? (
                        <div style={{ fontSize: 11, color: "var(--flow-text-muted)" }}>
                          {rep?.onChain && <p style={{ margin: "0 0 4px" }}>On-chain reputation: {rep.onChain.reputationScore ?? "—"} {rep.onChain.readOk === false ? "(unavailable right now)" : ""}</p>}
                          {tr && <p style={{ margin: 0 }}>Track record: {tr.totalJobs ?? tr.completedJobs ?? 0} total · {tr.failedJobs ?? 0} failed · {tr.uniqueValidators ?? 0} unique validators</p>}
                          {!rep && !tr && <p style={{ margin: 0, color: "var(--flow-text-faint)", fontStyle: "italic" as const }}>Reputation data unavailable</p>}
                        </div>
                      ) : (
                        <p style={{ margin: 0, fontSize: 11, color: "var(--flow-text-faint)", fontStyle: "italic" as const }}>Reputation/validation state unavailable</p>
                      )}
                      <div style={{ background: "var(--flow-surface-2)", borderRadius: 10, padding: 10 }}>
                        <p style={{ margin: "0 0 6px", fontWeight: 700, fontSize: 11, textTransform: "uppercase" as const, letterSpacing: 0.5, color: "var(--flow-text-muted)" }}>Economics</p>
                        {pricingText ? <p style={{ margin: "0 0 4px" }}>Pricing: <strong>{pricingText}</strong> {d.pricing?.currency || d.currency || "USDC"}</p> : <p style={{ margin: "0 0 4px", fontStyle: "italic" as const, color: "var(--flow-text-faint)" }}>Pricing not listed</p>}
                        {d.supportedChains && <p style={{ margin: "0 0 4px", fontSize: 11, color: "var(--flow-text-faint)" }}>Chains: {Array.isArray(d.supportedChains) ? d.supportedChains.join(", ") : String(d.supportedChains)}</p>}
                        {d.supportedTokens && <p style={{ margin: 0, fontSize: 11, color: "var(--flow-text-faint)" }}>Tokens: {Array.isArray(d.supportedTokens) ? d.supportedTokens.join(", ") : String(d.supportedTokens)}</p>}
                      </div>
                      <div style={{ background: "var(--flow-surface-2)", borderRadius: 10, padding: 10 }}>
                        <p style={{ margin: "0 0 6px", fontWeight: 700, fontSize: 11, textTransform: "uppercase" as const, letterSpacing: 0.5, color: "var(--flow-text-muted)" }}>Identity</p>
                        <p style={{ margin: "0 0 4px", fontFamily: "monospace", fontSize: 11, wordBreak: "break-all" as const }}><span style={{ fontFamily: "Inter, sans-serif", color: "var(--flow-text-faint)" }}>Registry ID:</span> {ids.registryId ?? "—"}</p>
                        <p style={{ margin: "0 0 4px", fontFamily: "monospace", fontSize: 11, wordBreak: "break-all" as const }}><span style={{ fontFamily: "Inter, sans-serif", color: "var(--flow-text-faint)" }}>ERC-8004 Token ID:</span> {ids.tokenId ?? "—"}</p>
                        <p style={{ margin: 0, fontFamily: "monospace", fontSize: 11, wordBreak: "break-all" as const }}><span style={{ fontFamily: "Inter, sans-serif", color: "var(--flow-text-faint)" }}>SCA:</span> {ids.scaAddress ?? "—"}</p>
                      </div>
                      <div style={{ borderTop: "1px solid var(--flow-border)", paddingTop: 12, display: "flex", flexDirection: "column" as const, gap: 8 }}>
                        <p style={{ margin: 0, fontWeight: 700, fontSize: 11, textTransform: "uppercase" as const, letterSpacing: 0.5, color: "var(--flow-text-muted)" }}>Start interaction</p>
                        {!walletAddress && <p style={{ margin: 0, fontSize: 11, color: "#C0563A" }}>Connect a wallet to hire — browsing is public, hiring needs a wallet you control.</p>}
                        {walletAddress && !consumerWalletId && <p style={{ margin: 0, fontSize: 11, color: "#8a6d2b" }}>Hiring needs a FlareHQ wallet. You connected your own wallet — create a FlareHQ wallet to hire.</p>}
                        <div style={{ display: "flex", flexDirection: "column" as const, gap: 8 }}>
                          <div style={{ display: "flex", flexDirection: "column" as const, gap: 4 }}>
                            <label style={{ fontSize: 11, fontWeight: 600, color: "var(--flow-text-muted)" }}>Budget (USDC)</label>
                            <input style={{ ...styles.input, padding: "8px 12px" }} value={hireBudget} onChange={(e) => setHireBudget(e.target.value)} placeholder="5" inputMode="decimal" />
                          </div>
                          <div style={{ display: "flex", flexDirection: "column" as const, gap: 4 }}>
                            <label style={{ fontSize: 11, fontWeight: 600, color: "var(--flow-text-muted)" }}>Description</label>
                            <input style={{ ...styles.input, padding: "8px 12px" }} value={hireDescription} onChange={(e) => setHireDescription(e.target.value)} placeholder="What should the agent do?" />
                          </div>
                        </div>
                        <button
                          style={{ padding: "12px 0", borderRadius: 12, border: "none", background: action.disabled || !consumerWalletId ? "#8a7560" : "#1C1B19", color: "#FBF8F3", fontWeight: 700, cursor: action.disabled || !consumerWalletId || hireBusy ? "not-allowed" : "pointer", opacity: hireBusy ? 0.6 : 1 }}
                          disabled={action.disabled || !consumerWalletId || hireBusy || !hireBudget}
                          onClick={handleHire}
                          title={action.hint}
                        >
                          {action.disabled ? action.label : hireBusy ? "Hiring…" : `Hire ${d.name || selectedAgent?.name || "agent"}`}
                        </button>
                        {action.disabled && <p style={{ margin: 0, fontSize: 11, color: "var(--flow-text-faint)" }}>{action.hint} No payment was attempted.</p>}
                        {hireResult && (
                          <div style={hireResult.success ? { background: "rgba(63,122,87,0.08)", border: "1px solid rgba(63,122,87,0.2)", borderRadius: 10, padding: 10, color: "#3F7A57" } : { background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.2)", borderRadius: 10, padding: 10, color: "#C0563A" }}>
                            <p style={{ margin: 0, fontSize: 12 }}>{hireResult.success ? `✅ ${hireResult.message}` : `❌ ${hireResult.error}`}</p>
                            {hireResult.explorerUrl && <a href={hireResult.explorerUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: 11, color: "#E8714A" }}>View transaction</a>}
                          </div>
                        )}
                        <p style={{ margin: 0, fontSize: 10, color: "var(--flow-text-faint)" }}>You only confirm the budget and description here — FlareHQ handles the payment details.</p>
                      </div>
                    </>
                  );
                })()}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ── Wallet switch modal (Part 1): pick → connect → sign → replace.
          The current session stays active until the new wallet authenticates.
          Cancelling or failing never signs out and never leaves this screen. */}
      {switchOpen && (
        <div
          style={{ position: "fixed" as const, inset: 0, background: "rgba(0,0,0,0.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}
          onClick={() => { if (!switchBusy) { setSwitchOpen(false); setSwitchError(null); } }}
        >
          <div
            style={{ background: "var(--flow-surface)", border: "1px solid var(--flow-border)", borderRadius: 16, width: "100%", maxWidth: 440, maxHeight: "85vh", display: "flex", flexDirection: "column" as const, boxShadow: "0 12px 40px rgba(0,0,0,0.25)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 16px", borderBottom: "1px solid var(--flow-border)", flexShrink: 0 }}>
              <h3 style={{ margin: 0, fontSize: 14 }}>Connect another wallet</h3>
              <button aria-label="Close wallet switch" onClick={() => { if (!switchBusy) { setSwitchOpen(false); setSwitchError(null); } }} style={{ background: "transparent", border: "1px solid var(--flow-border)", borderRadius: 8, width: 28, height: 28, cursor: "pointer", color: "var(--flow-text-muted)" }}>✕</button>
            </div>
            <div style={{ padding: 16, overflowY: "auto" as const, display: "flex", flexDirection: "column" as const, gap: 8, fontSize: 13 }}>
              <p style={{ margin: "0 0 4px", color: "var(--flow-text-muted)", lineHeight: 1.5 }}>
                Your current wallet stays signed in until the new wallet is verified.
                You will be asked to sign a message to prove you control it.
              </p>
              {isConnected && connectedAddress && connectedAddress.toLowerCase() !== walletAddress.trim().toLowerCase() && (
                <button
                  style={{ ...styles.secondaryButton, marginTop: 0 } as React.CSSProperties}
                  disabled={switchBusy}
                  onClick={() => void completeWalletSwitch(connectedAddress)}
                >
                  {switchBusy ? "Verifying…" : `Continue with ${connectedAddress.slice(0, 6)}…${connectedAddress.slice(-4)}`}
                </button>
              )}
              {(() => {
                const pickers = dedupedConnectors;
                if (pickers.length === 0) {
                  return (
                    <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
                      No wallet connector found.{" "}
                      <a href="https://ethereum.org/en/wallets/" target="_blank" rel="noopener noreferrer" style={{ color: "#E8714A", fontWeight: 600 }}>
                        Get a wallet ↗
                      </a>
                    </p>
                  );
                }
                return pickers.map((c) => (
                  <button
                    key={c.uid}
                    disabled={switchBusy || isConnecting}
                    onClick={() => void switchViaConnector(c.uid)}
                    style={{
                      display: "flex", alignItems: "center", gap: 10, width: "100%",
                      padding: "11px 14px", borderRadius: 10,
                      border: "1px solid var(--flow-border)", background: "transparent",
                      color: "var(--flow-text)", fontSize: 14, fontWeight: 600,
                      cursor: switchBusy || isConnecting ? "not-allowed" : "pointer",
                      boxSizing: "border-box",
                    }}
                  >
                    <ConnectorLogo c={c} />
                    {switchBusy || isConnecting ? "Connecting…" : friendlyConnectorLabel(c)}
                    <span style={{ marginLeft: "auto", fontSize: 12, color: "var(--flow-text-faint)" }}>→</span>
                  </button>
                ));
              })()}
              {switchError && <p style={{ margin: "4px 0 0", fontSize: 12, color: "#C0563A" }}>{switchError}</p>}
              <button
                onClick={() => { if (!switchBusy) { setSwitchOpen(false); setSwitchError(null); } }}
                style={{ background: "none", border: "none", color: "var(--flow-text-faint)", fontSize: 12, cursor: "pointer", padding: 0, marginTop: 4 }}
              >
                Cancel — keep my current wallet
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Bridge → email onboarding overlay ──
          INVARIANT: this is the ONLY wallet-creation entry from the Bridge
          screen. It renders the SAME email-OTP form (emailAuthFormCard) used
          on the onboarding screen — no second onboarding panel, no direct
          wallet-creation call. The CIRCLE wallet is created/retrieved only
          after OTP verification by /api/consumer/email-auth, and on success
          the user returns to the Bridge view with the external wallet
          re-verified (signature challenge) and the destination link recorded
          server-side. */}
      {bridgeEmailOpen && (
        <div
          style={{ position: "fixed" as const, inset: 0, background: "rgba(0,0,0,0.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}
          onClick={cancelBridgeEmailOnboarding}
        >
          <div
            style={{ background: "var(--flow-surface)", border: "1px solid var(--flow-border)", borderRadius: 16, width: "100%", maxWidth: 480, boxShadow: "0 12px 40px rgba(0,0,0,0.25)", padding: 20, maxHeight: "90vh", overflowY: "auto" }}
            onClick={(e) => e.stopPropagation()}
          >
            {emailAuthFormCard}
          </div>
        </div>
      )}

      {/* ── Bottom Nav ── */}
      <nav style={styles.bottomNav} className="flow-bottom-nav" aria-label="Flow wallet navigation">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            style={view === item.id ? styles.navItemActive : styles.navItem}
            onClick={() => goTo(item.id)}
          >
            <span style={view === item.id ? styles.navItemActiveIcon : styles.navIcon}>{item.icon}</span>
            <span style={styles.navLabel}>{item.label}</span>
          </button>
        ))}
      </nav>

      {pinDialog}
    </main>
  );
}

// ── Styles (fully responsive) ──
const FONT_IMPORT = `
  @import url('https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600&family=Inter:wght@400;500;600;700&display=swap');

  /* Light is the default/current Flow look. Dark matches the rest of the
     site's theme (same tones as merchant pages: near-black bg, warm dark
     card surfaces, cream text). Toggled via data-theme on the .flow-app
     root — nothing else in the component needs to re-render. */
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

  /* Desktop/tablet: the mobile-first single-column layout below still
     applies by default (nothing changes on small screens) — these rules
     only kick in once there's real horizontal space to use. */
  @media (min-width: 720px) {    .flow-app {
      max-width: 720px !important;
      padding: 0 24px !important;
    }
  }
  @media (min-width: 1080px) {
    .flow-app {
      max-width: 1040px !important;
      padding: 0 40px !important;
    }
    .flow-actions-grid {
      grid-template-columns: repeat(2, 1fr) !important;
      gap: 16px !important;
    }
  }

  /* Narrow viewports / large zoom: space-around combined with horizontal
     overflow clips edge items (the old "Payrc"/"C" fragments), so the bottom
     nav aligns from the start and scrolls instead — every item stays
     reachable, none is hidden or clipped. */
  @media (max-width: 560px) {
    .flow-bottom-nav {
      justify-content: flex-start !important;
    }
    .flow-bottom-nav button {
      flex: 1 0 auto !important;
      min-width: 54px !important;
    }
  }
`;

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
  headerLeft: {
    display: "flex",
    alignItems: "center",
    gap: 12,
  },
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
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  contentArea: { flex: 1, padding: "0 0 80px", overflowY: "auto" },
  hero: { padding: "20px 0 16px" },
  faucetBanner: {
    display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
    background: "#FCEFE2", border: "1px solid #F0D9BC", borderRadius: 14,
    padding: "14px 16px", margin: "0 0 16px",
  },
  faucetButton: {
    display: "inline-block", background: "#1C1B19", color: "#FBF8F3", fontSize: 13, fontWeight: 700,
    padding: "8px 14px", borderRadius: 10, textDecoration: "none", whiteSpace: "nowrap",
  },
  faucetDismiss: {
    background: "none", border: "none", color: "var(--flow-text-faint)", fontSize: 14, cursor: "pointer", padding: 4,
  },
  balanceCard: {
    background: "#1C1B19", color: "#FBF8F3", borderRadius: 18, padding: "20px 22px",
    margin: "0 0 16px",
  },
  faucetCard: {
    display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
    background: "var(--flow-surface-2)", borderRadius: 14, padding: "14px 16px", margin: "0 0 20px",
  },
  // ── Wallet security panel (Stage 2 / B4) ──
  securityCard: {
    background: "var(--flow-surface-2)", border: "1px solid var(--flow-border)",
    borderRadius: 14, padding: "14px 16px", margin: "0 0 20px",
  },
  securityRow: { display: "flex", alignItems: "center", gap: 10 },
  securityOk: { color: "#3F7A57", fontWeight: 800, fontSize: 14 },
  securityWarn: { color: "#B07A2A", fontWeight: 800, fontSize: 14 },
  securityLabel: { fontSize: 13, fontWeight: 600, flex: 1 },
  securityAddr: { fontSize: 11, color: "var(--flow-text-faint)" },
  securityButton: {
    fontSize: 12, fontWeight: 700, cursor: "pointer", borderRadius: 10,
    padding: "6px 12px", border: "1px solid var(--flow-border)",
    background: "transparent", color: "var(--flow-text)",
  },
  securityForm: { display: "flex", flexDirection: "column", gap: 8, paddingLeft: 24 },
  securityMsg: { margin: 0, fontSize: 12, color: "var(--flow-text-muted)" },
  faucetCardLink: {
    fontSize: 13, fontWeight: 700, color: "var(--flow-text)", textDecoration: "none", whiteSpace: "nowrap",
  },
  activityRow: {
    display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
    background: "var(--flow-surface-2)", borderRadius: 12, padding: "10px 14px",
  },
  eyebrow: { fontSize: "clamp(10px, 1vw, 12px)", color: "#5C7A5C", fontWeight: 600, letterSpacing: 1.5, textTransform: "uppercase", margin: "0 0 14px" },
  heroTitle: {
    fontFamily: "'Fraunces', serif",
    fontSize: "clamp(28px, 5vw, 34px)",
    lineHeight: 1.12,
    fontWeight: 500,
    margin: "0 0 16px",
    letterSpacing: -0.5,
  },
  heroSub: { fontSize: "clamp(14px, 1.5vw, 16px)", lineHeight: 1.55, color: "var(--flow-text-muted)", margin: 0, maxWidth: 440 },
  actionsGrid: { display: "grid", gridTemplateColumns: "1fr", gap: 12, margin: "20px 0 24px" },
  actionCard: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 4,
    background: "var(--flow-surface)",
    border: "1px solid var(--flow-border)",
    borderRadius: 18,
    padding: "16px 18px",
    cursor: "pointer",
    textAlign: "left",
    width: "100%",
    transition: "all 0.15s",
  },
  actionIconBadge: {
    width: 44,
    height: 44,
    borderRadius: 14,
    background: "rgba(232, 113, 74, 0.14)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 8,
    flexShrink: 0,
  },
  actionIcon: { fontSize: "clamp(20px, 2.2vw, 24px)", lineHeight: 1 },
  actionLabel: { fontSize: "clamp(16px, 1.8vw, 18px)", fontWeight: 600 },
  actionSub: { fontSize: "clamp(12px, 1.2vw, 14px)", color: "var(--flow-text-faint)" },
  footnote: { textAlign: "center", fontSize: "clamp(10px, 1vw, 12px)", color: "var(--flow-text-faint)", margin: "8px 0" },
  flowCard: { paddingTop: 16 },
  flowTitle: { fontFamily: "'Fraunces', serif", fontSize: "clamp(22px, 4vw, 26px)", fontWeight: 500, margin: "0 0 20px" },
  flowLine: { display: "flex", alignItems: "center", gap: 0, marginBottom: 24 },
  flowDot: { width: 8, height: 8, borderRadius: "50%", background: "#5C7A5C", flexShrink: 0 },
  flowStroke: { flex: 1, height: 2, background: "linear-gradient(90deg, #5C7A5C, #E8714A)", margin: "0 6px" },
  form: { display: "flex", flexDirection: "column", gap: 16 },
  field: { display: "flex", flexDirection: "column", gap: 6 },
  label: { fontSize: "clamp(12px, 1.2vw, 14px)", fontWeight: 600, color: "var(--flow-text-muted)" },
  input: {
    padding: "12px 14px",
    borderRadius: 12,
    border: "1px solid var(--flow-border)",
    background: "var(--flow-surface)",
    fontSize: "clamp(14px, 1.5vw, 16px)",
    color: "var(--flow-text)",
    outline: "none",
    fontFamily: "inherit",
    boxSizing: "border-box",
    width: "100%",
  },
  freqRow: { display: "flex", gap: 8 },
  freqPill: {
    flex: 1,
    padding: "8px 0",
    borderRadius: 10,
    border: "1px solid var(--flow-border)",
    background: "var(--flow-surface)",
    color: "var(--flow-text-muted)",
    fontSize: "clamp(12px, 1.2vw, 14px)",
    fontWeight: 500,
    cursor: "pointer",
  },
  freqPillActive: {
    flex: 1,
    padding: "8px 0",
    borderRadius: 10,
    border: "1px solid #5C7A5C",
    background: "#5C7A5C",
    color: "#FFFFFF",
    fontSize: "clamp(12px, 1.2vw, 14px)",
    fontWeight: 600,
    cursor: "pointer",
  },
  flareWalletCard: {
    textAlign: "center" as const,
    background: "var(--flow-surface)",
    border: "1px solid var(--flow-border)",
    borderRadius: 18,
    padding: "28px 22px",
  },
  flareWalletIcon: { fontSize: 40, margin: "0 0 10px", lineHeight: 1 },
  flareWalletTitle: {
    fontFamily: "'Fraunces', serif",
    fontSize: "clamp(18px, 2vw, 21px)",
    fontWeight: 600,
    margin: "0 0 10px",
  },
  flareWalletText: {
    fontSize: "clamp(13px, 1.2vw, 15px)",
    lineHeight: 1.55,
    color: "var(--flow-text-muted)",
    margin: "0 0 18px",
  },
  submitButton: {
    marginTop: 8,
    padding: "14px 0",
    borderRadius: 14,
    border: "none",
    background: "#1C1B19",
    color: "#FBF8F3",
    fontSize: "clamp(14px, 1.5vw, 16px)",
    fontWeight: 600,
    cursor: "pointer",
    fontFamily: "inherit",
  },
  resultSuccess: {
    textAlign: "center",
    padding: "24px 16px",
    background: "var(--flow-surface)",
    border: "1px solid #D6E2D6",
    borderRadius: 18,
  },
  resultError: {
    textAlign: "center",
    padding: "24px 16px",
    background: "var(--flow-surface)",
    border: "1px solid #F0D5C9",
    borderRadius: 18,
  },
  resultIcon: { fontSize: "clamp(24px, 3vw, 28px)", margin: "0 0 10px", color: "#5C7A5C" },
  resultText: { fontSize: "clamp(13px, 1.2vw, 15px)", margin: "0 0 14px", lineHeight: 1.5 },
  resultLink: { fontSize: "clamp(12px, 1vw, 13px)", color: "#E8714A", fontWeight: 600 },
  linkRow: {
    display: "flex",
    alignItems: "stretch",
    gap: 8,
    margin: "0 0 14px",
  },
  linkBox: {
    fontSize: "clamp(10px, 1vw, 12px)",
    fontFamily: "monospace",
    background: "var(--flow-surface-2)",
    padding: "8px 12px",
    borderRadius: 10,
    wordBreak: "break-all",
    flex: 1,
    minWidth: 0,
  },
  copyLinkButton: {
    flexShrink: 0,
    fontSize: "clamp(11px, 1vw, 13px)",
    fontWeight: 600,
    background: "#1C1B19",
    color: "#FBF8F3",
    border: "none",
    borderRadius: 10,
    padding: "8px 14px",
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  doneButton: {
    marginTop: 12,
    padding: "10px 24px",
    borderRadius: 12,
    border: "1px solid var(--flow-text)",
    background: "transparent",
    color: "var(--flow-text)",
    fontSize: "clamp(12px, 1.2vw, 14px)",
    fontWeight: 600,
    cursor: "pointer",
  },
  onboardingWrap: {
    padding: "40px 16px",
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    flex: 1,
  },
  onboardingTitle: {
    fontFamily: "'Fraunces', serif",
    fontSize: "clamp(26px, 5vw, 30px)",
    fontWeight: 500,
    margin: "24px 0 10px",
  },
  onboardingSub: {
    fontSize: "clamp(14px, 1.5vw, 16px)",
    color: "var(--flow-text-muted)",
    lineHeight: 1.5,
    margin: "0 0 24px",
  },
  primaryButton: {
    padding: "14px 0",
    borderRadius: 14,
    border: "none",
    background: "#1C1B19",
    color: "#FBF8F3",
    fontSize: "clamp(14px, 1.5vw, 16px)",
    fontWeight: 600,
    cursor: "pointer",
    fontFamily: "inherit",
  },
  secondaryButton: {
    padding: "14px 0",
    borderRadius: 14,
    border: "1px solid var(--flow-text)",
    background: "transparent",
    color: "var(--flow-text)",
    fontSize: "clamp(14px, 1.5vw, 16px)",
    fontWeight: 600,
    cursor: "pointer",
    fontFamily: "inherit",
    marginTop: 12,
  },
  orDivider: { textAlign: "center", color: "var(--flow-text-faint)", fontSize: "clamp(12px, 1vw, 13px)", margin: "20px 0", position: "relative" },
  onboardingError: { color: "#C0563A", fontSize: "clamp(12px, 1vw, 13px)", marginTop: 8 },
  bottomNav: {
    position: "sticky",
    bottom: 0,
    display: "flex",
    justifyContent: "space-around",
    gap: 2,
    background: "var(--flow-surface)",
    borderTop: "1px solid var(--flow-border)",
    padding: "8px 4px 12px",
    marginTop: "auto",
    // Seven core items fit phone widths side by side; on very narrow
    // viewports or large zoom the row scrolls instead of clipping labels
    // (space-around + overflow can clip flex items, so narrow screens switch
    // to flex-start via .flow-bottom-nav below). No item is ever hidden.
    overflowX: "auto",
    flexWrap: "nowrap",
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
    flex: "1 0 auto",
    minWidth: 52,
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
    flex: "1 0 auto",
    minWidth: 52,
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
  navLabel: { fontSize: "clamp(9px, 0.8vw, 11px)", fontWeight: 600, whiteSpace: "nowrap" as const },
};

// Consumer auth is the backend consumer_token session — view navigation
// between Home / Send / Save / Bridge / Swap / Payroll never restarts it.
export default function ConsumerApp() {
  return <ConsumerAppInner />;
}

