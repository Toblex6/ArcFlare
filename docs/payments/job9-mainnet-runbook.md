# Job 9 — Arc mainnet feature restoration

Status: source readiness and owner test plan, not a claim that optional features passed live tests. No optional feature is enabled by this change. Owner performs all deployments, funding, configuration and live clicks. Chain: **5042**.

Local verification: TypeScript clean; 281 checks passed across all seven explicitly offline stages; direct webpack production build passed. Build warnings remain for optional Coinbase/MetaMask connectors, a viem dynamic dependency, and Sentry instrumentation. Browser inspection covered the homepage and Escrow desktop empty state with local merchant/list fixtures, plus the anonymous Escrow sign-in redirect. It did not authenticate against production, prove settlement, or verify mobile layouts. The read-only feature preflight is provided for the owner's real topology configuration; no successful full live preflight is claimed.

## Findings and changes

| Feature | What was wrong / verified | Change / remaining owner action | Public feature ID after passing |
|---|---|---|---|
| Escrow | Product had been renamed Payment Protection | Restored Escrow across UI/docs; `+ Create Escrow`, plain delivery subtitle and 0.25% fee preserved. Existing deployment/config unchanged | Core; retain internal `payment-protection` ID |
| USDC/EURC swap | Mainnet already uses the direct UnitFlow V3 family, not the testnet WUSDC/UniversalRouter path | Existing quote, liquidity, token, slippage and receipt checks retained; owner proves one tiny swap | `swap` |
| Batch Payroll | Direct merchant-wallet `/api/payroll/run` differs from x402-funded contract batches | Existing payer binding retained. Replacement contract tooling added; live Safe/relayer checks before contract funding/execution; SpendLimit checks apply to direct payroll | `payroll` |
| Scheduled Payroll | Scheduler already resolves a bound Circle payer, uses network config and tracks transfer idempotency | Replacement SpendLimit must be configured; owner verifies creation, one due run and terminal/cancelled state. Existing cron remains owner-controlled | `scheduled-payments` |
| Payroll Chat | Existing Groq intent route delegates actual payments to the session-bound executor | No default payer added. Test as merchant with one contractor; restore only together with Batch Payroll | `payroll` |
| SpendLimit | A nonempty configured address could point to an abandoned contract | New deploy script pins production Safe/recorder. Live owner, pending owner, recorder, chain, bytecode and signer checks before spend checks/bootstrap | No separate ID; dependency of payroll/agents |
| Agents / ERC-8004 | Mainnet registry pins were already correct and isolated from testnet | Pins retained; owner verifies mainnet agent discovery and identifiers; do not reuse legacy testnet agents | `agents` |
| A2A payments | Canonical authenticated route is `/api/agents/<Registry ID>/pay`, not legacy initialize/settle | Existing ownership, id-only route, mandatory idempotency and native-USDC settlement retained; now reaches live SpendLimit role checks | `agents` |
| Agent Brain | Offered hidden ERC-8183 tools and privileged platform-wallet tools to any paid reasoning request; missing Groq key was rejected after charging | Mainnet advertises/executes public discovery and track-record tools only; Groq configuration checked before payment; fabricated token fallback removed. Financial tools require future authenticated caller propagation through Gateway and remain unavailable | `agent-brain` plus `agents,x402` |
| Marketplace | API listings use the frozen Gateway wrapper; agent hiring is a different ERC-8183 flow | Existing API-listing proxy/SSRF checks retained. Test a controlled API listing, not an AGENT hire listing | `marketplace` plus `x402` |
| Procurement | Page promised an end-to-end hire loop although ERC-8183 is unavailable | Mainnet page describes discovery/selection; dynamic agent/procurement hire APIs remain owned by the hidden ERC-8183 feature | `procurement` plus `agents`; discovery/postings/apply/select only |
| AI assistants | Merchant budget/reminder assistant and consumer payment intents already use distinct session boundaries | Retain those boundaries. Test a budget/reminder and a nonpaying consumer query first; no LLM-selected shared payer | `assistant` |
| x402 | Mainnet exact/Arc/GatewayWallet support already exists behind explicit configuration | `src/lib/x402.ts` untouched. Owner verifies facilitator support, merchant buyer EOA and one paid resource | `x402` |
| Nanopayments | `job-status` could charge before detecting missing ERC-8183; malformed resource queries could charge before validation | Check dependency and query before wrapper; absent payment history returns null score. Traditional record/settle is separate and uses session-bound payer/spend checks | `nanopayments`; add `x402` for paid-resource UI |
| ERC-8183 / Streams | Explicitly excluded | Keep hidden; no contract deployment, source changes or enablement | Do not add `erc8183-jobs` or `streams` |

