# Job 11: merchant login investigation

Read-only inspection preceded implementation. No live account, database query,
email delivery, environment edit, or Render change was used for this investigation.

## Original response paths

In the original `src/app/api/merchant/login/route.ts`, every call to `invalid()`
returned HTTP 401 with “Unable to sign in. Check your details or request a new code.”

| Original location | Trigger | Possible with correct email/password in a new browser? |
| --- | --- | --- |
| Line 25 | Origin exists and differs from `new URL(req.url).origin` | Yes. Public HTTPS Origin can differ from the internal listener URL behind a proxy, before credentials are read. |
| Line 28 | Action is not password, verify, or resend | Only a malformed client request. The UI sends supported actions. |
| Line 34 | Verify/resend has no valid challenge proof | Yes on the code step if cookies are absent, blocked, expired, tampered, signed with a different key, or missing required claims. Not the initial password request. |
| Line 36 | Challenge merchant absent, inactive, unverified, or proof subject/session version mismatches | Yes for blocked accounts or a reset/deactivation during the challenge. |
| Line 43 | OTP verifier returns false or account binding differs | Yes on the code step: wrong/expired/replaced/used/exhausted code, wrong binding, unavailable OTP reads, or failed atomic claim. Correct password alone cannot satisfy this step. |
| Line 47 | Re-read account absent/inactive/unverified or proof mismatch after OTP claim | Yes if account state changes while verifying. |
| Line 59 | Invalid email; password absent, empty, non-string, or over 1024 characters | Not for valid supported credentials. |
| Line 65 | No exact stored email match, bad password, unverified account, or inactive account | Yes for inactive/unverified accounts; email lookup is exact-case, so casing different from the stored address also fails. Unknown and wrong-password cases intentionally share the response. |

`src/lib/auth/merchantLoginCode.ts` returns no HTTP responses and contains none
of that message. `readLoginProof` returns null for absent/invalid/expired proofs,
wrong audience/signature/algorithm, missing claims, invalid session version, or
missing OTP id for a challenge. A null device proof requests a code; a null
challenge proof rejects verify/resend. `proofMatches` checks subject and session
version. Signing uses `MERCHANT_JWT_SECRET` without a fallback.

These original failures did **not** return the reported message:

| Condition | Original behavior |
| --- | --- |
| Email provider rejects or throws | 503 “We could not email your sign-in code. Please wait a minute and try again.” Issued OTP cleanup is attempted; no login session. |
| IP/account/send/cooldown rate limit; configured shared limiter unavailable | 429 “Too many requests. Please wait before trying again.” with Retry-After. Missing Redis configuration uses the bounded memory limiter. |
| Missing OTP table during issuance | ORM exception reaches outer catch: generic sign-in-unavailable 503; no session. During verification, read/claim failures become invalid OTP and return the generic 401 above. |
| Missing `MERCHANT_JWT_SECRET` or fewer than 32 characters | Top-level secret loading throws before the handler catch. Other proof-read failures return null. |
| Missing email configuration | See below. Provider construction was at module scope, outside the route catch. |
| Other ORM/signing/runtime exception inside handler | Generic sign-in-unavailable 503. Exception contents are not logged by the handler. |

All operational failures above can block correct credentials on a new browser.
This investigation demonstrates a code defect, not a live deployment diagnosis.

## Email configuration

Email-send variable names: `RESEND_API_KEY`, `RESEND_FROM_EMAIL`.

Previously, missing `RESEND_API_KEY` could fail provider construction at module
loading or delivery. Missing `RESEND_FROM_EMAIL` silently selected the development
sender `FlareHQ <onboarding@resend.dev>`; successful production delivery was not
guaranteed. The fix requires both nonempty values for merchant-login emails and
constructs the provider only when sending. Missing either now returns the safe
code-send-failed 503 and never issues a session. Nothing edits these variables.

`MERCHANT_JWT_SECRET` signs challenges/devices/sessions; it is not an email-send
variable. Secret readiness is now checked inside the caught handler path, before
OTP creation/delivery. Its absence returns sanitized `LOGIN_UNAVAILABLE` 503.

## Confirmed defect and resulting behavior

The installed server source constructs `initURL` from its listener hostname/port
(`node_modules/next/dist/server/next-server.js`). The old guard rejected public
Origin versus internal URL before reading the password. An offline regression
using correct synthetic credentials reproduced 401 before the fix and reaches
`requiresCode: true` afterward.

The guard now accepts the direct request origin or, in production, the existing
canonical public origin from `getPublicOrigin`. It does not use forwarded-host
headers or accept arbitrary foreign origins. No new environment variable is used.

The code-entry UI already exists in `src/app/merchant/login/page.tsx`: lines 71–74
switch `requiresCode`, and lines 195–217 render the numeric field, verify, resend,
and back controls. There was no missing code-field bug. An offline test executes
the real page with synthetic hooks/fetch to verify the password-to-code transition,
password clearing, verification payload, and redirect only after verification.

Errors now have distinct safe categories: `INVALID_CREDENTIALS` (401),
`INVALID_CODE` (401), `INVALID_REQUEST` (403), `CODE_SEND_FAILED` (503),
`RATE_LIMITED` (429), and `LOGIN_UNAVAILABLE` (503). Unknown emails, wrong passwords,
inactive and unverified accounts have identical credential responses. Delivery
errors are exposed only after the password/account gate and contain no account
details. OTP issuance/storage failures also use the safe code-send-failed message.
No error includes provider/ORM exception text, password, code, or secret.

## Verification

- `npx tsc --noEmit`: passed.
- `next build --webpack`: passed, 158/158 static pages generated. Invoked directly
  with throwaway process-only configuration and a loopback-only database URL;
  no migration command. Warnings about Sentry instrumentation, optional wallet
  connectors, and a dynamic dependency expression remain outside this change.
- `node --test tests/merchant-login-code.test.mjs`: 33/33 passed. Dependencies
  are explicitly mocked in memory; no Prisma client, database, RPC, or email call.
- `node --test tests/dashboard-sidebar-auth-ui.test.mjs`: 8 passed, 3 failed.
  Existing sidebar assertions expect “Payment Protection”; the current label is
  “Escrow”. Sidebar and test files are unchanged from the base `main` commit.
  This is not a green broader-suite claim.
