import type { APIRoute } from "astro";
import { getEnv, paymentRoute } from "../../../lib/env";
import { getOrg } from "../../../lib/org";
import { loadEvent, eventAvailability, eventSaleState, LOW_STOCK } from "../../../lib/inventory";
import { parseQuestions } from "../../../lib/questions";
import { joinQueue, queueStatus } from "../../../lib/queue";
import { absUrl, json } from "../../../lib/util";

export const prerender = false;

/**
 * What an event's own website needs to sell tickets inline: is it on sale, the price, how many
 * can be bought. Drafts look exactly like a missing event, so nothing leaks before launch.
 */
export const GET: APIRoute = async ({ params, locals, request }) => {
  const env = getEnv(locals);
  const ev = await loadEvent(env.DB, { slug: params.slug! });
  if (!ev || ev.status !== "published") return json({ state: "unavailable" }, 404);
  const org = await getOrg(env.DB, ev.org_id);
  const sale = eventSaleState(ev);
  const { types } = await eventAvailability(env.DB, ev);
  const visible = types.filter((t) => !t.hidden && !t.access_code);
  const route = paymentRoute(env, org);
  const pageUrl = absUrl(env, request, `/e/${ev.slug}`);

  // Anything the inline form can't handle sends buyers to the full ticket page instead.
  const simple = visible.length >= 1 && !visible.some((t) => t.names_required) && parseQuestions(ev.questions).length === 0;
  let state: string = sale;
  if (sale === "on_sale") {
    if (!visible.some((t) => t.available > 0)) state = "sold_out";
    else if (route.mode === "off") state = "paused";
    else if (!simple) state = "external";
  }
  const remaining = visible.reduce((n, t) => n + Math.min(t.available, 9999), 0);
  return json({
    state,
    name: ev.name,
    pageUrl,
    findUrl: absUrl(env, request, `/find?event=${encodeURIComponent(ev.slug)}`),
    onSaleAt: ev.on_sale_at,
    currency: ev.currency || "gbp",
    phone: ev.phone_mode,
    terms: ev.require_terms ? ev.terms_text || "" : null,
    remaining: ev.show_remaining && remaining <= LOW_STOCK ? remaining : null,
    feePence: ev.booking_fee_pence || 0,
    feePercent: ev.booking_fee_percent || 0,
    demo: route.mode === "demo",
    queue: !!ev.queue_enabled,
    types: visible.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      price: t.current?.price_pence ?? null,
      tier: t.current?.name ?? null,
      available: Math.min(t.available, t.maxPerOrder),
      min: t.minPerOrder,
      max: t.maxPerOrder,
      state: t.state,
      admits: t.admits,
    })),
  }, 200, { "Cache-Control": "no-store" });
};

/**
 * Joins (or checks) the virtual queue from the event's own website. Uses the same queue cookie
 * as the ticket site, so a place in line is shared between the two. Call every few seconds while
 * waiting: places that stop checking in are dropped, just like on the queue page.
 */
export const POST: APIRoute = async ({ params, locals, cookies }) => {
  const env = getEnv(locals);
  const ev = await loadEvent(env.DB, { slug: params.slug! });
  if (!ev || ev.status !== "published") return json({ state: "closed" }, 404);
  if (!ev.queue_enabled) return json({ state: "admitted" });
  if (eventSaleState(ev) === "ended") return json({ state: "closed" });
  await joinQueue(env.DB, ev, cookies);
  return json(await queueStatus(env.DB, ev, cookies));
};