## Addresses and relayer decision

One authority: `scripts/mainnet-roles.mjs`.

- Safe owner: `0x0B0c2386CAbfeE832b8C5781751aa547b63Eb07e` (2-of-3 Safe, verified read-only).
- Production relayer and SpendLimit recorder: `0xf3b3947673B27197B228a3712dDC806a7392D2cf`.
- Deployment EOA: `0xA2228A6541C1be0792BdBB30D7aC8663f81B7cAD`.
- `0x03BAdCDb102433798Df5feb854B87C7A37dde3A6` is a denied testnet role. The runtime reads **`RELAYER_PRIVATE_KEY`**, not a public relayer-address override. On mainnet the derived public address must match `0xf3b394…`; changing an address string cannot fix the wrong key.

Owner must confirm possession of the private key deriving `0xf3b394…` locally. Do not paste keys into chat. If the actual intended production relayer is different, stop before deployment and review the role authority and both constructors together. Do not deploy one contract with each address. `MAINNET_RELAYER_CONFIRMED` is a deploy-script confirmation, not a Render runtime requirement.

Official ERC-8004 mainnet registries (already resolved by `network.ts`):

| Registry | Address |
|---|---|
| Identity | `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` |
| Reputation | `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63` |
| Validation | `0x8004Cc8439f36fd5F9F049D9fF86523Df6dAAB58` |

## Ordered owner runbook

1. Review the merged revision. Use a clean checkout of that exact revision. Existing untracked personal notes must stay in the current workspace; a separate clean checkout avoids deleting them. Install locked dependencies with `npm ci`. Do not run `npm run build` for this procedure: it includes production migration deployment.
2. In a private local shell supply `MAINNET_DEPLOYER_KEY` (deployment EOA) and `RELAYER_PRIVATE_KEY` (confirmed production relayer) through your normal secure secret mechanism. These scripts do not load `.env` automatically or print keys. Keep existing production topology configuration; no Safe edits are needed.
3. Run the no-broadcast checks first (PowerShell):

   ```powershell
   $env:ESCROW_DEPLOY_COMMIT = (git rev-parse HEAD).Trim() # only after reviewing this exact revision
   $env:MAINNET_RELAYER_CONFIRMED = '0xf3b3947673B27197B228a3712dDC806a7392D2cf'
   $env:MAINNET_DEPLOY_MAX_USDC = '0.20' # per deployment, includes gas buffer
   node scripts/deploy-mainnet-operations.mjs payroll
   node scripts/deploy-mainnet-operations.mjs spend-limit
   ```

   Both must show chain 5042, the Safe above, correct operational role, `relayerMatches: true`, `keyAddressMatches: true` and `balanceCoversEstimate: true`. The assistant's keyless dry runs could not confirm key possession (`null`); they verified the Safe and constructors only. Safe nonce is reported, not forced back to zero.
4. Owner deploys, one command at a time, retaining each transaction hash and final address:

   ```powershell
   node scripts/deploy-mainnet-operations.mjs payroll --execute
   node scripts/deploy-mainnet-operations.mjs spend-limit --execute
   ```

   Do not repeat a command after a timeout once a transaction hash was printed. Resolve that transaction receipt first; a repeat deployment would cost again. Each successful output must say `verified: true`, Safe owner, correct relayer/recorder and no pending owner. The two new contract addresses do not exist in this runbook because the assistant has not deployed them.
