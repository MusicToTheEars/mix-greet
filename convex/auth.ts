// Who may do what on this deployment.
//
// One identity provider, two allowlists:
//
//   Back office (admin.html, crm.html, checkin.html, partnerships.html):
//   Clerk sign-in by emailed code. The pages send the Clerk session JWT
//   (template "convex") as `Authorization: Bearer ...`, Convex verifies it
//   against convex/auth.config.ts, and requireAdmin() below then checks the
//   signed-in email against ADMIN_EMAILS. Being signed in to Clerk is not
//   enough on its own: the allowlist is the authorisation, Clerk is only the
//   identity.
//
//   /brand-interest: the same Clerk sign-in, but the allowlist is the
//   brandPartners table (staff add partners on /partnerships) plus everyone on
//   ADMIN_EMAILS. requireBrandAccess() below. A partner's token opens the
//   questionnaire routes only; every /api/admin/* route still runs
//   requireAdmin() and refuses it with 403.

import { internal } from "./_generated/api";

// ADMIN_EMAILS: comma-separated, case-insensitive, whitespace trimmed.
// Documented default: "scetch@academix.la,lawrenceberment@gmail.com".
// Unset or empty means nobody is an admin (fail closed).
export function adminEmails(): Set<string> {
  return new Set(
    String(process.env.ADMIN_EMAILS ?? "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}

export type AdminCheck =
  | { ok: true; email: string }
  | { ok: false; status: 401 | 403; error: string };

type AuthCtx = { auth: { getUserIdentity: () => Promise<any> } };

// The signed-in caller's verified primary email, or why there is none.
// 401 = no valid Clerk token; 403 = a token, but no verified email on it.
async function verifiedEmail(ctx: AuthCtx): Promise<AdminCheck> {
  // An expired, forged or wrong-audience token makes getUserIdentity() throw;
  // that is a 401 like no token at all, not a 500.
  let identity: any = null;
  try {
    identity = await ctx.auth.getUserIdentity();
  } catch {
    identity = null;
  }
  if (!identity) return { ok: false, status: 401, error: "unauthorized" };
  const email = String(identity.email ?? "").trim().toLowerCase();
  // The "convex" JWT template carries the PRIMARY email address and whether it
  // is verified. An unverified primary address never passes, even if listed.
  const verified = identity.emailVerified === true || identity.emailVerified === "true";
  if (!email || !verified) {
    return { ok: false, status: 403, error: "This account is not authorized" };
  }
  return { ok: true, email };
}

// The one admin gate. Works in any ctx that has `auth` (httpAction, query,
// mutation, action). 401 = no valid Clerk token; 403 = signed in, but the
// account's verified email is not on ADMIN_EMAILS.
export async function requireAdmin(ctx: AuthCtx): Promise<AdminCheck> {
  const who = await verifiedEmail(ctx);
  if (!who.ok) return who;
  if (!adminEmails().has(who.email)) {
    return { ok: false, status: 403, error: "This account is not authorized" };
  }
  return who;
}

export type BrandCheck =
  | { ok: true; email: string; role: "admin" | "partner" }
  | { ok: false; status: 401 | 403; error: string };

// The /brand-interest gate. Same Clerk identity as requireAdmin(); passes when
// the verified email is on ADMIN_EMAILS or is an ACTIVE (not revoked)
// brandPartners row. Anything else is 403, no token is 401, and a lookup that
// fails is a 403 rather than a pass (fail closed). Needs runQuery, so it is for
// httpAction and action contexts.
export async function requireBrandAccess(
  ctx: AuthCtx & { runQuery: (ref: any, args: any) => Promise<any> },
): Promise<BrandCheck> {
  const who = await verifiedEmail(ctx);
  if (!who.ok) return who;
  if (adminEmails().has(who.email)) return { ok: true, email: who.email, role: "admin" };
  let active = false;
  try {
    active = (await ctx.runQuery(internal.brandPartners.isActive, { email: who.email })) === true;
  } catch {
    active = false;
  }
  if (!active) return { ok: false, status: 403, error: "This account is not authorized" };
  return { ok: true, email: who.email, role: "partner" };
}
