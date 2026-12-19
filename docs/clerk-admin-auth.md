# Back-office sign-in: Clerk email code

The back office (`/admin.html`, `/crm`, `/partnerships`, `/checkin.html`) no longer
uses a shared password. Operators sign in with a one-time code emailed to them
(Clerk), and every admin call is checked server-side in Convex against an email
allowlist.

`/brand-interest` (the brand partner questionnaire) uses the same Clerk
sign-in with a different allowlist: brand partners that staff add on
`/partnerships`, plus everyone on `ADMIN_EMAILS`. The old shared
`BRAND_PASSWORD` is gone (2026-12-18). See "Brand partners" below.

## How it works

1. `/admin-auth.js` loads Clerk JS from the CDN at a pinned exact version
   (`@clerk/clerk-js@6.50.6`, `@clerk/ui@1.48.0`) and mounts Clerk's sign-in in
   the page's `#gate` panel. Email code is the only way in: no passwords, no
   social logins, and sign-up is invite-only (Clerk "Restricted" mode).
2. Every admin request sends the Clerk session JWT from the JWT template named
   `convex` as `Authorization: Bearer <jwt>`.
3. Convex verifies the JWT (`convex/auth.config.ts`, issuer
   `CLERK_JWT_ISSUER_DOMAIN`, audience `convex`) and `requireAdmin()` in
   `convex/auth.ts` checks the token's verified primary email against
   `ADMIN_EMAILS`. No identity is 401; signed in but not listed is 403. If
   `ADMIN_EMAILS` is unset, nobody gets in.
4. `GET /api/admin/whoami` lets a page confirm it before showing the office. A
   signed-in account that is not on the list sees "This account is not
   authorized" and a Sign out button.

## Brand partners (`/brand-interest`)

1. Staff open `/partnerships` > **Brand access** and add a partner by email
   (name and company optional). `POST /api/admin/brand-partners`
   `{op:"add"}` runs `requireAdmin`, then `convex/brandPartners.ts`:
   - creates the partner's Clerk user through the Clerk Backend API
     (`POST /v1/users`, `skip_password_requirement`), or reuses an existing one.
     This matters: the instance is Restricted, and a pending invitation is not
     an account, so an invited-only address gets "Couldn't find your account".
   - writes a `brandPartners` row (email trimmed + lowercased, clerkUserId,
     addedBy, addedAt).
   - optionally emails them the link (same Resend path and `emailSends` ledger
     as a CRM reply, kind `brand_access`). Without `RESEND_API_KEY`/`EMAIL_FROM`
     the add still succeeds and the panel says the email was not sent.
2. The partner opens `/brand-interest`, signs in with that address and the
   emailed code. The page uses the same `/admin-auth.js` loader with
   `whoamiPath: '/api/brand/whoami'`.
3. `requireBrandAccess()` (`convex/auth.ts`) guards `GET /api/brand/whoami` and
   `POST /api/brand-interest`: verified email on `ADMIN_EMAILS` or an active
   `brandPartners` row passes; no token 401; anyone else 403; a failed lookup
   is 403. Each submission stores `submittedBy` = the signed-in email (from the
   token, never the body). A partner token is 403 at every `/api/admin/*`
   route.
4. **Revoke** stamps `revokedAt`/`revokedBy` (the row stays as a record) and
   deletes the partner's Clerk user, unless the address is on `ADMIN_EMAILS`.
   The table is read on every request, so a revoked partner is refused at once
   even with a token still in hand. Re-adding the address reactivates the row
   and creates a fresh account.

`CLERK_SECRET_KEY` on Convex must belong to the same Clerk instance as
`CLERK_JWT_ISSUER_DOMAIN` (the add refuses a dev key against a production
issuer and the reverse).

### Seeding existing partners at cut-over

Nobody is granted automatically. `brandPartners:seedFromExisting` (internal,
deploy-key only) collects addresses from past questionnaire submissions and CRM
contacts tagged `brand-interest`, skipping admins and anyone who already has a
row (active or revoked). It is an action, not a mutation, because each grant
also needs a Clerk account.

    npx convex run brandPartners:seedFromExisting '{"dryRun":true}'    # list only (default)
    npx convex run brandPartners:seedFromExisting '{"dryRun":false}'   # grant + create accounts

No notification email is sent by the seed.

## Clerk application

- App **Mix and Greet**: `app_3Ncu01yr8NDWBXVvvwYColmsCF1`
- Development instance: `ins_3NctzyHQNEbKNd6wzuPzw7kxIZl`
  (Frontend API `https://topical-anchovy-4588.clerk.accounts.dev`)
