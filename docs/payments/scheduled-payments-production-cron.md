# Scheduled payments: owner-run production Cron setup

This is an **owner-only procedure**, not an applied Render change. No Cron job,
environment variable, credential, schedule, or payment is created by this document.
Do not run the command for a connectivity test: it is a fund-moving POST.

## Scope and authorization — read before enabling

- `POST /api/payments/scheduled/run` exports `withApiKey(runScheduledHandler)`.
  `src/lib/middleware/withApiKey.ts` requires an existing **active `ApiKey` database
  row**. Send its key in the `x-api-key` header. Missing key returns 401; an unknown
  or inactive key returns 403. A merchant/consumer browser cookie, an arbitrary
  Cron secret, and a Render API token do not satisfy this gate. Do not put the key
  in the URL, command text, source control, screenshots, or logs.
- The runner is a privileged **global sweep**, not an owner-filtered endpoint.
  It selects all due ACTIVE rows and eligible stale PROCESSING rows. It has no
  reference filter. Sending a reference does **not** isolate a test payment.
  The owner must review all due production schedules before enabling it.
- Schedule creation/edit/cancellation remain separate owner-controlled operations
  using `verifyCallerControlsAddress`; listing uses the caller-controlled-address
  set. The runner API key is not a replacement for those ownership checks.
- The reported reference `sched_mx9297cx_tl1kj2`, ACTIVE with runs `0/1`, is an
  observation supplied for this task, **not live verification or proof of payment**.
  Open `/scheduled`, refresh, and read the actual persisted **Next due (UTC)**.
  No due date is inferred from this reference or from the date of this document.
  Do not create a second schedule or change its due date to accelerate a test.

## Exact Render fields (owner applies only after explicit approval)

Use a native Node Cron Job with a runtime providing `fetch` and
`AbortSignal.timeout` (Node 22 or newer), not the web-service start command.
For a repository-backed caller, use build command `node --version`; this caller
does not need dependency installation, Prisma generation, or migrations.

| Field | Entry |
| --- | --- |
| Schedule | `*/5 * * * *` |
| Timezone | UTC (Render Cron schedules use UTC) |
| Command | Copy the complete shell block below into the Command field |
| Environment variable names only | `SCHEDULED_RUN_BASE_URL`, `SCHEDULED_RUN_API_KEY` |

`SCHEDULED_RUN_BASE_URL` must be the owner-verified production HTTPS origin,
without a path, query, fragment, or embedded credentials. `SCHEDULED_RUN_API_KEY`
must resolve to an existing active application API key. These names are inputs to
this command, **not new server-side authentication settings**. The owner supplies
values privately; no credential provisioning or environment change is performed
as part of this work. Do not copy the web service environment wholesale: this
HTTP caller needs no database URL, Circle secret, relayer key, or wallet secret.
The production web service retains its existing configuration and payer bindings.

```sh
node --input-type=module -e '
try {
  const base = process.env.SCHEDULED_RUN_BASE_URL;
  const key = process.env.SCHEDULED_RUN_API_KEY;
  if (!base || !key || key.trim() !== key || /[\r\n]/.test(key)) throw new Error();
  const origin = new URL(base);
  if (origin.protocol !== "https:" || origin.username || origin.password ||
      origin.pathname !== "/" || origin.search || origin.hash) throw new Error();
  const response = await fetch(`${origin.origin}/api/payments/scheduled/run`, {
    method: "POST",
    headers: { "x-api-key": key },
    redirect: "error",
    signal: AbortSignal.timeout(240000),
  });
  if (!response.ok) throw new Error();
  const result = await response.json();
  const counts = [result.dueCount, result.executedCount, result.failedCount];
  if (result.success !== true || !Array.isArray(result.results) ||
      !counts.every((n) => Number.isInteger(n) && n >= 0)) throw new Error();
  console.log(JSON.stringify({ dueCount: counts[0], executedCount: counts[1], failedCount: counts[2] }));
  if (result.failedCount > 0 || result.results.some((row) => row.success !== true)) throw new Error();
} catch {
  console.error("Scheduled runner not confirmed successful; owner review required. No automatic retry.");
  process.exitCode = 1;
}
'
```

The command makes one HTTP request, refuses redirects, has a four-minute client
timeout, and exits. It never prints the API key, raw response, or raw exception.
An HTTP 200 alone is not success: a nonzero `failedCount`, unsuccessful result,
invalid payload, authentication/HTTP error, or timeout produces a nonzero exit.
There is no automatic retry within a run. A timeout/disconnect does **not** prove
that the server stopped or that no money moved; inspect the persisted transfer
before taking another action. Future scheduled ticks still invoke the global sweep.

## Owner verification and stop conditions

1. Review the production origin, active application API-key authorization, every
   due schedule, bound payer, recipient, balance, amount, max runs, and existing
   spend-limit configuration privately. No Safe, key, or environment change is
   prescribed here. Do not enable Cron if prerequisites are unresolved.
2. Ensure there is only one intended scheduler. Do not press **Trigger Run** for
   testing; Render documents that a manual trigger cancels an active Cron run.
   A five-minute cadence is a polling interval, not a promise of payment at the
   exact stored due timestamp; Render may delay a tick while another run is active.
3. After the owner independently approves and enables Cron, let the next normal
   tick occur only once the persisted due time is reached. Review sanitized Cron
   counters and server records privately. Refresh `/scheduled` to see current
   state; the UI never invokes the runner.
4. For the reported one-run schedule, success requires a confirmed tracked
   transfer/recipient credit and the schedule becoming COMPLETED with runs `1/1`.
   ACTIVE `0/1`, a past due time, and a created schedule are not payment evidence.
   PROCESSING means confirmation is pending, not success. Completed/cancelled
   schedules have no next payable run even if a stored historical date remains.
5. On any failure, unexpected due row, uncertain confirmation, or auth mismatch,
   stop and have the owner review before another tick. Do not rotate keys, alter
   bindings, bypass spend limits, reset counts/claims, or manually reissue transfers
   to make the test pass. This document does not perform a stop or any Render action.

## Offline checks only

```sh
npx --no-install tsx scripts/scheduled-due-ui-tests.ts
npx --no-install tsx scripts/scheduled-resume-tests.ts
npx --no-install tsc --noEmit
```

The first suite executes the exact documented command body with mocked process,
HTTP, clock timeout, and logging; it does not spawn the command or call a runner.
The existing resume suite uses in-memory transfer/Circle fakes. Do not substitute
the DB-backed scheduled-run claim or consumer-money E2E scripts, even with a
loopback URL. Do not run the production build script here: it runs migrations.

Sources: repository runner and authentication middleware named above;
[Render Cron Jobs](https://render.com/docs/cronjobs) (UTC, command, environment,
single-run behavior; consulted December 5, 2026).
