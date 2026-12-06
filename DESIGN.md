# Merchant sign-in

The email-code step preserves the merchant login page's existing typography,
warm primary color, surface tokens, 420px form width and responsive layout.
Use one labeled code field with numeric keyboard and one-time-code autofill.
Focus the code field on entry; announce errors and resend feedback. Keep the
remember-device choice on by default, explain the 30-day duration and shared
device risk, and expose resend cooldown and a return to password login.
No decorative motion is needed in this security flow.

# Agent registration cost confirmation

Keep the Agent Hub's existing surface, text and primary-color tokens. Place the
estimated USDC fee and configured cap above the action, followed by an explicit
confirmation checkbox. Include first-transaction smart-wallet overhead and a
25% buffer. An over-cap quote exposes only refresh; it cannot submit registration.
Use plain, immediate status changes with an aria-live announcement. Retain the
deployment reference across retries and page reloads; route other creation entry
points here so every owner reviews the same confirmation form.

# Payroll Chat account selection

Preserve the existing merchant and Flow shells. An explicit `account` URL hint
selects only the matching authenticated session; without a hint, show a chooser
when both sessions exist. Show the account name, account type and full wallet
address before payroll actions. Verification errors block entry and offer retry,
never silently switch accounts. Drafts use versioned account-type/stable-ID keys,
hydrate before saving, and never import legacy name- or wallet-keyed drafts.
