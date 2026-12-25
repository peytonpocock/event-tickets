import type { APIRoute } from "astro";
import { getEnv } from "../../lib/env";
import { loadEvent } from "../../lib/inventory";
import { url, readForm, EMAIL_RE } from "../../lib/util";

export const prerender = false;
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const env = getEnv(locals);
  const f = await readForm(request);
  const ev = await loadEvent(env.DB, { slug: f.event || "" });
  if (!ev || !ev.waitlist_enabled) return new Response("Not found", { status: 404 });
  const email = (f.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return redirect(url(`/e/${ev.slug}?error=${encodeURIComponent("That email doesn't look right.")}`), 303);
  await env.DB.prepare("INSERT INTO waitlist (event_id, email, name) VALUES (?, ?, ?) ON CONFLICT(event_id, email) DO NOTHING")
    .bind(ev.id, email, (f.name || "").trim().slice(0, 80) || null).run();
  return redirect(url(`/e/${ev.slug}?waitlist=1`), 303);
};
