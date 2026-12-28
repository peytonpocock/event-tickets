import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "./env";

export interface Org {
  id: number; slug: string; name: string; brand_name: string | null; logo_url: string | null;
  accent_color: string | null; bg_color: string | null; panel_color: string | null; text_color: string | null;
  font_family: string | null; font_css_url: string | null; theme?: string | null; body_font?: string | null;
  support_email: string | null; website_url: string | null; public_url: string | null; footer_text: string | null;
  terms_url: string | null; privacy_url: string | null; refund_policy: string | null; email_from: string | null;
  currency: string; hide_powered_by: number; stripe_account_id: string | null; stripe_charges_enabled: number;
  platform_fee_percent: number; platform_fee_fixed_pence: number; plan: string | null; active: number; created_at: string;
}

export const getOrg = async (db: D1Database, id: number) =>
  (await db.prepare("SELECT * FROM organizations WHERE id = ?").bind(id).first<Org>()) ?? null;

export const getOrgBySlug = async (db: D1Database, slug: string) =>
  (await db.prepare("SELECT * FROM organizations WHERE slug = ?").bind(slug).first<Org>()) ?? null;

/** The company whose ticket site this hostname is (via its public URL), if any. */
export async function orgForHost(db: D1Database, host: string) {
  const { results } = await db.prepare("SELECT * FROM organizations WHERE public_url IS NOT NULL AND active = 1").all<Org>();
  return results.find((o) => { try { return new URL(o.public_url!).host === host; } catch { return false; } }) ?? null;
}

export const orgBrand = (org: Org | null, env: Env) => org?.brand_name || org?.name || env.BRAND_NAME || "Tickets";

const HEX = /^#[0-9a-fA-F]{3,8}$/;
const safeColor = (c: string | null | undefined) => (c && HEX.test(c.trim()) ? c.trim() : null);
const safeFont = (f: string | null | undefined) => (f && /^[\w\s,"'-]{1,120}$/.test(f) ? f : null);

/** CSS variable overrides for a company's colours and font. */
export function themeCss(org: Org | null) {
  if (!org) return "";
  const v: string[] = [];
  const a = safeColor(org.accent_color), b = safeColor(org.bg_color), p = safeColor(org.panel_color), t = safeColor(org.text_color);
  if (a) v.push(`--accent:${a}`);
  if (b) v.push(`--bg:${b}`);
  if (p) v.push(`--panel:${p};--panel-2:color-mix(in srgb, ${p} 80%, white 8%);--line:color-mix(in srgb, ${p} 70%, white 18%)`);
  if (t) v.push(`--text:${t};--muted:color-mix(in srgb, ${t} 70%, transparent)`);
  const f = safeFont(org.font_family);
  return (v.length ? `:root:root{${v.join(";")}}` : "") + (f ? `body.themed, body{font-family:${f}}` : "");
}

/** Absolute URL for a company's buyer-facing pages. */
export function orgUrl(org: Org | null, fallback: string, path: string) {
  const base = org?.public_url ? org.public_url.replace(/\/$/, "") : fallback.replace(/\/$/, "");
  return base + (path.startsWith("/") ? path : "/" + path);
}