5. Owner sets only the relevant Render variables below, using the actual verified output addresses. Keep the current feature list unchanged while preparing. No production secrets, Safe state, database settings or contract addresses are modified by the assistant.
6. Owner funds gas and test wallets using the budget below. Funds sent to a contract address are not a substitute for configuring roles. Direct Batch Payroll does not require prefunding `ArcFlarePayroll`; it pays from the signed-in merchant's Circle wallet. Do not deposit into old lost-Safe contracts.
7. With your existing public mainnet topology configuration exported locally, run `npx tsx scripts/mainnet-feature-preflight.ts`. It reads RPC/HTTP only: registry code, replacement roles, live USDC/EURC pool quotes and facilitator support. No signing, DB access or broadcasts. Missing individual fee tiers are acceptable only if the aggregate liquid-pool check passes. A positive quote is not a successful swap.
8. Test optional features on an owner-only local/private preview with the candidate IDs in that preview's `NEXT_PUBLIC_FLAREHQ_FEATURES`. Build/start using your existing real app configuration on the owner's machine; never use the throwaway `job9-local-preview.mjs` for live payments. The public feature gate otherwise prevents live UI testing. No candidate ID should be added to the public Render service until its test passes.
9. Record recipient credit, receipt/hash or Gateway settlement evidence for each test. For a failure after signing/submission, inspect its existing transaction/transfer ID before retrying. Add each passed ID to the existing comma-separated public list and rebuild/redeploy. A list update replaces the prior list, so retain already passed IDs. Keep `streams,erc8183-jobs` absent.
10. Owner checks Render Events for a **Live** deployment of the merged commit and `/api/network` for chain 5042. A merged PR or a queued deployment alone does not prove redeployment.

## Render variable mapping (owner changes only)

| Variable | Value / source |
|---|---|
| `PAYROLL_CONTRACT_ADDRESS` | Newly deployed `ArcFlarePayroll` address from verified output, not its owner or relayer |
| `SPEND_LIMIT_CONTRACT_ADDRESS` | Newly deployed `ArcFlareSpendLimit` address from verified output |
| `RELAYER_PRIVATE_KEY` | Secret deriving `0xf3b394…`; never the Safe key or deployer key |
| `ARC_NETWORK`, `NEXT_PUBLIC_ARC_NETWORK` | `mainnet` (existing network selection must agree) |
| `ARC_MAINNET_CHAIN_ID` | `5042` |
| `ARC_MAINNET_CIRCLE_BLOCKCHAIN` | `ARC` |
| `ARC_MAINNET_GATEWAY_URL` | `https://gateway-api.circle.com` |
| `ARC_MAINNET_X402_NETWORK` | `eip155:5042` if explicitly configured; network authority validates it |
| `ARC_MAINNET_X402_VERIFIER` | `0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE` (GatewayWallet, not a relayer) |
| `X402_MAINNET_ENABLED` | Owner sets `true` only for private candidate testing, then public rollout after passing |
| `SELLER_ADDRESS` | Existing owner-controlled mainnet x402 receiving EOA; not the new payroll contract or Safe |
| `SELLER_PRIVATE_KEY` | Existing matching seller secret where the funded payroll sweep requires it; validate locally |
| `GROQ_API_KEY`, `GROQ_MODEL` | Existing valid Groq configuration for Brain/assistants; no new model/provider required |
| `NEXT_PUBLIC_FLAREHQ_FEATURES` | Existing IDs plus each independently passed feature/dependency; empty remains the default |

Do not set deploy-only `MAINNET_DEPLOYER_KEY` in Render. Keep the existing Circle credentials, encryption keys, internal auth secrets, cron auth and single Neon `DATABASE_URL` unchanged. Registry and UnitFlow defaults already come from their network authorities; no testnet override belongs here.

