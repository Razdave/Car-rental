# Going live on Supabase

The app runs in **demo mode** (everything stored on the device) until the two `VITE_SUPABASE_*` variables are set.
These steps switch it to the real backend in `supabase/`.

## 1. Create the project and database

1. Create a project at supabase.com (region: closest to your customers, e.g. `eu-west-2` for Lagos).
2. Install the CLI and link it: `npx supabase login` then `npx supabase link --project-ref <ref>`.
3. Push the schema: `npx supabase db push` (runs everything in `supabase/migrations/`).
4. Load the starter fleet once: run `supabase/seed.sql` in the SQL editor (or `npx supabase db reset` locally).
   Regenerate it from `src/data/cars.ts` with `npm run seed:generate`.
5. Check: **Database → Extensions** shows `btree_gist`, `pgcrypto`, `pg_cron` and `pg_net` enabled.

Run `npm run test:db` any time to replay every migration in an in-memory Postgres and walk a booking through its whole lifecycle.

## 2. Auth

- **Authentication → Providers → Email**: enabled, "Confirm email" on.
- **Authentication → Email templates → Magic Link**: include the code, e.g. `Your Aurevon code is {{ .Token }}`.
  The sign-in screen asks for this 6-digit code.
- **Authentication → URL configuration**: Site URL = your domain. Add redirect URLs `https://your-domain.example/**` and
  `http://localhost:3000/**` (Google/Facebook return to `/signin?next=…`).
- **Phone (SMS code) sign-in** — codes are sent through Termii by the `send-sms-hook` function:
  1. **Authentication → Providers → Phone**: enable it (any SMS provider can be left unset; the hook replaces it).
     Set the SMS template to `Your Aurevon sign-in code is {{ .Code }}`.
  2. **Authentication → Hooks → Send SMS hook**: type HTTPS, URL `https://<ref>.supabase.co/functions/v1/send-sms-hook`.
     Generate the secret there and save it as `SEND_SMS_HOOK_SECRET` (step 3).
  3. Termii: sign-in codes use the `dnd` route so they reach numbers on the Do-Not-Disturb list — ask Termii to enable it
     for your sender ID.
- **Google** — Google Cloud console → APIs & Services → Credentials → OAuth client ID (Web). Authorised redirect URI:
  `https://<ref>.supabase.co/auth/v1/callback`. Paste the client ID and secret into **Authentication → Providers → Google**.
- **Facebook** — developers.facebook.com → create an app with *Facebook Login*. Valid OAuth redirect URI:
  `https://<ref>.supabase.co/auth/v1/callback`; request the `email` permission. Paste the app ID and secret into
  **Authentication → Providers → Facebook**. The app must be switched to *Live* before the public can sign in.
- **WhatsApp codes** (sign-in and phone verification): the app records the customer's choice before asking Supabase for a code,
  and `send-sms-hook` sends it with a WhatsApp *authentication* template, falling back to SMS (Termii) if WhatsApp fails.
  In Meta Business → WhatsApp Manager create an authentication template (default name `otp_code`, language `en`, "copy code"
  button), then set `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` (and optionally `WHATSAPP_OTP_TEMPLATE`, `WHATSAPP_OTP_LANGUAGE`).
- **Phone verification at registration**: email/Google/Facebook accounts confirm a number at `/verify-phone` (Supabase
  `updateUser({ phone })` → code by SMS/WhatsApp). Bookings require a verified phone while the setting
  `require_phone_verification` is on (default). Existing email-only customers will be asked to verify before their next booking.
