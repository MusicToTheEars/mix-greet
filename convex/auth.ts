// Who may do what on this deployment.
//
// Two gates, deliberately different:
//
//   Back office (admin.html, crm.html, checkin.html, partnerships.html):
//   Clerk sign-in by emailed code. The pages send the Clerk session JWT
//   (template "convex") as `Authorization: Bearer ...`, Convex verifies it
//   against convex/auth.config.ts, and requireAdmin() below then checks the
//   signed-in email against ADMIN_EMAILS. Being signed in to Clerk is not
//   enough on its own: the allowlist is the authorisation, Clerk is only the
//   identity.
//
//   /brand-interest: a shared BRAND_PASSWORD, unchanged. That questionnaire is
//   emailed to outside brand partners who have no account here, so there is no
//   identity to check. Its token only opens POST /api/brand-interest and is
//   worthless at every /api/admin/* route.

// Constant-time string comparison to avoid leaking the password via timing.
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

// The brand questionnaire's shared secret. No default fallback: if
// BRAND_PASSWORD is unset, access is denied.
export function checkBrandPassword(password: string): boolean {
  const expected = process.env.BRAND_PASSWORD;
  if (!expected) return false;
  return timingSafeEqual(password, expected);
}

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

// The one admin gate. Works in any ctx that has `auth` (httpAction, query,
// mutation, action). 401 = no valid Clerk token; 403 = signed in, but the
// account's verified email is not on ADMIN_EMAILS.
export async function requireAdmin(ctx: {
  auth: { getUserIdentity: () => Promise<any> };
}): Promise<AdminCheck> {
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
  if (!adminEmails().has(email)) {
    return { ok: false, status: 403, error: "This account is not authorized" };
  }
  return { ok: true, email };
}