UnitFlow mainnet defaults: factory `0x5bfBCeb73d39F722B1cB83fD2F11736b28c1Be6d`, quoter `0x5AF6E89F0960Ff375AF84d9911D8153ef6240E34`, V3 router `0x6fD8351b9596C1F0b2f2479BfA6A171cb3d0f410`. No WUSDC deposit or UniversalRouter configuration is required.

## Shared budget: stop below 1 USDC

Read-only snapshot: Payroll max cost **0.149829930 USDC** at block 34424703; SpendLimit **0.091851795 USDC** at block 34424713, each using a 20% gas-limit buffer. These are estimates, not price guarantees. Deployer had **0.4102304 USDC**; production relayer had **0**. Owner must fund the relayer before live record/bootstrap transactions.

Use a conservative cumulative ceiling of **0.90 USDC** across deployments, all gas, platform fees, paid resources and test transfers. Allocate at most 0.40 for the two deployments, 0.30 for remaining gas/fees, 0.10 total for x402 EOA funding/Gateway deposit and paid-resource tests, and 0.06 for six 0.01-USDC transfers/conversions. Do not count a deposit and later spending of that same deposit twice, but do include every gas cost. This leaves 0.04 within the ceiling. A 0.10 top-up of the empty relayer consumes part of the gas allocation, not an additional budget. Use existing merchant balances and controlled recipients; do not refill every wallet by a full USDC.

The snapshot deployer balance covers the two estimates. Re-estimate before each deployment. If registration, default spend-policy transactions, Gateway minimums, existing fees or gas requirements cannot fit, stop and report the remaining untested feature. Do not increase the budget or invent a passing live result.

## Owner live-test messages (one feature at a time)

**Escrow — core:** Open `/escrow`; confirm title Escrow, the sentence `USDC held on Arc until delivery is confirmed`, and `+ Create Escrow`. Open and close the form. Open `/docs` and confirm its Escrow fee wording remains `0.25%`. This terminology check costs zero; it does not re-prove escrow settlement.

**Swap — candidate `swap`:** Sign in to Flow `/consumer`, open Swap, select USDC → EURC, enter `0.01`, request/review the quote and its minimum output, then confirm exactly once. Check the mined receipt and EURC balance increase. Pass only if the configured mainnet V3 router executes and the app verifies the result. Cancel if fees/impact exceed the budget; do not bypass the existing warning/block.

**SpendLimit — dependency of `agents`/`payroll`:** Open the replacement contract in the Arc explorer; read `owner`, `pendingOwner`, `recorder` and the intended payer's `getLimit`. They must show the Safe, zero pending owner, production relayer and an active cap. Bootstrap the one test payer through the existing provisioning/policy flow if necessary. The A2A test below proves one recorder transaction; read the resulting spent amount. A wrong-role error must occur before a payment transaction.

**Agents — candidate `agents`:** Open `/agents`, choose an existing mainnet-provisioned agent and its track record. Confirm separate Registry ID, ERC-8004 token ID and SCA wallet; compare the token against the mainnet Identity registry above. No hire click; no fabricated trust default. Reusing an existing mainnet agent costs zero; if none exists, include registration/provisioning gas in the shared budget before proceeding.

**A2A — `agents`:** There is no dedicated A2A payment button. In the owner's authenticated API client, POST `/api/agents/<Registry ID>/pay` with `{ "to": "<controlled recipient>", "amount": "0.01", "idempotencyKey": "job9-a2a-once" }`. Use the payer agent's own caller credential. Confirm the native USDC transfer and recipient delta, then resend exactly the same request/key and confirm the original tx is replayed with no second debit. Do not substitute an ERC-8004 token ID for Registry ID. This is an API test, not an invented UI click path.

**Batch Payroll — candidate `payroll`:** Sign in as the merchant; open `/payroll` → run tab. Keep the automatically resolved payer, enter one controlled recipient and `0.01`, then click Run Payroll once. Open the returned receipt; verify recipient credit and batch lookup. The regular page exercises `/api/payroll/run`, not the x402 contract-funding endpoint. Do not claim the latter has passed from this test alone.

