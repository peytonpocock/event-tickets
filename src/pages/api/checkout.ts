import type { APIRoute } from "astro";
import { getEnv, paymentsMode } from "../../lib/env";
import { getStaff } from "../../lib/auth";
import { loadEvent } from "../../lib/inventory";
import { createOrder, orderItems } from "../../lib/orders";
import { mayShop } from "../../lib/queue";
import { createCheckoutSession } from "../../lib/stripe";
import { url, absUrl, readForm, EMAIL_RE, PHONE_RE } from "../../lib/util";

export const prerender = false;

export const POST: APIRoute = async ({ request, locals, cookies, redirect }) => {
  const env = getEnv(locals);
  const f = await readForm(request);
  const ev = await loadEvent(env.DB, { slug: f.event || "" });
  if (!ev) return new Response("Event not found", { status: 404 });
  const back = (msg: string) => redirect(url(`/e/${ev.slug}?error=${encodeURIComponent(msg)}#tickets`), 303);

  if (f.website) return back("Something went wrong, try again.");
  const isPreview = ev.status !== "published";
  if (isPreview && !(await getStaff(env, cookies))) return new Response("Event not found", { status: 404 });
  if (!isPreview && !(await mayShop(env.DB, ev, cookies))) return redirect(url(`/e/${ev.slug}/queue`), 303);

  const name = (f.name || "").trim().slice(0, 80);
  const email = (f.email || "").trim().toLowerCase();
  const phone = (f.phone || "").trim() || null;
  if (!name) return back("Add your name.");
  if (!EMAIL_RE.test(email)) return back("That email doesn't look right.");
  if (phone && !PHONE_RE.test(phone)) return back("That phone number doesn't look right.");

  const request_: Record<number, number> = {};
  for (const [k, v] of Object.entries(f)) {
    const m = /^qty_(\d+)$/.exec(k);
    if (m && Number(v) > 0) request_[Number(m[1])] = Math.floor(Number(v));
  }

  const mode = paymentsMode(env);
  const result = await createOrder(
    env,
    isPreview ? { ...ev, status: "published", on_sale_at: null } : ev,
    { name, email, phone, request: request_, promoCode: f.promo },
  );
  if ("error" in result) return back(result.error);
  const { order } = result;
  if (order.status === "paid" || order.status === "comp") return redirect(url(`/o/${order.public_id}`), 303);

  if (mode === "demo") return redirect(url(`/pay/demo/${order.public_id}`), 303);
  if (mode === "off") {
    await env.DB.prepare("UPDATE orders SET status = 'cancelled', note = 'Payments not configured' WHERE id = ?").bind(order.id).run();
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
    const session = await createCheckoutSession(env, {
      orderPublicId: order.public_id,
      email,
      lines,
      successUrl: absUrl(env, request, `/o/${order.public_id}?paid=1`),
      cancelUrl: absUrl(env, request, `/o/${order.public_id}?cancelled=1`),
      expiresAt: Date.now() + 31 * 60_000, // Stripe's minimum is 30 minutes
    });
    await env.DB.prepare("UPDATE orders SET stripe_session_id = ? WHERE id = ?").bind(session.id, order.id).run();
    return redirect(session.url, 303);
  } catch (e) {
    console.error("stripe session failed", e);
    await env.DB.prepare("UPDATE orders SET status = 'cancelled', note = ? WHERE id = ?").bind(String(e).slice(0, 200), order.id).run();
    return back("We couldn't start the payment. Please try again in a moment.");
  }
};
