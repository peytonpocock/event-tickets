import type { D1Database } from "@cloudflare/workers-types";

export interface Env {
  DB: D1Database;
  ADMIN_EMAIL?: string;
  ADMIN_PASSWORD?: string;
  SESSION_SECRET?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_CONNECT_WEBHOOK_SECRET?: string; // for events from companies' connected accounts
  PAYMENTS_MODE?: string; // "stripe" (default) or "demo"
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  EMAIL_REPLY_TO?: string;
  RESEND_WEBHOOK_SECRET?: string; // signing secret of the Resend webhook for received mail
  FORWARD_EMAILS_TO?: string; // where mail received by the domain is forwarded (comma-separated)
  PUBLIC_URL?: string;
  BRAND_NAME?: string;
}

export function getEnv(locals: unknown): Env {
  const env = (locals as any)?.runtime?.env as Env | undefined;
  if (!env || !env.DB) throw new Error("Database binding DB is missing");
  return env;
}

export function paymentsMode(env: Env): "stripe" | "demo" | "off" {
  if ((env.PAYMENTS_MODE || "").toLowerCase() === "demo") return "demo";
  if (env.STRIPE_SECRET_KEY) return "stripe";
  return "off";
}

export function brand(env: Env) {
  return env.BRAND_NAME || "Tickets";
}

import type { Org } from "./org";
/** How a company takes payments: pretend (demo), through Stripe, or not yet set up. */
export function paymentRoute(env: Env, org: Org | null): { mode: "stripe" | "demo" | "off"; account: string | null; reason?: string } {
  const m = paymentsMode(env);
  if (m === "demo") return { mode: "demo", account: null };
  if (m === "off") return { mode: "off", account: null, reason: "Stripe isn't connected on the platform yet." };
  if (org?.stripe_account_id) {
    return org.stripe_charges_enabled
      ? { mode: "stripe", account: org.stripe_account_id }
      : { mode: "off", account: null, reason: "This company's Stripe account hasn't finished setting up." };
  }
  // The main company uses the platform's own Stripe account. Other companies connect their own.
  if (!org || org.id === 1) return { mode: "stripe", account: null };
  return { mode: "off", account: null, reason: "This company hasn't connected Stripe yet." };
}
