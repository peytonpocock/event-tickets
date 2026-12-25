import type { APIRoute } from "astro";
import { getEnv, paymentsMode } from "../../../lib/env";
import { getOrderByPublic, markPaid } from "../../../lib/orders";
import { getCheckoutSession } from "../../../lib/stripe";
import { json } from "../../../lib/util";

export const prerender = false;
/** Polled by the order page while it waits for Stripe to confirm payment. */
export const GET: APIRoute = async ({ params, locals, request }) => {
  const env = getEnv(locals);
  let order = await getOrderByPublic(env.DB, params.id!);
  if (!order) return json({ status: "missing" }, 404);
  if (order.status === "pending" && order.stripe_session_id && paymentsMode(env) === "stripe") {
    // Belt and braces in case the webhook is slow or misconfigured.
    try {
      const s = await getCheckoutSession(env, order.stripe_session_id, order.stripe_account_id);
      if (s.payment_status === "paid") {
        await markPaid(env, order, s.payment_intent, request);
        order = (await getOrderByPublic(env.DB, params.id!))!;
      }
    } catch (e) { console.error(e); }
  }
  return json({ status: order.status });
};
