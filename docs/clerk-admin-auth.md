# Back-office sign-in: Clerk email code

The back office (`/admin.html`, `/crm`, `/partnerships`, `/checkin.html`) no longer
uses a shared password. Operators sign in with a one-time code emailed to them
(Clerk), and every admin call is checked server-side in Convex against an email
allowlist.

`/brand-interest` is **not** part of this. It is a questionnaire emailed to
outside brand partners who have no account here, so it keeps its own shared
`BRAND_PASSWORD`. That password's token only opens `POST /api/brand-interest`
and is refused by every `/api/admin/*` route.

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
| `BRAND_PASSWORD` | Convex | unchanged, still guards `/brand-interest` |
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

## Scripts

`scripts/backfill-social-cards.mjs`, `scripts/verify-rsvp.mjs` and
`scripts/e2e-invite-flow.mjs` call admin routes. They sign in through
`scripts/admin-bearer.mjs`: set `ADMIN_JWT`, or `CLERK_SECRET_KEY` plus
`ADMIN_TOKEN_EMAIL` (an allowlisted Clerk user) and it mints a token through the
Clerk Backend API. `scripts/e2e-invite-flow.sh` reads the dev keys from
`.env.local` (`clerk env pull --app app_3Ncu01yr8NDWBXVvvwYColmsCF1 --instance dev`)
and expects the Clerk test users `mg-admin+clerk_test@example.com` and
`mg-outsider+clerk_test@example.com` to exist.
