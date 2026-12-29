import type { APIRoute } from "astro";
import { getEnv } from "../../../lib/env";
import { verifyWebhook } from "../../../lib/stripe";
import { getOrderByPublic, markPaid } from "../../../lib/orders";
import { nowIso } from "../../../lib/util";

export const prerender = false;

/**
 * Stripe webhook. In Stripe: Developers > Webhooks > Add endpoint, URL
 * https://YOUR-SITE/tickets/api/stripe/webhook, events: checkout.session.completed,
 * checkout.session.async_payment_succeeded, checkout.session.expired, charge.refunded.
 */
/** The Stripe checkout in the event is the one this order created, on the same account, for the same money. */
function sessionMatches(order: any, obj: any, event: any) {
  if (!order.stripe_session_id || obj.id !== order.stripe_session_id) return false;
  if ((order.stripe_account_id || null) !== (event.account || null)) return false;
  if (obj.amount_total != null && Number(obj.amount_total) !== Number(order.total_pence)) return false;
  return true;
}

export const POST: APIRoute = async ({ request, locals }) => {
  const env = getEnv(locals);
  const payload = await request.text();
  const event = await verifyWebhook(env, payload, request.headers.get("stripe-signature"));
  if (!event) return new Response("Bad signature", { status: 400 });
  const obj = event.data?.object || {};
  try {
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded": {
        if (obj.payment_status !== "paid") break;
        const order = await getOrderByPublic(env.DB, obj.client_reference_id || obj.metadata?.order || "");
        // Only the exact checkout we created for this order, on the right Stripe account, for the full amount.
        if (!order || !sessionMatches(order, obj, event)) {
          if (order) console.warn("webhook: checkout doesn't match order", order.public_id, obj.id);
          break;
        }
        await markPaid(env, order, obj.payment_intent || null, request);
        break;
      }
      case "checkout.session.expired": {
        const order = await getOrderByPublic(env.DB, obj.client_reference_id || obj.metadata?.order || "");
        if (order && order.status === "pending" && sessionMatches(order, obj, event)) {
          await env.DB.prepare("UPDATE orders SET status = 'expired' WHERE id = ? AND status = 'pending'").bind(order.id).run();
        }
        break;
      }
      case "account.updated": {
        // A company finished (or changed) its Stripe Connect setup.
        if (obj.id) await env.DB.prepare("UPDATE organizations SET stripe_charges_enabled = ? WHERE stripe_account_id = ?").bind(obj.charges_enabled ? 1 : 0, obj.id).run();
        break;
      }
      case "charge.refunded": {
        // Refunds made in the Stripe dashboard: void the tickets too.
        const pi = obj.payment_intent;
        if (pi && obj.refunded) {
          const order = await env.DB.prepare("SELECT id, stripe_account_id FROM orders WHERE stripe_payment_intent = ?").bind(pi).first<{ id: number; stripe_account_id: string | null }>();
          if (order && (order.stripe_account_id || null) === (event.account || null)) await env.DB.batch([
            env.DB.prepare("UPDATE orders SET status = 'refunded', refunded_at = COALESCE(refunded_at, ?) WHERE id = ?").bind(nowIso(), order.id),
            env.DB.prepare("UPDATE tickets SET status = 'void', updated_at = ? WHERE order_id = ? AND status = 'valid'").bind(nowIso(), order.id),
          ]);
        }
        break;
      }
    }
  } catch (e) {
    console.error("webhook error", e);
    return new Response("Error", { status: 500 });
  }
  return new Response("ok");
};
