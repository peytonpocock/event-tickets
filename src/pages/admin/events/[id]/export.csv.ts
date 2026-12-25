import type { APIRoute } from "astro";
import { getEnv } from "../../../../lib/env";
import { csv } from "../../../../lib/admin";
import { penceToPounds } from "../../../../lib/util";

export const prerender = false;
export const GET: APIRoute = async ({ params, locals, url: u }) => {
  const env = getEnv(locals);
  const id = Number(params.id);
  const ev = await env.DB.prepare("SELECT slug FROM events WHERE id = ?").bind(id).first<{ slug: string }>();
  if (!ev) return new Response("Not found", { status: 404 });
  const type = u.searchParams.get("type") || "tickets";
  let rows: any[][] = [];
  if (type === "orders") {
    const { results } = await env.DB.prepare(
      `SELECT o.*, (SELECT SUM(quantity) FROM order_items WHERE order_id = o.id) AS qty, (SELECT code FROM promo_codes WHERE id = o.promo_code_id) AS promo
       FROM orders o WHERE o.event_id = ? AND o.status IN ('paid','comp','refunded','cancelled') ORDER BY o.id`).bind(id).all<any>();
    const qlabels = [...new Set(results.flatMap((o) => { try { return Object.keys(JSON.parse(o.answers || "{}")); } catch { return []; } }))];
    rows = [["order", "status", "source", "name", "email", "phone", "tickets", "subtotal", "discount", "booking_fee", "total", "platform_fee", "promo", "created", "paid", "refunded", "stripe_payment", "note", ...qlabels],
      ...results.map((o) => {
        let a: Record<string, string> = {};
        try { a = JSON.parse(o.answers || "{}"); } catch {}
        return [o.public_id, o.status, o.source, o.name, o.email, o.phone, o.qty, penceToPounds(o.subtotal_pence), penceToPounds(o.discount_pence), penceToPounds(o.fee_pence), penceToPounds(o.total_pence), penceToPounds(o.platform_fee_pence), o.promo, o.created_at, o.paid_at, o.refunded_at, o.stripe_payment_intent, o.note, ...qlabels.map((l) => a[l] ?? "")];
      })];
  } else if (type === "waitlist") {
    const { results } = await env.DB.prepare("SELECT * FROM waitlist WHERE event_id = ? ORDER BY id").bind(id).all<any>();
    rows = [["name", "email", "joined", "emailed"], ...results.map((w) => [w.name, w.email, w.created_at, w.notified_at])];
  } else {
    const { results } = await env.DB.prepare(
      `SELECT k.code, k.status, k.checked_in_at, k.checked_in_by, k.holder_name, t.name AS type, p.name AS tier, o.name, o.email, o.public_id, o.source
       FROM tickets k JOIN orders o ON o.id = k.order_id JOIN ticket_types t ON t.id = k.ticket_type_id LEFT JOIN price_tiers p ON p.id = k.tier_id
       WHERE k.event_id = ? ORDER BY o.name COLLATE NOCASE`).bind(id).all<any>();
    rows = [["code", "status", "type", "release", "ticket_holder", "buyer", "email", "order", "source", "checked_in_at", "checked_in_by"],
      ...results.map((r) => [r.code, r.status, r.type, r.tier, r.holder_name, r.name, r.email, r.public_id, r.source, r.checked_in_at, r.checked_in_by])];
  }
  return new Response("\ufeff" + csv(rows), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${ev.slug}-${type}.csv"` },
  });
};
