# Passwordless authentication rollout

Better Auth and its OAuth provider remain the customer identity and MCP authorization layers. Cloudflare Access is optional for internal tools; it is not a customer gate or customer-count limit. This change introduces no customer cap.

## Configuration and security

By default, OpenMemory runs in open multi-tenant mode (`OPENMEMORY_ALLOW_SIGN_UP` unset or `"true"`): users sign in with **GitHub OAuth** (when configured; optional Google OAuth too) or a verified **Passwordless Email OTP** delivered via the single `openmemory-api` Worker's `EMAIL` (`send_email`) binding, and receive an isolated Durable Object tenant workspace on the code-level `free` tier. There is no split `openmemory-auth-email` worker. To lock a private self-hosted deployment to invite-only access, set `OPENMEMORY_ALLOW_SIGN_UP="false"` and list normalized emails in `OPENMEMORY_AUTH_ALLOWED_EMAILS`. Social login buttons appear only when both provider values are configured; linking requires matching verified emails and is explicit.

Usage tiers (`free` and `pro`, defined in `@openmemory/core` `PLAN_LIMITS`) bound hosted storage, daily writes/recalls/exports (resetting at midnight UTC), rate limits, OAuth clients, workspace seats, Workers AI reranking, and async Queue/Workflow ingestion. Operators promote accounts via `OPENMEMORY_PRO_EMAILS` (comma-separated emails) or `workspace.plan = 'pro'` in D1, and configure `OPENMEMORY_SUPPORT_REPO` (`owner/repo`, default `andrew-bierman/openmemory`) so quota responses and the dashboard expose a prefilled GitHub issue link to request higher limits or Pro tier.

`EMAIL` is a Cloudflare Email Service (`send_email`) binding directly on the API Worker (`openmemory-api`), configured with `EMAIL_FROM` and `EMAIL_MODE` (`staging` or `production`). When `EMAIL_MODE=staging` or `EMAIL_RUN_ID` is explicitly set, `sendOtpEmail` atomically reserves one of 12 sends in `send_budget` (`AUTH_DB` migration `0008_send_budget.sql` or optional `SEND_BUDGET_DB`) before calling `EMAIL.send(...)`. Delivery is awaited with a 10-second deadline; missing/failed delivery denies login and invalidates the pending OTP. OTPs must never be logged.

Codes have six digits, five-minute expiry, HMAC-hashed storage and atomic D1 consumption. Send limits are 3/email and 10/IP per 15 minutes; verification limits 5/email and 30/IP per 5 minutes, plus five attempts per code. Counters are durable and atomic for HTTP and auth.api calls. Missing IP shares a conservative bucket; trust CF-Connecting-IP only behind Cloudflare's overwriting proxy.

With open sign-up, OTP sends are additionally bounded per UTC day: `OPENMEMORY_DAILY_OTP_EMAIL_CAP` (default 200) caps every send, and addresses that have no account yet also spend a reserved `signup_daily` share (`OPENMEMORY_DAILY_SIGNUP_OTP_EMAIL_CAP`, default 100, clamped so it never exceeds the total cap). The sign-up share is charged before the total bucket, so a refused sign-up attempt cannot spend the budget returning users need. Both buckets answer with the same generic `429`, so neither reveals whether an address exists.

Password registration/login/reset/change/set are disabled server-side, including the pathless auth.api.setPassword method. Unused OTP endpoints are absent. Cookie caching is disabled. Admission is checked for sessions, social profiles, OAuth issuance/refresh and each MCP token. Existing team membership/grant checks remain authoritative.

D1 schema changes live in Drizzle ORM (`apps/api/src/db/schema.ts`) with schema-only Drizzle Kit migrations (`apps/api/drizzle/`, zero seeding in migrations) applied to production only via CI migration gates. Migration 0007 adds OTP/throttle tables only. The migration deletes no user IDs, memberships, grants, sessions or credential records. Signing in does in one case: the first email-code sign-in for an address deletes, from every never-verified account on it (matched ignoring the case of A to Z only, which covers every address sign-in accepts), its sessions, OAuth tokens, consents, linked sign-in accounts and OAuth clients, because nothing proved that the owner of the address set them up. Its password cannot be restored by rolling back the release. Other password hashes remain stored but unusable after cutover; deleting them requires a separate approved migration. Email OTP is phishable and inherits mailbox security; passkeys may be added later.

## Safe existing-user migration

1. Inventory existing emails, verified-email state, linked providers, case-insensitive collisions and mailbox access. Preserve exact user IDs; resolve collisions or inaccessible mailboxes before rollout.
2. Back up D1 and prove restore in isolation. Prepare the additive migration and exact invitation list without applying production changes.
3. Configure real delivery in isolated staging and test OTP, failure/throttle paths, session revocation, MCP OAuth/PKCE refresh and old-token membership removal.
4. Before disabling any existing user's only working login, prove passwordless access for that user with their existing identity in an explicitly approved migration rehearsal. If every affected user cannot complete this proof, production cutover is blocked: leave the current production deployment running and design a transitional enrollment release separately. This candidate deliberately has no password fallback.
5. Obtain approval for the qualified code, additive schema and exact configuration. Preserve the auth secret; compare IDs, memberships and grants before/after. Never mark email verified merely because it is invited.
6. Retained credentials allow rollback to the recorded old release, except for accounts whose first email-code sign-in deleted them (see above); those cannot use their old password again. Re-enabling password login changes security posture and requires explicit approval. Do not drop the additive tables during rollback.

## App-auth-only staging and approvals

Invitation-only app authentication can protect data without Access after route/session/token qualification. Login, assets, OAuth discovery and dynamic client registration remain public. Rate controls do not make ingress private or establish a spending cap. Access remains an optional internal ingress choice, not a prerequisite for customer auth.

Remaining prerequisites: Cloudflare Email Sending domain onboarding (`biermancollective.com` or a dedicated subdomain) in the Cloudflare Dashboard, exact synthetic/production recipients and user/admission provisioning, and real OAuth grants where needed. Production cutover, credential deletion and teardown are separate actions.

## Evidence and limits

The local implementation was checked against installed Better Auth 1.6.14 source, not just current online documentation. Official references: [Email OTP](https://better-auth.com/docs/plugins/email-otp), [rate limits](https://better-auth.com/docs/concepts/rate-limit), [users/accounts](https://better-auth.com/docs/concepts/users-accounts), [session management](https://better-auth.com/docs/concepts/session-management), [security](https://better-auth.com/docs/reference/security), and [SSO](https://better-auth.com/docs/plugins/sso).

Local D1 tests exercise atomic consume, throttles, expiry, HTTP/direct API password denial and legacy identity preservation. Headless browser tests exercise the real code-entry page and OAuth callback using a synthetic mailbox, not real delivery or vendor evidence. Generic send bodies do not claim constant-time behavior. `sendOtpEmail` enforces an explicit 10-second delivery deadline and invalidates the pending OTP on failure or timeout so stalled email delivery fails closed.
