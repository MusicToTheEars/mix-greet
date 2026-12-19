// Brand partners: who may open /brand-interest.
//
// Staff add a partner by email on /partnerships. Adding does two things, and
// both are required:
//
//   1. A brandPartners row. requireBrandAccess() (convex/auth.ts) accepts a
//      signed-in Clerk account whose verified email is an ACTIVE row here, or
//      is on ADMIN_EMAILS.
//   2. A Clerk user for that address, created through the Clerk Backend API.
//      The Clerk instance is "Restricted" (no self sign-up), and in a
//      restricted instance a pending invitation is NOT an account: the sign-in
//      form answers "Couldn't find your account" until it is accepted. Creating
//      the user directly means the partner can sign in with an emailed code the
//      moment staff press Add.
//
// Revoking stamps the row and deletes that Clerk user, unless the address is
// also on ADMIN_EMAILS (an admin who was also listed as a partner keeps their
// back-office account). The server check reads the row on every request, so a
// revoked partner is refused at once even if they still hold a token.
//
// CLERK_SECRET_KEY (Convex env) must belong to the same Clerk instance as
// CLERK_JWT_ISSUER_DOMAIN, or accounts land in an instance this deployment does
// not trust. clerkKey() refuses the obvious mismatch (dev key, prod issuer).

import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { ConvexError, v } from "convex/values";
import { adminEmails, requireAdmin } from "./auth";
import { renderCampaign } from "./emails/campaign";

// Every failure a staff member should read is a ConvexError: a production
// deployment redacts a plain Error's message to "Server Error".

