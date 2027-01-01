import type { APIRoute } from "astro";
import { getEnv, paymentsMode } from "../../../../lib/env";
import { loadEvent } from "../../../../lib/inventory";
import { getOrderByPublic, markPaid, orderTickets } from "../../../../lib/orders";
import { getCheckoutSession, expireCheckoutSession } from "../../../../lib/stripe";
import { leaveQueue } from "../../../../lib/queue";
import { absUrl, json } from "../../../../lib/util";

export const prerender = false;

/**
 * An order's tickets for an event's own website. The order id is the same unguessable id that
 * the order page and the ticket email already use, so this shows nothing those don't.
 */
export const GET: APIRoute = async ({ params, locals, request, cookies }) => {
  const env = getEnv(locals);
  let order = await getOrderByPublic(env.DB, params.id!);
  if (!order) return json({ status: "missing" }, 404);
  if (order.status === "pending" && order.stripe_session_id && paymentsMode(env) === "stripe") {
    try {
      const s = await getCheckoutSession(env, order.stripe_session_id, order.stripe_account_id);
      if (s.payment_status === "paid") {
        await markPaid(env, order, s.payment_intent, request);
        order = (await getOrderByPublic(env.DB, params.id!))!;
      }
    } catch (e) { console.error(e); }
  }
  const ev = await loadEvent(env.DB, { id: order.event_id });
  const done = order.status === "paid" || order.status === "comp";
  if (done && ev?.queue_enabled) await leaveQueue(env.DB, ev, cookies); // free the place in line for the next person
  const tickets = done
    ? (await orderTickets(env.DB, order.id)).filter((t: any) => !t.transferred_at).map((t: any) => ({
        code: t.code,
        type: t.type_name,
        holder: t.holder_name,
        admits: t.admits,
        status: t.status,
        checkedInAt: t.checked_in_at,
        qr: absUrl(env, request, `/api/qr/${t.code}.png`),
        url: absUrl(env, request, `/t/${t.code}`),
      }))
    : [];
  return json({
    status: order.status,
    event: ev?.slug,
    name: (order.name || "").split(" ")[0],
    holdExpiresAt: order.status === "pending" ? order.hold_expires_at : null,
    orderUrl: absUrl(env, request, `/o/${order.public_id}`),
    tickets,
  });
};

/** The buyer backed out of paying: release the held tickets straight away. */
export const POST: APIRoute = async ({ params, locals, request }) => {
  const env = getEnv(locals);
  const order = await getOrderByPublic(env.DB, params.id!);
  if (!order) return json({ status: "missing" }, 404);
  let body: any = {};
  try { body = await request.json(); } catch {}
  if (body?.action !== "cancel" || order.status !== "pending") return json({ status: order.status });
  await env.DB.prepare("UPDATE orders SET status = 'cancelled', note = 'Buyer left the payment page' WHERE id = ? AND status = 'pending'").bind(order.id).run();
  if (order.stripe_session_id && paymentsMode(env) === "stripe") {
    try { await expireCheckoutSession(env, order.stripe_session_id, order.stripe_account_id); } catch {}
  }
  return json({ status: "cancelled" });
};
