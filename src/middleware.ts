import { defineMiddleware } from "astro:middleware";
import { getStaff } from "./lib/auth";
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
    (ctx.locals as any).staff = staff;
  }
  const res = await next();
  if (path.startsWith("/admin") || path.startsWith("/door") || path.startsWith("/api/door")) {
    try {
      res.headers.set("Cache-Control", "no-store");
      res.headers.set("X-Robots-Tag", "noindex");
    } catch { /* immutable headers on some responses */ }
  }
  return res;
});
