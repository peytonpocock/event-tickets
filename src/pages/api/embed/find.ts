import type { APIRoute } from "astro";
import { getEnv } from "../../../lib/env";
import { resendTicketsTo } from "../../../lib/orders";
import { readForm, json, EMAIL_RE } from "../../../lib/util";

export const prerender = false;

/**
 * "Already got a ticket?" from an event's own website. Emails the tickets to that address and
 * always gives the same answer, so nobody can use it to check whether someone else has a ticket.
 */
export const POST: APIRoute = async ({ request, locals }) => {
  const env = getEnv(locals);
  let f: Record<string, string> = {};
  try { f = await readForm(request); } catch { return json({ ok: false, error: "Couldn't read that, try again." }, 400); }
  if (f.website) return json({ ok: true });
  const email = (f.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return json({ ok: false, error: "That email doesn't look right." }, 400);
  const ev = f.event ? await env.DB.prepare("SELECT id FROM events WHERE slug = ? AND status = 'published'").bind(f.event).first<{ id: number }>() : null;
  await resendTicketsTo(env, email, request, ev?.id ?? null);
  return json({ ok: true });
};
