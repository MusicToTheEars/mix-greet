// A Clerk session JWT (template "convex") for scripts that call /api/admin/*
// and POST /api/events. The back office has no shared password any more, so a
// script signs in as a real Clerk user whose email is on ADMIN_EMAILS.
//
//   ADMIN_JWT=<jwt>                            use this token as-is, or
//   CLERK_SECRET_KEY=sk_... ADMIN_TOKEN_EMAIL=you@example.com
//                                              mint one through the Clerk Backend API
//
// The user must already exist in the Clerk instance (invite-only sign-up), and
// the Convex deployment still checks the email against ADMIN_EMAILS.
//
// Run directly to print a token:  node scripts/admin-bearer.mjs
// Never commit the secret key; read it from .env.local or 1Password at run time.

const API = "https://api.clerk.com/v1";

async function bapi(path, init = {}) {
  const r = await fetch(API + path, {
    ...init,
    headers: {
      authorization: `Bearer ${process.env.CLERK_SECRET_KEY}`,
      "content-type": "application/json",
      ...(init.headers || {}),
    },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Clerk ${path}: ${r.status} ${JSON.stringify(body.errors || body)}`);
  return body;
}

export async function adminBearer({ email = process.env.ADMIN_TOKEN_EMAIL, ttlSeconds = 3600 } = {}) {
  if (process.env.ADMIN_JWT) return process.env.ADMIN_JWT;
  if (!process.env.CLERK_SECRET_KEY || !email) {
    throw new Error("set ADMIN_JWT, or CLERK_SECRET_KEY and ADMIN_TOKEN_EMAIL");
  }
  const users = await bapi(`/users?email_address=${encodeURIComponent(email)}`);
  const user = Array.isArray(users) ? users[0] : null;
  if (!user) throw new Error(`no Clerk user with email ${email}`);
  const session = await bapi("/sessions", {
    method: "POST",
    body: JSON.stringify({ user_id: user.id }),
  });
  const tok = await bapi(`/sessions/${session.id}/tokens/convex`, {
    method: "POST",
    body: JSON.stringify({ expires_in_seconds: ttlSeconds }),
  });
  return tok.jwt;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  adminBearer()
    .then((t) => process.stdout.write(t + "\n"))
    .catch((e) => {
      console.error(String(e.message || e));
      process.exit(1);
    });
}