- **Call masking**: set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PROXY_NUMBER` (a Twilio number in E.164), deploy
  `masked-call`, then turn on **Settings → Call masking**. The caller's phone rings from that number and is connected to the other
  person; neither sees the other's number. Customer/driver phone and email columns on `rides` are never readable by customers or
  drivers (column privileges); staff read them via `staff_rides()`. Migrations that add columns to `rides` must run
  `select public.apply_ride_column_privileges();`.
- Accounts are created on first sign-in whichever method is used. Google/Facebook accounts with the same verified email as an
  existing email account are linked to it. Phone-only customers can add a contact email once in their profile.
- Locally, the same settings live in `supabase/config.toml` (`[auth.sms]`, `[auth.hook.send_sms]`, `[auth.external.*]`, all off by default).
- Make yourself an admin after your first sign-in:
  ```sql
  update public.profiles set role = 'admin' where email = 'you@your-domain.example';
  ```
  Admins can then promote staff in SQL (`role = 'staff'` or `'manager'`). Staff see the dashboard at `/admin`.
- **Team and drivers**: people sign in once (any method), then an admin sets their role in **/admin → Users** or
  **/admin → Team & roles**. Drivers then upload four documents at `/driver/documents` (licence, vehicle registration,
  insurance, roadworthiness); staff approve them in **/admin → Drivers** before the driver can go online (switch off in Settings). Drivers use `/driver` to go online and accept rides; their name and phone are shared with the
  customer when they accept.

## 3. Edge Functions and secrets

```bash
npx supabase secrets set SITE_URL=https://your-domain.example \
  ALLOWED_ORIGINS=https://your-domain.example,http://localhost:3000 \
  PAYSTACK_SECRET_KEY=sk_test_xxx \
  RESEND_API_KEY=re_xxx NOTIFY_FROM_EMAIL="Aurevon <bookings@your-domain.example>" \
  TERMII_API_KEY=xxx TERMII_SENDER_ID=Aurevon \
  VAPID_PUBLIC_KEY=xxx VAPID_PRIVATE_KEY=xxx VAPID_SUBJECT=mailto:support@your-domain.example \
  CRON_SECRET=$(openssl rand -hex 32)   SEND_SMS_HOOK_SECRET='v1,whsec_…'   # from Authentication → Hooks

npx supabase functions deploy payments-init
npx supabase functions deploy payments-verify
npx supabase functions deploy payments-webhook --no-verify-jwt
npx supabase functions deploy send-notification --no-verify-jwt
npx supabase functions deploy deposits-settle
npx supabase functions deploy send-sms-hook --no-verify-jwt
npx supabase functions deploy admin-users        # bans/unbans the login when a manager deactivates/reactivates an account
npx supabase functions deploy masked-call        # call masking (Twilio click-to-call)
```

Generate VAPID keys with `npx web-push generate-vapid-keys`.

Tell the database where to send queued messages (the cron job calls the function every minute):

```sql
insert into public.app_settings (key, value) values
  ('functions_url', 'https://<ref>.supabase.co/functions/v1'),
  ('cron_secret',   '<the same CRON_SECRET>'),
  ('ops_email',     'ops@your-domain.example'),     -- staff alerts for new bookings, failed payments, overdue returns, SOS
  ('ops_phone',     '+2348000000000'),              -- SOS alerts are also texted here — use a phone someone answers 24/7
  ('referral_reward', '5000'),                      -- ₦ paid to both people when a referred friend completes a first trip
  ('ride_surge',    'auto'),                        -- 'auto' (demand-based), or a fixed multiplier 1–3 (1 = off); also set in /admin → Rides
  ('ride_surge_cap', '2')                           -- highest automatic surge multiplier
on conflict (key) do update set value = excluded.value;
```

## 4. Paystack

- Dashboard → **Settings → API keys & webhooks**: set the webhook URL to
  `https://<ref>.supabase.co/functions/v1/payments-webhook`.
- Use test keys until you've done a full booking; switch `PAYSTACK_SECRET_KEY` to the live key to go live.
- Customers are redirected to Paystack's hosted checkout (card, bank transfer, USSD) and back to their booking.
  Payments are confirmed server-side, and the amount is checked against the booking before it's marked paid.

## 5. The web app

Set these where you host the front end (Vercel → Project → Settings → Environment Variables), then redeploy:

```
VITE_SUPABASE_URL=https://<ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<anon public key>
VITE_VAPID_PUBLIC_KEY=<VAPID public key>
```

Add an SPA rewrite so deep links work (Vercel: `vercel.json` with `{"rewrites":[{"source":"/(.*)","destination":"/index.html"}]}`).

## What runs automatically