**Scheduled Payroll — candidate `scheduled-payments`:** Open `/scheduled` → create tab; choose your bound Circle payer, one controlled recipient, amount `0.01`, interval `1`, Max Runs `1`, then Create. Open the list and save the reference/due timestamp. The page offers no Run Now button: wait until due and let the existing owner-controlled scheduler run once. Verify the tracked transfer/recipient credit and that no second run remains; cancel if the test is abandoned. Creation alone is not a successful scheduled payment.

**Payroll Chat — `payroll`:** Sign in as merchant; open `/payroll-chat`; send `Add Job9 <controlled recipient address> 0.01 USDC monthly`. Check that only that contractor appears, then send `run payroll` once. Check returned receipts and the actual recipient credit. Remove the contractor after testing; creating the chat contractor is not a proof of a recurring scheduled payout.

**x402 — candidate `x402` (test with `nanopayments` on private preview):** As merchant, open `/nano` → x402 Gateway. Check the EOA belongs to this merchant, fund/deposit only within the shared 0.10 allowance if needed, then use the Resource URL `/api/nano/pay/agent-lookup?scaAddress=<existing mainnet agent SCA>` and click Pay once. Confirm settlement evidence and `resourceData` lookup result; merely seeing HTTP 402 proves only the challenge. Circle SCA is not an x402 payer.

**Nanopayments — candidate `nanopayments`:** Open `/nano` → Record & Settle. Set Agent SCA to your caller-controlled Circle payer and Merchant SCA to one controlled receiver with no existing unsettled records for that pair; enter `0.01`, click Record Charge, then Check Balance. Verify the total is exactly `0.01`; check Force settle below threshold and click Settle This Pair once. Verify recipient credit and settled state. Do not click Auto-Settle All Pairs against unrelated pending records. The prior x402 lookup is a separate paid-resource proof. `job-status` stays unavailable without charging while ERC-8183 is unavailable.

**Agent Brain — candidate `agent-brain` with `agents,x402`:** Open `/agent-brain`; enter `Find agents offering security reviews`; click Call Brain ($0.002 USDC) once. Confirm an actual discovery tool result, an honest response and Gateway settlement. Mainnet UI must not promise ERC-8183 jobs or platform-wallet payments. Missing Groq config must reject before payment; upstream rate-limit failures after settlement remain visible and are not proof of success.

**Marketplace — candidate `marketplace` with `x402`:** Open `/marketplace`, choose a controlled API listing priced at at most `0.001` USDC with a known healthy response, and use its pay action once. Confirm provider response and settlement. Do not use an AGENT hire listing, which still depends on ERC-8183. If no suitable listing exists, test creation privately first and leave public marketplace hidden until a real paid API response succeeds.

**Procurement — candidate `procurement` with `agents`:** Open `/procurement` and click Run Discovery → Track Records. This demo searches the `security-review` skill; use an existing mainnet agent offering that skill. Confirm real discovery/track-record results and the mainnet discovery-only explanation. This page has no posting/apply/select controls; those require the authenticated procurement APIs and two controlled agents. Never call Hire for this rollout. Discovery passing does not prove the ERC-8183 lifecycle or justify enabling it.

**AI assistants — candidate `assistant`:** As merchant open `/merchant/assistant`, ask to create a small budget or a reminder, then list it and confirm it is saved only under that account. As consumer open `/consumer/assistant`, ask a nonpayment question and confirm a response without an unintended transfer. No additional transfer is budgeted for this initial assistant smoke test; payment execution needs a separate owner-confirmed test before promoting that sub-capability.

## Verification commands

```powershell
npx tsc --noEmit
node scripts/verify-job9-offline.mjs
node scripts/job9-local-preview.mjs build
node scripts/job9-local-preview.mjs serve
```

The offline runner is an explicit suite allowlist with throwaway environment and no production DB URL. The build command invokes `next build --webpack` directly; it does not run Prisma migrations. Local preview serves at `http://127.0.0.1:3109`, with optional features hidden and no usable DB or signing credentials. Browser checks there verify copy/layout and hidden-feature behavior only.
