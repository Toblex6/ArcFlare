# Owner acceptance: acne coorp merchant login

Use https://flarehq.xyz/merchant/login and the registered **acne coorp** merchant
email and current password. Enter credentials and email codes privately in the
browser; do not paste them into chat, screenshots, logs, or the PR. These checks
do not require a payment, wallet transaction, environment edit, or database script.

1. Keep an already signed-in acne coorp dashboard tab open during redeployment.
   Refresh it afterward. It should remain signed in without an email-code prompt.
2. Open a fresh browser profile (or an incognito window with all older incognito
   windows closed). Sign in with the merchant email and correct password. Expect
   **Enter the 6-digit code we emailed you**, an empty focused numeric code field,
   **Remember this device** checked, and a 60-second resend countdown. The
   dashboard must not open yet. Check the registered inbox, including spam.
3. Enter `000000` once. Expect a generic rejection and no dashboard. After the
   countdown reaches zero, click **Resend code**. Expect a new email and another
   60-second countdown. The older code should no longer work. Enter the newest
   code, keeping **Remember this device** checked. Expect the acne coorp dashboard.
4. Use the dashboard's **Sign out** control. In that same browser profile/window,
   sign in again with the password. Expect the dashboard directly, without an
   email-code prompt. Do not close an incognito window before this check:
   closing all incognito windows deletes its trusted-device cookie.
5. In a different fresh profile (or a new incognito session), sign in again.
   Expect another email code. Uncheck **Remember this device**, enter the code,
   then sign out. After at least 60 seconds from the last email request, sign in
   again in that same profile: it must ask for another code.
6. On this new challenge, enter `000000` five times. The emailed correct code
   must now fail too. Use **Back to password login** to return; request a fresh
   code after the cooldown. For the expiry check, leave that challenge untouched
   for more than 10 minutes, then enter its code: expect rejection, no session.

Login/code limits are per account and per IP: 10 password attempts, 20 code
verification requests, and 5 emails in 15 minutes, plus a 60-second account
email cooldown. All attempts count. If testing hits **Too many requests**, wait
15 minutes rather than repeatedly retrying. A consumed code cannot be reused;
the automated mocked suite also verifies concurrent reuse and account binding.

If an email cannot be delivered, expect **We could not email your sign-in code**
and no new session. Do not simulate this by changing Resend credentials or Render
settings; delivery failures are covered with mocked provider errors.
