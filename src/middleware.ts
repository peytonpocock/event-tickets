import { defineMiddleware } from "astro:middleware";
import { getStaff, currentOrgId, setCurrentOrg } from "./lib/auth";
import { getOrg } from "./lib/org";
import { BASE, url } from "./lib/util";
import { expireStale } from "./lib/orders";

export const onRequest = defineMiddleware(async (ctx, next) => {
  let path = ctx.url.pathname;
  if (BASE && path.startsWith(BASE)) path = path.slice(BASE.length) || "/";
  const env = (ctx.locals as any).runtime?.env;
  if (!env?.DB) return next();

  // Tidy up lapsed holds now and then (there are no scheduled jobs on Webflow Cloud).
  if (Math.random() < 0.05) await expireStale(env.DB).catch(() => {});

  if (path.startsWith("/admin") && !path.startsWith("/admin/login")) {
    const staff = await getStaff(env, ctx.cookies);
    if (!staff) return ctx.redirect(url(`/admin/login?next=${encodeURIComponent(ctx.url.pathname + ctx.url.search)}`));
    if (staff.role !== "admin") return ctx.redirect(url("/door"));
    let orgId = currentOrgId(staff, ctx.cookies);

    // Keep each company's data to itself. Platform admins jump to the company that owns the page.
    let owner: number | null = null;
    const ev = /^\/admin\/events\/(\d+)/.exec(path);
    const od = /^\/admin\/orders\/(\d+)/.exec(path);
    if (ev) owner = (await env.DB.prepare("SELECT org_id FROM events WHERE id = ?").bind(Number(ev[1])).first())?.org_id ?? null;
    if (od) owner = (await env.DB.prepare("SELECT e.org_id FROM orders o JOIN events e ON e.id = o.event_id WHERE o.id = ?").bind(Number(od[1])).first())?.org_id ?? null;
    if (owner != null && owner !== orgId) {
      if (staff.orgId != null) return new Response("Not found", { status: 404 });
      orgId = owner;
      setCurrentOrg(ctx.cookies, owner);
    }
    if (path.startsWith("/admin/companies") && staff.orgId != null) return new Response("Not found", { status: 404 });

    let org = await getOrg(env.DB, orgId);
    if (!org) { org = await getOrg(env.DB, 1); orgId = 1; }
    (ctx.locals as any).staff = staff;
    (ctx.locals as any).orgId = orgId;
    (ctx.locals as any).org = org;
  }
  const res = await next();
  try {
    // Basic hardening for every page: no framing by other sites, no MIME sniffing, no leaking full URLs.
    res.headers.set("X-Frame-Options", "SAMEORIGIN");
    res.headers.set("Content-Security-Policy", "frame-ancestors 'self'; base-uri 'self'; object-src 'none'");
    res.headers.set("X-Content-Type-Options", "nosniff");
    res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    res.headers.set("Permissions-Policy", "camera=(self), microphone=(), geolocation=()");
  } catch { /* immutable headers on some responses */ }
  if (path.startsWith("/admin") || path.startsWith("/door") || path.startsWith("/api/door")) {
    try {
      res.headers.set("Cache-Control", "no-store");
      res.headers.set("X-Robots-Tag", "noindex");
    } catch { /* immutable headers on some responses */ }
  }
  return res;
});
