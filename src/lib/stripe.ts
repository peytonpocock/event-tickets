import type { Env } from "./env";

const API = "https://api.stripe.com/v1";

/** Stripe wants nested form encoding: line_items[0][price_data][currency]=gbp */
function encode(obj: Record<string, unknown>, prefix = "", out: string[] = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") encode(v as Record<string, unknown>, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out.join("&");
}

async function call<T = any>(env: Env, method: "GET" | "POST", path: string, body?: Record<string, unknown>, idem?: string): Promise<T> {
  if (!env.STRIPE_SECRET_KEY) throw new Error("STRIPE_SECRET_KEY is not set");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
    "Stripe-Version": "2024-06-20",
  };
  if (body) headers["Content-Type"] = "application/x-www-form-urlencoded";
  if (idem) headers["Idempotency-Key"] = idem;
  const res = await fetch(API + path, { method, headers, body: body ? encode(body) : undefined });
  const data = (await res.json()) as any;
  if (!res.ok) throw new Error(`Stripe ${res.status}: ${data?.error?.message || "request failed"}`);
  return data as T;
}

export interface LineItem { name: string; description?: string; unitAmount: number; quantity: number; }

export async function createCheckoutSession(env: Env, p: {
  orderPublicId: string; email: string; lines: LineItem[]; successUrl: string; cancelUrl: string; expiresAt: number;
}) {
  const line_items: Record<string, unknown> = {};
  p.lines.forEach((l, i) => {
    line_items[i] = {
      quantity: l.quantity,
      price_data: { currency: "gbp", unit_amount: l.unitAmount, product_data: { name: l.name, description: l.description } },
    };
  });
  return call<{ id: string; url: string }>(env, "POST", "/checkout/sessions", {
    mode: "payment",
    customer_email: p.email,
    client_reference_id: p.orderPublicId,
    success_url: p.successUrl,
    cancel_url: p.cancelUrl,
    expires_at: Math.floor(p.expiresAt / 1000),
    line_items,
    metadata: { order: p.orderPublicId },
    payment_intent_data: { metadata: { order: p.orderPublicId } },
  }, `checkout-${p.orderPublicId}`);
}

export const getCheckoutSession = (env: Env, id: string) =>
  call<{ id: string; payment_status: string; status: string; payment_intent: string | null; client_reference_id: string | null }>(
    env, "GET", `/checkout/sessions/${encodeURIComponent(id)}`,
  );

export const expireCheckoutSession = (env: Env, id: string) =>
  call(env, "POST", `/checkout/sessions/${encodeURIComponent(id)}/expire`, {});

export const refundPayment = (env: Env, paymentIntent: string, orderPublicId: string, amount?: number) =>
  call<{ id: string; status: string }>(env, "POST", "/refunds", {
    payment_intent: paymentIntent, amount, metadata: { order: orderPublicId },
  }, `refund-${orderPublicId}-${amount ?? "full"}`);

async function hmacHex(key: string, data: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Checks the Stripe-Signature header. Returns the parsed event or null. */
export async function verifyWebhook(env: Env, payload: string, header: string | null, toleranceSec = 300) {
  if (!env.STRIPE_WEBHOOK_SECRET || !header) return null;
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=", 2) as [string, string]));
  const t = Number(parts.t);
  const sigs = header.split(",").filter((s) => s.startsWith("v1=")).map((s) => s.slice(3));
  if (!t || !sigs.length) return null;
  if (Math.abs(Date.now() / 1000 - t) > toleranceSec) return null;
  const expected = await hmacHex(env.STRIPE_WEBHOOK_SECRET, `${t}.${payload}`);
  if (!sigs.some((s) => s.length === expected.length && [...s].every((ch, i) => ch === expected[i]))) return null;
  try { return JSON.parse(payload); } catch { return null; }
}