export function normalizeEmail(raw: unknown): string {
  return String(raw ?? "").trim().toLowerCase().slice(0, 200);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// --- Clerk Backend API ---------------------------------------------------------

const CLERK_API = "https://api.clerk.com/v1";

function clerkKey(): string {
  const key = String(process.env.CLERK_SECRET_KEY ?? "").trim();
  if (!key) {
    throw new ConvexError(
      "CLERK_SECRET_KEY is not set on this deployment, so partner sign-in accounts cannot be created",
    );
  }
  // A development key against a production issuer (or the reverse) would
  // create the account in an instance whose tokens this deployment rejects.
  const issuer = String(process.env.CLERK_JWT_ISSUER_DOMAIN ?? "");
  const devIssuer = /\.clerk\.accounts\.dev\/?$/.test(issuer);
  if (issuer && devIssuer !== key.startsWith("sk_test_")) {
    throw new ConvexError(
      "CLERK_SECRET_KEY and CLERK_JWT_ISSUER_DOMAIN point at different Clerk instances (one is development, one is production)",
    );
  }
  return key;
}

async function clerk(path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const r = await fetch(CLERK_API + path, {
    ...init,
    headers: {
      authorization: `Bearer ${clerkKey()}`,
      "content-type": "application/json",
      ...((init.headers as Record<string, string>) || {}),
    },
  });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}

function clerkError(what: string, res: { status: number; body: any }): ConvexError<string> {
  const first = Array.isArray(res.body?.errors) ? res.body.errors[0] : null;
  const detail = first?.long_message || first?.message || `HTTP ${res.status}`;
  return new ConvexError(`Clerk could not ${what}: ${detail}`);
}

async function findClerkUser(email: string): Promise<string | null> {
  const res = await clerk(`/users?email_address=${encodeURIComponent(email)}&limit=1`);
  if (res.status !== 200) throw clerkError("look up the account", res);
  const user = Array.isArray(res.body) ? res.body[0] : null;
  return user?.id ?? null;
}

// The Clerk user for this address: the existing one if there is one (an admin,
// a partner added before, someone already invited), otherwise a new one with no
// password. Email code is the only first factor on this instance, so the new
// account signs in by code and nothing else.
async function ensureClerkUser(
  email: string,
  name?: string,
): Promise<{ id: string; created: boolean }> {
  const existing = await findClerkUser(email);
  if (existing) return { id: existing, created: false };

  const [first, ...rest] = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  const res = await clerk("/users", {
    method: "POST",
    body: JSON.stringify({
      email_address: [email],
      skip_password_requirement: true,
      ...(first ? { first_name: first.slice(0, 100) } : {}),
      ...(rest.length ? { last_name: rest.join(" ").slice(0, 100) } : {}),
      public_metadata: { mgRole: "brand_partner" },
    }),
  });
  if (res.status === 200 || res.status === 201) return { id: res.body.id, created: true };
  // Lost a race with another create: use the account that won.
  const codes = (res.body?.errors || []).map((e: any) => e?.code);
  if (codes.includes("form_identifier_exists")) {
    const again = await findClerkUser(email);
    if (again) return { id: again, created: false };
  }
  throw clerkError("create the sign-in account", res);
}

async function deleteClerkUser(id: string): Promise<boolean> {
  const res = await clerk(`/users/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (res.status === 200 || res.status === 404) return res.status === 200;
  throw clerkError("delete the sign-in account", res);
}

// --- The table -------------------------------------------------------------------

export const isActive = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const e = normalizeEmail(email);
    if (!e) return false;
    const row = await ctx.db
      .query("brandPartners")
      .withIndex("by_email", (q) => q.eq("email", e))
      .first();
    return !!row && !row.revokedAt;
  },
});

// Active first, newest first. A list measured in dozens, so no pagination.
export const list = internalQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query("brandPartners").collect();
    return rows.sort((a, b) => {
      const ar = a.revokedAt ? 1 : 0;
      const br = b.revokedAt ? 1 : 0;
      if (ar !== br) return ar - br;
      return (b.revokedAt ?? b.addedAt) - (a.revokedAt ?? a.addedAt);
    });
  },
});

export const upsertActive = internalMutation({
  args: {
    email: v.string(),
    name: v.optional(v.string()),
    company: v.optional(v.string()),
    clerkUserId: v.string(),
    addedBy: v.string(),
  },
  handler: async (ctx, a) => {
    const email = normalizeEmail(a.email);
    const now = Date.now();
    const row = await ctx.db
      .query("brandPartners")
      .withIndex("by_email", (q) => q.eq("email", email))
      .first();
    if (row) {
      const wasActive = !row.revokedAt;
      await ctx.db.patch(row._id, {
        name: a.name || row.name,
        company: a.company || row.company,
        clerkUserId: a.clerkUserId,
        revokedAt: undefined,
        revokedBy: undefined,
        // A re-grant is a new grant: who did it and when is what matters now.
        ...(wasActive ? {} : { addedBy: a.addedBy, addedAt: now }),
      });
      return { id: row._id, status: wasActive ? "already_active" : "reactivated" } as const;
    }
    const id = await ctx.db.insert("brandPartners", {
      email,
      name: a.name || undefined,
      company: a.company || undefined,
      clerkUserId: a.clerkUserId,
      addedBy: a.addedBy,
      addedAt: now,
    });
    return { id, status: "added" } as const;
  },
});

export const markRevoked = internalMutation({
  args: { email: v.string(), by: v.string() },
  handler: async (ctx, a) => {
    const email = normalizeEmail(a.email);
    const row = await ctx.db
      .query("brandPartners")
      .withIndex("by_email", (q) => q.eq("email", email))
      .first();
    if (!row) throw new ConvexError("no brand partner with that email");
    if (row.revokedAt) return { clerkUserId: null, alreadyRevoked: true };
    await ctx.db.patch(row._id, { revokedAt: Date.now(), revokedBy: a.by, clerkUserId: undefined });
    return { clerkUserId: row.clerkUserId ?? null, alreadyRevoked: false };
  },
});

// --- Staff actions (called from POST /api/admin/brand-partners) -----------------

type AddResult = {
  ok: true;
  email: string;
  status: "added" | "reactivated" | "already_active";
  account: "created" | "existing";
  notified: string;
};

export const add = internalAction({
  args: {
    email: v.string(),
    name: v.optional(v.string()),
    company: v.optional(v.string()),
    notify: v.optional(v.boolean()),
  },
  handler: async (ctx, a): Promise<AddResult> => {
    // The route already checked; this is the second lock on the same door, so
    // the action is never a way round the allowlist if it is ever wired to
    // another caller.
    const admin = await requireAdmin(ctx);
    if (!admin.ok) throw new ConvexError(admin.error);

    const email = normalizeEmail(a.email);
    if (!EMAIL_RE.test(email)) throw new ConvexError("that email address does not look right");
    const name = String(a.name ?? "").trim().slice(0, 120) || undefined;
    const company = String(a.company ?? "").trim().slice(0, 160) || undefined;

    const user = await ensureClerkUser(email, name);
    const { status } = await ctx.runMutation(internal.brandPartners.upsertActive, {
      email,
      name,
      company,
      clerkUserId: user.id,
      addedBy: admin.email,
    });

    let notified = "not requested";
    if (a.notify && status !== "already_active") {
      notified = await ctx.runAction(internal.brandPartners.sendAccessEmail, { email, name });
    }
    return {
      ok: true,
      email,
      status,
      account: user.created ? "created" : "existing",
      notified,
    };
  },
});

export const revoke = internalAction({
  args: { email: v.string() },
  handler: async (
    ctx,
    a,
  ): Promise<{ ok: true; email: string; account: "deleted" | "kept_admin" | "none" }> => {
    const admin = await requireAdmin(ctx);
    if (!admin.ok) throw new ConvexError(admin.error);
    const email = normalizeEmail(a.email);

    const { clerkUserId } = await ctx.runMutation(internal.brandPartners.markRevoked, {
      email,
      by: admin.email,
    });
    // The row is revoked first, so access is gone even if Clerk is unreachable
    // below. An admin keeps their account: deleting it would lock them out of
    // the back office.
    if (adminEmails().has(email)) return { ok: true, email, account: "kept_admin" };
    if (!clerkUserId) return { ok: true, email, account: "none" };
    await deleteClerkUser(clerkUserId);
    return { ok: true, email, account: "deleted" };
  },
});

// The heads-up email, through the same Resend path and ledger as a CRM reply.
// Optional and never fatal: the partner is already added when this runs, and a
// missing RESEND_API_KEY must not turn a granted access into an error.
export const sendAccessEmail = internalAction({
  args: { email: v.string(), name: v.optional(v.string()) },
  handler: async (ctx, { email, name }): Promise<string> => {
    const siteOrigin = (process.env.SITE_ORIGIN || "https://mixandgreet.com").replace(/\/+$/, "");
    const subject = "Your Mix & Greet partnership questionnaire";
    const body = [
      "Your Academix contact has given you access to the Mix & Greet Brand Activation & Partnership Interest questionnaire.",
      `Open ${siteOrigin}/brand-interest and sign in with this email address (${email}). We will email you a one-time code. There is no password to remember.`,
      "It takes about five minutes. Reply to this email with any questions.",
    ].join("\n\n");
    if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) {
      return "not sent (email is not configured on this deployment)";
    }
    const { html, text } = renderCampaign({ subject, body, name, siteOrigin, showUnsub: false });
    try {
      const r: any = await ctx.runMutation(internal.campaigns.sendOneOff, {
        toEmail: email,
        subject,
        html,
        text,
        kind: "brand_access",
        dedupeKey: `brand_access:${email}:${Date.now()}`,
      });
      return r?.skipped ? `not sent (${r.skipped})` : "sent";
    } catch (err: any) {
      // Staff read this line: the sentence only, no "Uncaught Error" or stack.
      const msg = String(err?.message || err)
        .replace(/^[\s\S]*?Uncaught \w*Error: /, "")
        .split(/\s+at\s/)[0]
        .trim();
      return `not sent (${msg || "the email service refused it"})`;
    }
  },
});

// --- Cut-over seed ---------------------------------------------------------------
//
// People who already reached the questionnaire under the old shared password,
// and brand leads already in the CRM. NOT granted automatically: run
//   npx convex run brandPartners:seedFromExisting '{"dryRun":true}'
// to see the list, and only with dryRun:false to grant it. Internal, so only a
// holder of the deployment's admin key (the CLI, the dashboard) can call it.
// Addresses that already have a row (active OR revoked) and admins are skipped:
// a revoked partner stays revoked.

export const seedCandidates = internalQuery({
  args: {},
  handler: async (ctx) => {
    const existing = new Set(
      (await ctx.db.query("brandPartners").collect()).map((r) => r.email),
    );
    const admins = adminEmails();
    const found = new Map<string, { email: string; name?: string; company?: string; sources: string[] }>();
    const note = (raw: unknown, source: string, name?: string, company?: string) => {
      const email = normalizeEmail(raw);
      if (!EMAIL_RE.test(email) || existing.has(email) || admins.has(email)) return;
      const cur = found.get(email) ?? { email, sources: [] };
      cur.name = cur.name || name || undefined;
      cur.company = cur.company || company || undefined;
      if (!cur.sources.includes(source)) cur.sources.push(source);
      found.set(email, cur);
    };

    for (const s of await ctx.db.query("brandInterests").collect()) {
      note(s.email, "questionnaire", s.contact, s.company);
      if (s.submittedBy) note(s.submittedBy, "questionnaire", undefined, s.company);
    }
    for (const c of await ctx.db.query("contacts").collect()) {
      if ((c.tags ?? []).includes("brand-interest")) {
        note(c.email, "crm:brand-interest", c.name, c.company);
      }
    }
    return [...found.values()].sort((a, b) => a.email.localeCompare(b.email));
  },
});

export const seedFromExisting = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (
    ctx,
    { dryRun },
  ): Promise<{
    dryRun: boolean;
    wouldAdd: number;
    candidates: Array<{ email: string; sources: string[] }>;
    added?: string[];
    failed?: Array<{ email: string; error: string }>;
  }> => {
    const candidates: any[] = await ctx.runQuery(internal.brandPartners.seedCandidates, {});
    const summary = candidates.map((c) => ({ email: c.email, sources: c.sources }));
    // Dry run unless explicitly told otherwise: granting access is the one
    // thing this must never do by accident.
    if (dryRun !== false) {
      return { dryRun: true, wouldAdd: candidates.length, candidates: summary };
    }
    const added: string[] = [];
    const failed: Array<{ email: string; error: string }> = [];
    for (const c of candidates) {
      try {
        const user = await ensureClerkUser(c.email, c.name);
        await ctx.runMutation(internal.brandPartners.upsertActive, {
          email: c.email,
          name: c.name,
          company: c.company,
          clerkUserId: user.id,
          addedBy: "seed",
        });
        added.push(c.email);
      } catch (err: any) {
        failed.push({ email: c.email, error: String(err?.message || err) });
      }
    }
    return { dryRun: false, wouldAdd: candidates.length, candidates: summary, added, failed };
  },
});
