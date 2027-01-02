import type { APIRoute } from "astro";
import { getEnv } from "../../../lib/env";
import { forwardReceived, verifyResendWebhook } from "../../../lib/inbound";

export const prerender = false;

/**
 * Resend webhook for received mail. In Resend: Webhooks > Add endpoint,
 * URL https://YOUR-SITE/tickets/api/resend/inbound, event: email.received.
 * Put its signing secret in RESEND_WEBHOOK_SECRET and the address to forward to in FORWARD_EMAILS_TO.
 */
export const POST: APIRoute = async ({ request, locals }) => {
  const env = getEnv(locals);
  const payload = await request.text();
  const event = await verifyResendWebhook(env.RESEND_WEBHOOK_SECRET, payload, request.headers);
  if (!event) return new Response("Bad signature", { status: 400 });
  if (event.type !== "email.received") return new Response("ignored");
  try {
    return new Response(await forwardReceived(env, event.data));
  } catch (e) {
    console.error("inbound:", String(e));
    return new Response("Forward failed", { status: 500 }); // Resend retries
  }
};
