# Private passwordless email adapter

Uses Cloudflare Email Service (`send_email` binding `EMAIL`) to deliver one-time sign-in codes. No third-party API key secret is required. The example configuration has placeholders and must not be deployed as-is.

Bind this Worker to the API's `AUTH_EMAIL` service binding. It has no public routes, workers.dev or preview URL. Only trusted bound Workers may call it: this is a service boundary, not a public HTTP authentication endpoint. It accepts only POST `/send`, JSON `{email,otp,type:"sign-in",expiresIn:300}` and an exact configured recipient allowlist (unless `OPENMEMORY_ALLOW_SIGN_UP=true`). Sender is a fixed bare mailbox from deployment configuration (`AUTH_EMAIL_FROM`). Never enable request/body tracing on this Worker or expose it through a public proxy.

`EMAIL` must be a Cloudflare `send_email` binding configured on a domain onboarded in Cloudflare Email Sending. The adapter sends one message via `env.EMAIL.send({ from, to, subject, text })` and requires a non-empty `messageId` response. It does not retry, log payloads, forward provider errors, or assert inbox delivery. The API invalidates an OTP if this adapter fails. Unknown provider acceptance is never retried automatically.

Each request body is capped at 1024 bytes and ten seconds, and reservation plus provider processing has a separate ten-second total deadline. `createAuthEmailWorker({ now })` with an injected `EMAIL` binding enables offline verification without credentials or network calls.

## Bounded staging

Set `AUTH_EMAIL_MODE=staging`, exact `AUTH_EMAIL_ALLOWED_RECIPIENTS`, approved `AUTH_EMAIL_RUN_ID`, ISO `AUTH_EMAIL_RUN_EXPIRES_AT`, and `SEND_BUDGET_DB`. Apply the separate additive migration here to the approved email-budget database, not the customer auth database. One atomic SQL reservation consumes one of twelve attempts before contacting Cloudflare Email Service. Failures count; concurrent requests cannot exceed twelve reservations. Expiry is immutable per run, expired runs remain closed, and no cleanup/reset/delete is provided. Changing a run ID, recipient list or cutoff requires a fresh approval. Deployment configuration is the approval boundary; callers cannot choose these values.

Explicit `AUTH_EMAIL_MODE=production` retains the exact recipient allowlist (unless `OPENMEMORY_ALLOW_SIGN_UP=true`, which enforces the send budget) and does not use the staging-run budget when sign-up is closed. Upstream durable per-IP/per-email OTP limits remain required.

## Cloudflare Email Sending & DNS setup

1. In the Cloudflare Dashboard, open **Compute > Email Service > Email Sending** and click **Onboard Domain** for your sending domain (e.g. `biermancollective.com` or a dedicated subdomain such as `mail.biermancollective.com`).
2. Cloudflare Email Sending isolates its bounce MX, SPF, and DKIM records on `cf-bounce.<domain>` and `cf-bounce._domainkey.<domain>`, leaving existing apex MX records intact. It adds `_dmarc.<domain>` only if no DMARC record exists.
3. Configure `send_email: [{ "name": "EMAIL" }]` and set `AUTH_EMAIL_FROM` to an address on the onboarded domain.
4. Deploy `openmemory-auth-email` first, then deploy `openmemory-api` with the `AUTH_EMAIL` service binding.

Local verification:

```sh
node_modules/.bin/vitest run apps/auth-email/test --maxWorkers=1 --no-file-parallelism --no-cache
node_modules/.bin/tsc -p apps/auth-email/tsconfig.json
python3 apps/auth-email/test/budget_sql_test.py
```