- JWT template `convex` (aud `convex`, carries `email`, `email_verified`)
- Invited: `scetch@academix.la`, `lawrenceberment@gmail.com`

To add an admin: invite the address in Clerk (Users > Invitations, or
`clerk api /invitations -d '{"email_address":"x@y.z","ignore_existing":true}'`)
**and** add it to `ADMIN_EMAILS` on the Convex deployment. Either alone is not
enough.

## Environment

| Variable | Where | Value |
|---|---|---|
| `CLERK_JWT_ISSUER_DOMAIN` | Convex | Clerk Frontend API URL (dev above; prod `https://clerk.<custom domain>`) |
| `ADMIN_EMAILS` | Convex | `scetch@academix.la,lawrenceberment@gmail.com` (comma-separated, case-insensitive) |
| `CLERK_SECRET_KEY` | Convex | Secret key of the SAME Clerk instance as the issuer (prod `sk_live_...`). Creates/deletes brand partner accounts. Unset = staff cannot add partners (the questionnaire gate still works for existing rows and admins). |
| `BRAND_PASSWORD` | Convex | **retired 2026-12-18**: delete after cut-over |
| `ADMIN_PASSWORD` | Convex | **retired**: delete after cut-over |

The publishable key is not an env var: it is in `/admin-auth.js`
(`CLERK_PUBLISHABLE_KEY`) because the site has no build step. Swap it for the
production `pk_live_...` key at cut-over.

`CLERK_JWT_ISSUER_DOMAIN` must be set on a deployment **before** pushing
functions to it; a push with it unset fails.

## Production cut-over

Production Clerk instances need a domain you own; `mixandgreet.netlify.app` is
not usable. Use `mixandgreet.com` (Clerk's Frontend API lands on
`clerk.mixandgreet.com`, plus the email DNS records Clerk lists).

1. Create the production instance for the app on `mixandgreet.com`, add the DNS
   records, and repeat the dev settings: email code only, password off, social
   off, Restricted sign-up, JWT template `convex`. Invite both admins there.
2. Set on Convex prod (`good-labrador-980`): `CLERK_JWT_ISSUER_DOMAIN=https://clerk.mixandgreet.com`
   and `ADMIN_EMAILS=scetch@academix.la,lawrenceberment@gmail.com`.
3. Put the `pk_live_...` key in `/admin-auth.js`.
4. Deploy backend (`scripts/deploy.sh`) and frontend (merge to `main`) together:
   the old pages send the old header and the new backend refuses it.
5. Delete `ADMIN_PASSWORD` from Convex prod. The `adminSessions` table is no
   longer used; drop it from `convex/schema.ts` once it is empty.

### Brand partner cut-over (branch `feat/clerk-brand-partners`)

Admin pages are already live on Clerk production. This moves `/brand-interest`
off `BRAND_PASSWORD`:

1. Set `CLERK_SECRET_KEY` (production `sk_live_...` for `clerk.mixandgreet.com`)
   on Convex prod `good-labrador-980`. It must exist before the first add.
2. Deploy the backend from this branch (`scripts/deploy.sh`) and merge the
   branch to `main` (Netlify deploys the pages) back to back: the old page
   posts to `/api/brand/gate`, which the new backend no longer has, and the new
   page calls `/api/brand/whoami`, which the old backend does not have.
3. Dry-run the seed (above), decide who gets access, then add them from
   `/partnerships` (or run the seed with `dryRun:false`).
4. Smoke test: signed out `/brand-interest` shows the sign-in; an added partner
   signs in and sees the form; an unlisted account sees "not authorized".
5. Delete `BRAND_PASSWORD` from Convex prod. `brandSessions` and
   `adminLoginAttempts` are retired; drop them from `convex/schema.ts` once
   empty.

## Scripts

`scripts/backfill-social-cards.mjs`, `scripts/verify-rsvp.mjs` and
`scripts/e2e-invite-flow.mjs` call admin routes. They sign in through
`scripts/admin-bearer.mjs`: set `ADMIN_JWT`, or `CLERK_SECRET_KEY` plus
`ADMIN_TOKEN_EMAIL` (an allowlisted Clerk user) and it mints a token through the
Clerk Backend API. `scripts/e2e-invite-flow.sh` reads the dev keys from
`.env.local` (`clerk env pull --app app_3Ncu01yr8NDWBXVvvwYColmsCF1 --instance dev`)
and expects the Clerk test users `mg-admin+clerk_test@example.com` and
`mg-outsider+clerk_test@example.com` to exist. Its step 27 adds, uses, revokes
and deletes the brand partner `mg-partner+clerk_test@example.com` on the dev
instance.
