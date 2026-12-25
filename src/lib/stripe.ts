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

async function call<T = any>(env: Env, method: "GET" | "POST", path: string, body?: Record<string, unknown>, idem?: string, account?: string | null): Promise<T> {
  if (!env.STRIPE_SECRET_KEY) throw new Error("STRIPE_SECRET_KEY is not set");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
    "Stripe-Version": "2024-06-20",
  };
  if (body) headers["Content-Type"] = "application/x-www-form-urlencoded";
  if (idem) headers["Idempotency-Key"] = idem;
  if (account) headers["Stripe-Account"] = account; // Connect: act on the company's own Stripe account
  const res = await fetch(API + path, { method, headers, body: body ? encode(body) : undefined });
  const data = (await res.json()) as any;
  if (!res.ok) throw new Error(`Stripe ${res.status}: ${data?.error?.message || "request failed"}`);
  return data as T;
}

export interface LineItem { name: string; description?: string; unitAmount: number; quantity: number; }

export async function createCheckoutSession(env: Env, p: {
  orderPublicId: string; email: string; lines: LineItem[]; successUrl: string; cancelUrl: string; expiresAt: number;
  currency?: string; account?: string | null; applicationFee?: number; statementName?: string;
}) {
  const line_items: Record<string, unknown> = {};
  p.lines.forEach((l, i) => {
    line_items[i] = {
      quantity: l.quantity,
      price_data: { currency: p.currency || "gbp", unit_amount: l.unitAmount, product_data: { name: l.name, description: l.description } },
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
    payment_intent_data: {
      metadata: { order: p.orderPublicId },
      application_fee_amount: p.account && p.applicationFee ? p.applicationFee : undefined,
    },
  }, `checkout-${p.orderPublicId}`, p.account);
}

export const getCheckoutSession = (env: Env, id: string, account?: string | null) =>
  call<{ id: string; payment_status: string; status: string; payment_intent: string | null; client_reference_id: string | null }>(
    env, "GET", `/checkout/sessions/${encodeURIComponent(id)}`, undefined, undefined, account,
  );

export const expireCheckoutSession = (env: Env, id: string, account?: string | null) =>
  call(env, "POST", `/checkout/sessions/${encodeURIComponent(id)}/expire`, {}, undefined, account);

export const refundPayment = (env: Env, paymentIntent: string, orderPublicId: string, amount?: number, account?: string | null) =>
  call<{ id: string; status: string }>(env, "POST", "/refunds", {
    payment_intent: paymentIntent, amount, metadata: { order: orderPublicId },
    refund_application_fee: account ? "true" : undefined,
  }, `refund-${orderPublicId}-${amount ?? "full"}`, account);

// ---------- Stripe Connect: each company gets paid directly into its own Stripe account ----------
export const createConnectAccount = (env: Env, email: string | null, name: string) =>
  call<{ id: string }>(env, "POST", "/accounts", {
    type: "standard", email: email || undefined, business_profile: { name }, metadata: { platform: "event-tickets" },
  });
export const createAccountLink = (env: Env, account: string, refreshUrl: string, returnUrl: string) =>
  call<{ url: string }>(env, "POST", "/account_links", { account, refresh_url: refreshUrl, return_url: returnUrl, type: "account_onboarding" });
export const getAccount = (env: Env, account: string) =>
  call<{ id: string; charges_enabled: boolean; payouts_enabled: boolean; details_submitted: boolean; business_profile?: { name?: string } }>(
    env, "GET", `/accounts/${encodeURIComponent(account)}`,
  );

async function hmacHex(key: string, data: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Checks the Stripe-Signature header. Returns the parsed event or null. */
export async function verifyWebhook(env: Env, payload: string, header: string | null, toleranceSec = 300) {
  const secrets = [env.STRIPE_WEBHOOK_SECRET, env.STRIPE_CONNECT_WEBHOOK_SECRET].filter(Boolean) as string[];
  for (const secret of secrets) {
    const ev = await verifyWith(secret, payload, header, toleranceSec);
    if (ev) return ev;
  }
  return null;
}
async function verifyWith(secret: string, payload: string, header: string | null, toleranceSec: number) {
  if (!header) return null;
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=", 2) as [string, string]));
  const t = Number(parts.t);
  const sigs = header.split(",").filter((s) => s.startsWith("v1=")).map((s) => s.slice(3));
  if (!t || !sigs.length) return null;
  if (Math.abs(Date.now() / 1000 - t) > toleranceSec) return null;
  const expected = await hmacHex(secret, `${t}.${payload}`);
  if (!sigs.some((s) => s.length === expected.length && [...s].every((ch, i) => ch === expected[i]))) return null;
  try { return JSON.parse(payload); } catch { return null; }
}
