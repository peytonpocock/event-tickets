import type { D1Database } from "@cloudflare/workers-types";

export interface Env {
  DB: D1Database;
  ADMIN_EMAIL?: string;
  ADMIN_PASSWORD?: string;
  SESSION_SECRET?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  PAYMENTS_MODE?: string; // "stripe" (default) or "demo"
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  EMAIL_REPLY_TO?: string;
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
