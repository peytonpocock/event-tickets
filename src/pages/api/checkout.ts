import type { APIRoute } from "astro";
import { getEnv, paymentRoute } from "../../lib/env";
import { getStaff } from "../../lib/auth";
import { loadEvent } from "../../lib/inventory";
import { createOrder, orderItems } from "../../lib/orders";
import { mayShop } from "../../lib/queue";
import { createCheckoutSession } from "../../lib/stripe";
import { getOrg, orgUrl } from "../../lib/org";
import { parseQuestions, readAnswers } from "../../lib/questions";
import { url, absUrl, readForm, json, EMAIL_RE, PHONE_RE } from "../../lib/util";
import { embedReturnUrl, withOrder } from "../../lib/embed";

export const prerender = false;

export const POST: APIRoute = async ({ request, locals, cookies, redirect: redirect_ }) => {
  const env = getEnv(locals);
  // An event's own website (for example the Jam Packed landing page) posts here with
  // Accept: application/json and gets { redirect } or { error } back instead of a redirect.
  const wantsJson = (request.headers.get("accept") || "").includes("application/json");
  const redirect = (to: string, status = 303) => (wantsJson ? json({ ok: true, redirect: to }) : redirect_(to, status as 303));
  let f: Record<string, string>;
  try { f = await readForm(request); } catch { return wantsJson ? json({ ok: false, error: "Couldn't read that, try again." }, 400) : new Response("Bad request", { status: 400 }); }
  const ev = await loadEvent(env.DB, { slug: f.event || "" });
  if (!ev) return wantsJson ? json({ ok: false, error: "Event not found" }, 404) : new Response("Event not found", { status: 404 });
  const returnUrl = wantsJson ? embedReturnUrl(ev, f.return) : null;
  const codes = (f.codes || "").split(",").map((c) => c.trim()).filter(Boolean).slice(0, 5);
  const codeQs = codes.length ? `&code=${encodeURIComponent(codes.join(","))}` : "";
  const back = (msg: string) => wantsJson ? json({ ok: false, error: msg }, 400) : redirect_(url(`/e/${ev.slug}?error=${encodeURIComponent(msg)}${codeQs}#tickets`), 303);

  if (f.website) return back("Something went wrong, try again.");
  const isPreview = ev.status !== "published";
  if (isPreview && !(await getStaff(env, cookies))) return wantsJson ? json({ ok: false, error: "Tickets aren't on sale yet." }, 404) : new Response("Event not found", { status: 404 });
  if (!isPreview && !(await mayShop(env.DB, ev, cookies))) return redirect(url(`/e/${ev.slug}/queue`), 303);

  const name = (f.name || "").trim().slice(0, 80);
  const email = (f.email || "").trim().toLowerCase();
  const phone = ev.phone_mode === "hidden" ? null : (f.phone || "").trim() || null;
  if (!name) return back("Add your name.");
  if (!EMAIL_RE.test(email)) return back("That email doesn't look right.");
  if (ev.phone_mode === "required" && !phone) return back("Add a phone number.");
  if (phone && !PHONE_RE.test(phone)) return back("That phone number doesn't look right.");
  if (ev.require_terms && !f.terms) return back("Please accept the terms to continue.");
  const ans = readAnswers(parseQuestions(ev.questions), f);
  if ("error" in ans) return back(ans.error);

  const request_: Record<number, number> = {};
  const holderNames: Record<number, string[]> = {};
  for (const [k, v] of Object.entries(f)) {
    const m = /^qty_(\d+)$/.exec(k);
    if (m && Number(v) > 0) request_[Number(m[1])] = Math.floor(Number(v));
    const h = /^holder_(\d+)_(\d+)$/.exec(k);
    if (h && v.trim()) (holderNames[Number(h[1])] ||= [])[Number(h[2])] = v.trim().slice(0, 80);
  }

  // some ticket types need a name for every ticket
  const { results: needNames } = await env.DB.prepare("SELECT id, name FROM ticket_types WHERE event_id = ? AND names_required = 1").bind(ev.id).all<{ id: number; name: string }>();
  for (const t of needNames) {
    const qty = request_[t.id] || 0;
    if (qty > 0 && (holderNames[t.id] || []).filter(Boolean).length < qty) return back(`Add a name for every ${t.name} ticket.`);
  }

  const org = await getOrg(env.DB, ev.org_id);
  const route = paymentRoute(env, org);
  const result = await createOrder(
    env,
    isPreview ? { ...ev, status: "published", on_sale_at: null } : ev,
    { name, email, phone, request: request_, promoCode: f.promo, codes, answers: ans.answers, holderNames },
  );
  if ("error" in result) return back(result.error);
  const { order } = result;
  if (returnUrl) await env.DB.prepare("UPDATE orders SET return_url = ? WHERE id = ?").bind(returnUrl, order.id).run();

  if (order.status === "paid" || order.status === "comp") return redirect(returnUrl ? withOrder(returnUrl, order.public_id, "paid") : url(`/o/${order.public_id}`), 303);

  if (route.mode === "demo") return redirect(url(`/pay/demo/${order.public_id}`), 303);
  if (route.mode === "off") {
    await env.DB.prepare("UPDATE orders SET status = 'cancelled', note = ? WHERE id = ?").bind(route.reason || "Payments not configured", order.id).run();
    return back("Online payments aren't switched on yet. Please try again later.");
  }

  try {
    const items = await orderItems(env.DB, order.id);
    const lines = items.map((it: any) => ({
      name: `${ev.name}: ${it.type_name}`,
      description: it.tier_name ? `${it.tier_name}${order.discount_pence ? ", promo applied" : ""}` : undefined,
      unitAmount: it.unit_price_pence,
      quantity: it.quantity,
    })).filter((l) => l.unitAmount > 0);
    if (order.fee_pence > 0) lines.push({ name: "Booking fee", description: undefined, unitAmount: order.fee_pence, quantity: 1 });
    const paidTickets = items.filter((it: any) => it.unit_price_pence > 0).reduce((a: number, it: any) => a + it.quantity, 0);
    const platformFee = route.account && org
      ? Math.min(order.total_pence, Math.round((order.total_pence * (org.platform_fee_percent || 0)) / 100) + (org.platform_fee_fixed_pence || 0) * paidTickets)
      : 0;
    const site = (p: string) => orgUrl(org, absUrl(env, request, "/"), p);
    const session = await createCheckoutSession(env, {
      orderPublicId: order.public_id,
      email,
      lines,
      currency: ev.currency || org?.currency || "gbp",
      account: route.account,
      applicationFee: platformFee,
      successUrl: returnUrl ? withOrder(returnUrl, order.public_id, "paid") : site(`/o/${order.public_id}?paid=1`),
      cancelUrl: returnUrl ? withOrder(returnUrl, order.public_id, "cancelled") : site(`/o/${order.public_id}?cancelled=1`),
      expiresAt: Date.now() + 31 * 60_000, // Stripe's minimum is 30 minutes
    });
    await env.DB.prepare("UPDATE orders SET stripe_session_id = ?, stripe_account_id = ?, platform_fee_pence = ? WHERE id = ?")
      .bind(session.id, route.account, platformFee, order.id).run();
    return redirect(session.url, 303);
  } catch (e) {
    console.error("stripe session failed", e);
    await env.DB.prepare("UPDATE orders SET status = 'cancelled', note = ? WHERE id = ?").bind(String(e).slice(0, 200), order.id).run();
    return back("We couldn't start the payment. Please try again in a moment.");
  }
};