| When | What happens |
| --- | --- |
| Booking created | Price calculated server-side; overlapping bookings refused by the database; "booking received" email; staff alert |
| Paid (Paystack) | Receipt email; status visible to staff instantly |
| Not paid within 30 min | Booking released so the car is bookable again; customer told by email + SMS |
| Staff confirm / decline | Confirmation email (with calendar invite) + SMS, or decline reason in chat |
| 24 h and 2 h before pick-up | Reminders (and a nudge to sign the agreement if unsigned) |
| Trip start | Requires a signed agreement and payment |
| 2 h before return / overdue | SMS reminder / overdue alert to customer and staff |
| Staff reply in Inbox | Push notification to the customer's devices |
| Any booking, block or listing change | Live availability updates on every open screen (Realtime) |
| Ride requested | Fare calculated server-side; "finding a driver" email + push; staff alert; push to every online driver |
| Driver accepts / staff assign | Customer gets the driver's name and phone by email, SMS and push; an assigned driver gets push + SMS |
| Driver declines / releases | Declined requests leave that driver's board; a released ride is re-offered and the customer is texted; staff alerted when every online driver has declined |
| Ride paid from wallet / marked paid | Receipt email; a cancelled wallet-paid ride is refunded to the wallet automatically |
| Wallet top-up (Paystack) | Credited once Paystack confirms the exact amount (webhook or return page) |
| Referred friend completes a first ride or rental | Both wallets credited `referral_reward` once; email to both |
| Rating of 3★ or less | Email to the ops team with the comment |
| SOS pressed | Email + SMS to `ops_email` / `ops_phone` with the caller's phone and a map link; red banner in every dashboard tab until resolved |
| Driver has an active ride open | Driver's GPS position streamed to the customer (and their share link) while the driver app is open |
| Ride requested outside every active service area | Refused; customers choose a pick-up area or drop a pin inside one (/admin → Areas & fares) |
| Manager deactivates an account | Staff/driver powers stop immediately in the database; `admin-users` bans the login (signed out everywhere) |
| A driver's document expires | Driver taken offline automatically (`run_admin_jobs`, every 5 min) |
| Manager sends a push notification | Queued per person: push (subscribed devices), email, SMS (only if they allow texts). Promotions go only to people who opted in to offers |
| Customer adds a stop during a ride | Driver gets a push; stops are listed for the driver to mark done/skipped (up to 5, within the booked hours) |
| Region promo code used outside its areas/hubs | Refused with a clear message (also in the preview) |
| Customer reschedules | Ride goes back to drivers for the new time; the previous driver is told |
| 1 h before a scheduled ride | SMS + push reminder to the customer, push to the driver |
| Nobody accepts within 20 min of the pick-up time | Ride cancelled automatically; customer and staff told |

## Customer screening and deposits

- Customers submit their licence (both sides), government ID, a selfie, employment or company details and a 5-year driving-record declaration at `/verify`. Files go to the private `verification-docs` bucket in a folder named after the user; only the customer and staff can read them, and staff viewing them is written to `audit_log`.
- Staff review each check in **/admin → Verification**. A customer is verified only when every check is approved, they are 25+, and the licence/ID are in date. Bookings can be requested while verification is in review but can't be **confirmed** until the customer is verified. Verification expires automatically (daily job) when the licence or ID lapses.
- Each car has a refundable security deposit (category default, or set per car in the listing editor). It is a separate Paystack charge paid from the booking page, because Paystack card pre-authorisation requires merchant approval — if you get it enabled, the deposit flow can switch to a hold. A trip can't start until the deposit is held. After return, staff release it in full or keep part with a written reason; `deposits-settle` refunds the rest through Paystack.
- Checks are manual for now. To automate licence/NIN lookups and face matching, plug a Nigerian KYC provider (e.g. Smile ID, Prembly/IdentityPass, Dojah, VerifyMe) into a new Edge Function that pre-fills the check decisions for staff.
- Data protection (NDPA 2023): tell customers why you collect each document (shown on the form), keep documents only as long as needed (e.g. delete 12 months after the last rental), and give staff access only to those who need it.

## Before launch

- Have the rental agreement in `src/lib/agreement.ts` reviewed by a lawyer for your market (bump `AGREEMENT_VERSION` when it changes).
- Replace the US sample locations in `src/data/cars.ts` / `public.locations` with your real hubs.
- Refunds aren't automatic: refund in the Paystack dashboard, then mark the booking refunded (staff dashboard or `set_payment_status`).
