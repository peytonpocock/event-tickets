import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "./env";
import {
  type EventRow, type TypeView, type Allocation,
  eventAvailability, allocate, reservedCounts, loadTypes, fitsCaps, loadEvent, eventSaleState,
} from "./inventory";
import { nowIso, isoIn, randomCode, money, moneyExact, fmtDate, fmtTime, absUrl, esc } from "./util";
import { sendMail, layout } from "./email";
import * as stripe from "./stripe";
import { getOrg, orgUrl, type Org } from "./org";

export interface OrderRow {
  id: number; public_id: string; event_id: number; name: string; email: string; phone: string | null;
  status: string; source: string; subtotal_pence: number; discount_pence: number; fee_pence: number; total_pence: number;
  promo_code_id: number | null; stripe_session_id: string | null; stripe_payment_intent: string | null;
  hold_expires_at: string | null; note: string | null; created_at: string; paid_at: string | null;
  refunded_at: string | null; emailed_at: string | null;
  answers: string | null; platform_fee_pence: number; stripe_account_id: string | null; holder_names: string | null;
}
export interface PromoRow {
  id: number; event_id: number; code: string; percent_off: number | null; amount_off_pence: number | null;
  max_uses: number | null; starts_at: string | null; ends_at: string | null; active: number;
}

export async function promoUses(db: D1Database, promoId: number, excludeOrderId?: number) {
  const r = await db.prepare(
    `SELECT COALESCE(SUM(oi.quantity),0) AS q FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE o.promo_code_id = ? AND (o.status IN ('paid','comp') OR (o.status = 'pending' AND o.hold_expires_at > ?)) AND o.id <> ?`,
  ).bind(promoId, nowIso(), excludeOrderId ?? 0).first<{ q: number }>();
  return r?.q || 0;
}

export async function findPromo(db: D1Database, ev: EventRow, code: string): Promise<PromoRow | string> {
  const c = code.trim().toUpperCase();
  const p = await db.prepare("SELECT * FROM promo_codes WHERE event_id = ? AND code = ?").bind(ev.id, c).first<PromoRow>();
  const now = nowIso();
  if (!p || !p.active) return "That code isn't valid.";
  if (p.starts_at && now < p.starts_at) return "That code isn't active yet.";
  if (p.ends_at && now >= p.ends_at) return "That code has expired.";
  if (p.max_uses != null && (await promoUses(db, p.id)) >= p.max_uses) return "That code has been used up.";
  return p;
}

export interface Priced {
  allocations: Allocation[]; subtotal: number; discount: number; fee: number; total: number; ticketCount: number;
  lines: { label: string; quantity: number; unit: number; discountEach: number }[];
}

export function priceOrder(ev: EventRow, types: TypeView[], request: Record<number, number>, promo: PromoRow | null): Priced | string {
  const allocations: Allocation[] = [];
  let ticketCount = 0;
  for (const [idStr, qtyRaw] of Object.entries(request)) {
    const qty = Math.floor(Number(qtyRaw) || 0);
    if (qty <= 0) continue;
    const t = types.find((x) => x.id === Number(idStr) && !x.hidden && !x.locked);
    if (!t) return "One of those ticket types isn't available.";
    if (qty > t.maxPerOrder) return `You can buy up to ${t.maxPerOrder} ${t.name} tickets per order.`;
    if (qty < t.minPerOrder) return `${t.name} tickets are sold in orders of at least ${t.minPerOrder}.`;
    const a = allocate(t, qty);
    if (!a) return t.available > 0 ? `Only ${t.available} ${t.name} left.` : `${t.name} is sold out.`;
    allocations.push(...a);
    ticketCount += qty;
  }
  if (ticketCount === 0) return "Pick at least one ticket.";
  if (ticketCount > ev.max_per_order) return `You can buy up to ${ev.max_per_order} tickets per order.`;
  let subtotal = 0, discount = 0, fee = 0;
  const lines: Priced["lines"] = [];
  for (const a of allocations) {
    let off = 0;
    if (promo?.percent_off) off = Math.round((a.unitPrice * promo.percent_off) / 100);
    if (promo?.amount_off_pence) off = Math.max(off, promo.amount_off_pence);
    off = Math.min(off, a.unitPrice);
    subtotal += a.unitPrice * a.quantity;
    discount += off * a.quantity;
    const net = a.unitPrice - off;
    if (net > 0) fee += (ev.booking_fee_pence + Math.round((net * (ev.booking_fee_percent || 0)) / 100)) * a.quantity;
    lines.push({ label: `${a.typeName} (${a.tierName})`, quantity: a.quantity, unit: a.unitPrice, discountEach: off });
  }
  return { allocations, subtotal, discount, fee, total: subtotal - discount + fee, ticketCount, lines };
}

export async function createOrder(env: Env, ev: EventRow, input: {
  name: string; email: string; phone: string | null; request: Record<number, number>; promoCode?: string;
  codes?: string[]; answers?: Record<string, string> | null; holderNames?: Record<number, string[]> | null;
}): Promise<{ order: OrderRow; priced: Priced } | { error: string }> {
  const db = env.DB;
  if (eventSaleState(ev) !== "on_sale") return { error: "Tickets aren't on sale right now." };
  let promo: PromoRow | null = null;
  if (input.promoCode && input.promoCode.trim()) {
    const p = await findPromo(db, ev, input.promoCode);
    if (typeof p === "string") return { error: p };
    promo = p;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const { types } = await eventAvailability(db, ev, input.codes || []);
    const priced = priceOrder(ev, types, input.request, promo);
    if (typeof priced === "string") return { error: priced };
    const publicId = randomCode(12);
    const holdUntil = isoIn(Math.max(3, ev.hold_minutes) * 60_000);
    const stmts = [
      db.prepare(
        `INSERT INTO orders (public_id, event_id, name, email, phone, status, subtotal_pence, discount_pence, fee_pence, total_pence, promo_code_id, hold_expires_at, answers, holder_names)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(publicId, ev.id, input.name, input.email, input.phone, priced.subtotal, priced.discount, priced.fee, priced.total, promo?.id ?? null, holdUntil,
        input.answers && Object.keys(input.answers).length ? JSON.stringify(input.answers) : null,
        input.holderNames && Object.keys(input.holderNames).length ? JSON.stringify(input.holderNames) : null),
      ...priced.allocations.map((a, i) => db.prepare(
        `INSERT INTO order_items (order_id, ticket_type_id, tier_id, quantity, unit_price_pence)
         VALUES ((SELECT id FROM orders WHERE public_id = ?), ?, ?, ?, ?)`,
      ).bind(publicId, a.typeId, a.tierId, a.quantity, a.unitPrice - priced.lines[i].discountEach)),
    ];
    await db.batch(stmts);
    const order = (await db.prepare("SELECT * FROM orders WHERE public_id = ?").bind(publicId).first<OrderRow>())!;

    // Fairness check: only orders placed before (or as) ours count. If they overflow any cap,
    // ours lost the race for the last tickets, so it is withdrawn and we retry once.
    const { types: rawTypes, tiers } = await loadTypes(db, ev.id);
    const counts = await reservedCounts(db, ev.id, { upToOrderId: order.id });
    let ok = fitsCaps(ev, rawTypes, tiers, counts);
    if (ok && promo?.max_uses != null) ok = (await promoUses(db, promo.id, order.id)) + priced.ticketCount <= promo.max_uses;
    if (ok) {
      if (order.total_pence === 0) {
        await markPaid(env, order, null);
        return { order: (await getOrder(db, order.id))!, priced };
      }
      return { order, priced };
    }
    await db.prepare("UPDATE orders SET status = 'cancelled', note = 'Lost the race for the last tickets' WHERE id = ?").bind(order.id).run();
  }
  return { error: "Those tickets just sold out. Try a smaller number or another ticket type." };
}

export const getOrder = (db: D1Database, id: number) => db.prepare("SELECT * FROM orders WHERE id = ?").bind(id).first<OrderRow>();
export const getOrderByPublic = (db: D1Database, pid: string) => db.prepare("SELECT * FROM orders WHERE public_id = ?").bind(pid).first<OrderRow>();

export async function orderItems(db: D1Database, orderId: number) {
  return (await db.prepare(
    `SELECT oi.*, t.name AS type_name, p.name AS tier_name FROM order_items oi
     JOIN ticket_types t ON t.id = oi.ticket_type_id LEFT JOIN price_tiers p ON p.id = oi.tier_id
     WHERE oi.order_id = ? ORDER BY oi.id`,
  ).bind(orderId).all<any>()).results;
}
export async function orderTickets(db: D1Database, orderId: number) {
  return (await db.prepare(
    `SELECT k.*, t.name AS type_name, t.admits AS admits, p.name AS tier_name FROM tickets k
     JOIN ticket_types t ON t.id = k.ticket_type_id LEFT JOIN price_tiers p ON p.id = k.tier_id
     WHERE k.order_id = ? ORDER BY k.id`,
  ).bind(orderId).all<any>()).results;
}

async function issueTickets(db: D1Database, order: OrderRow) {
  const existing = await db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE order_id = ?").bind(order.id).first<{ n: number }>();
  if (existing && existing.n > 0) return;
  const items = await orderItems(db, order.id);
  let names: Record<string, string[]> = {};
  try { names = order.holder_names ? JSON.parse(order.holder_names) : {}; } catch {}
  const used: Record<string, number> = {};
  const stmts = [];
  for (const it of items) for (let i = 0; i < it.quantity; i++) {
    const k = String(it.ticket_type_id);
    const n = (names[k] || [])[used[k] = (used[k] ?? -1) + 1] || null;
    stmts.push(db.prepare("INSERT INTO tickets (code, order_id, event_id, ticket_type_id, tier_id, holder_name) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(randomCode(10), order.id, order.event_id, it.ticket_type_id, it.tier_id, n ? String(n).slice(0, 80) : null));
  }
  if (stmts.length) await db.batch(stmts);
}

/**
 * Marks an order paid and issues tickets. Safe to call more than once (webhook + return page).
 * If the hold had run out and the tickets have since gone to someone else, the payment is refunded.
 */
export async function markPaid(env: Env, order: OrderRow, paymentIntent: string | null, request: Request | null = null) {
  const db = env.DB;
  if (order.status === "paid" || order.status === "comp") return "already";
  if (!["pending", "expired"].includes(order.status)) return order.status;
  const holdLapsed = !order.hold_expires_at || order.hold_expires_at <= nowIso();
  if (holdLapsed && order.total_pence > 0) {
    const ev = (await loadEvent(db, { id: order.event_id }))!;
    const { types, tiers } = await loadTypes(db, ev.id);
    const counts = await reservedCounts(db, ev.id, { excludeOrderId: order.id });
    for (const it of await orderItems(db, order.id)) {
      counts.event += it.quantity;
      counts.byType.set(it.ticket_type_id, (counts.byType.get(it.ticket_type_id) || 0) + it.quantity);
      if (it.tier_id) counts.byTier.set(it.tier_id, (counts.byTier.get(it.tier_id) || 0) + it.quantity);
    }
    if (!fitsCaps(ev, types, tiers, counts)) {
      const claim = await db.prepare("UPDATE orders SET status = 'refunded', refunded_at = ?, stripe_payment_intent = ?, note = 'Paid after the hold ran out and the tickets had gone, refunded automatically' WHERE id = ? AND status IN ('pending','expired')")
        .bind(nowIso(), paymentIntent, order.id).run();
      if (claim.meta.changes && paymentIntent && env.STRIPE_SECRET_KEY) {
        try { await stripe.refundPayment(env, paymentIntent, order.public_id, undefined, order.stripe_account_id); } catch (e) { console.error("auto refund failed", e); }
        const org = await getOrg(db, ev.org_id);
        await sendMail(env, {
          to: order.email, orderId: order.id, org,
          subject: `Sorry, ${ev.name} sold out before your payment finished`,
          text: `Hi ${order.name},\n\nYour payment came through after your ticket hold ran out, and the last tickets had already gone. We've refunded you in full (${moneyExact(order.total_pence, ev.currency)}). It usually shows in 5 to 10 days.\n\nSorry about that.`,
          html: layout(env, "Sorry, those tickets sold out", `<p>Hi ${esc(order.name)},</p><p>Your payment came through after your ticket hold ran out, and the last tickets had already gone. We've refunded you in full (${moneyExact(order.total_pence, ev.currency)}). It usually shows in 5 to 10 days.</p><p>Sorry about that.</p>`, org),
        });
      }
      return "refunded";
    }
  }
  const status = order.total_pence === 0 && order.source === "comp" ? "comp" : "paid";
  const claim = await db.prepare("UPDATE orders SET status = ?, paid_at = ?, stripe_payment_intent = COALESCE(?, stripe_payment_intent) WHERE id = ? AND status IN ('pending','expired')")
    .bind(status, nowIso(), paymentIntent, order.id).run();
  if (!claim.meta.changes) return "already";
  await issueTickets(db, order);
  await sendTickets(env, order.id, request);
  return "paid";
}

/** Creates complimentary / guest list tickets straight away. */
export async function createComp(env: Env, ev: EventRow, input: {
  name: string; email: string; typeId: number; quantity: number; note: string | null; overrideCapacity: boolean; sendEmail: boolean;
}, request: Request | null) {
  const db = env.DB;
  const qty = Math.max(1, Math.min(100, input.quantity));
  const { types, tiers } = await loadTypes(db, ev.id);
  const t = types.find((x) => x.id === input.typeId);
  if (!t) return { error: "Pick a ticket type." };
  if (!input.overrideCapacity) {
    const counts = await reservedCounts(db, ev.id);
    counts.event += qty;
    counts.byType.set(t.id, (counts.byType.get(t.id) || 0) + qty);
    if (!fitsCaps(ev, types, tiers, counts)) return { error: "That would go over capacity. Tick the override box to issue anyway." };
  }
  const publicId = randomCode(12);
  await db.batch([
    db.prepare(`INSERT INTO orders (public_id, event_id, name, email, status, source, note, hold_expires_at) VALUES (?, ?, ?, ?, 'pending', 'comp', ?, ?)`)
      .bind(publicId, ev.id, input.name, input.email, input.note, isoIn(60_000)),
    db.prepare(`INSERT INTO order_items (order_id, ticket_type_id, tier_id, quantity, unit_price_pence) VALUES ((SELECT id FROM orders WHERE public_id = ?), ?, NULL, ?, 0)`)
      .bind(publicId, t.id, qty),
  ]);
  const order = (await getOrderByPublic(db, publicId))!;
  await db.prepare("UPDATE orders SET status = 'comp', paid_at = ? WHERE id = ?").bind(nowIso(), order.id).run();
  await issueTickets(db, order);
  if (input.sendEmail && input.email) await sendTickets(env, order.id, request);
  return { order };
}

export async function expireStale(db: D1Database) {
  await db.prepare("UPDATE orders SET status = 'expired' WHERE status = 'pending' AND hold_expires_at <= ?").bind(nowIso()).run();
}

export async function cancelOrRefund(env: Env, order: OrderRow, mode: "refund" | "cancel") {
  const db = env.DB;
  if (mode === "refund" && order.total_pence > 0 && order.stripe_payment_intent && !order.stripe_payment_intent.startsWith("demo_")) {
    if (!env.STRIPE_SECRET_KEY) return { error: "Stripe isn't connected, so the refund has to be done in the Stripe dashboard." };
    try { await stripe.refundPayment(env, order.stripe_payment_intent, order.public_id, undefined, order.stripe_account_id); }
    catch (e) { return { error: String((e as Error).message) }; }
  }
  const status = mode === "refund" ? "refunded" : "cancelled";
  await db.batch([
    db.prepare("UPDATE orders SET status = ?, refunded_at = ? WHERE id = ?").bind(status, nowIso(), order.id),
    db.prepare("UPDATE tickets SET status = 'void', updated_at = ? WHERE order_id = ?").bind(nowIso(), order.id),
  ]);
  return { ok: true };
}

export async function sendTickets(env: Env, orderId: number, request: Request | null) {
  const db = env.DB;
  const order = await getOrder(db, orderId);
  if (!order || !order.email) return "skipped";
  const ev = (await loadEvent(db, { id: order.event_id }))!;
  const org = await getOrg(db, ev.org_id);
  const tickets = (await orderTickets(db, order.id)).filter((t: any) => t.status === "valid" && !t.transferred_at);
  if (!tickets.length) return "skipped";
  const link = (p: string) => orgUrl(org, absUrl(env, request, "/"), p);
  const orderUrl = link(`/o/${order.public_id}`);
  const accent = org?.accent_color || "#f6a623";
  const when = `${fmtDate(ev.starts_at, { weekday: "long", year: undefined })}, ${fmtTime(ev.starts_at)}${ev.ends_at ? " to " + fmtTime(ev.ends_at) : ""}`;
  const where = [ev.venue, ev.address].filter(Boolean).join(", ");
  const ticketBlocks = tickets.map((t: any, i: number) => `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:2px dashed #14102a;border-radius:10px;margin:14px 0">
      <tr><td style="padding:14px" align="center">
        <div style="font-size:13px;color:#555">Ticket ${i + 1} of ${tickets.length}</div>
        <div style="font-size:18px;font-weight:bold;margin:4px 0">${esc(t.type_name)}${t.admits > 1 ? ` (admits ${t.admits})` : ""}</div>
        ${t.holder_name ? `<div style="font-size:15px">${esc(t.holder_name)}</div>` : ""}
        <img src="${link(`/api/qr/${t.code}.png`)}" width="220" height="220" alt="QR code for ticket ${esc(t.code)}" style="display:block;margin:8px auto">
        <div style="font-family:Menlo,Consolas,monospace;font-size:16px;letter-spacing:2px">${esc(t.code)}</div>
      </td></tr></table>`).join("");
  const html = layout(env, `Your tickets for ${ev.name}`, `
    <p>Hi ${esc(order.name)}, you're in. Show these QR codes at the door, on your phone or printed.</p>
    <p style="margin:0"><b>${esc(when)}</b><br>${esc(where)}</p>
    ${ev.doors_note ? `<p style="margin:8px 0 0">${esc(ev.doors_note)}</p>` : ""}
    ${ev.age_note ? `<p style="margin:8px 0 0">${esc(ev.age_note)}</p>` : ""}
    <p style="margin:18px 0"><a href="${orderUrl}" style="background:${esc(accent)};color:#14102a;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold">View tickets online</a></p>
    ${ticketBlocks}
    <p style="font-size:13px;color:#555">Order ${esc(order.public_id)}${order.total_pence ? ` · Paid ${moneyExact(order.total_pence, ev.currency)}` : ""}. Each QR code can be used once.</p>
    ${org?.refund_policy ? `<p style="font-size:12px;color:#777">${esc(org.refund_policy)}</p>` : ""}`, org);
  const text = `Hi ${order.name}, you're in.\n\n${ev.name}\n${when}\n${where}\n\nYour tickets: ${orderUrl}\n\n` +
    tickets.map((t: any, i: number) => `Ticket ${i + 1}: ${t.type_name}${t.holder_name ? ` (${t.holder_name})` : ""}, code ${t.code}`).join("\n") +
    `\n\nOrder ${order.public_id}. Each QR code can be used once.`;
  const status = await sendMail(env, { to: order.email, subject: `Your tickets for ${ev.name}`, html, text, orderId: order.id, org });
  if (status === "sent") await db.prepare("UPDATE orders SET emailed_at = ? WHERE id = ?").bind(nowIso(), order.id).run();
  return status;
}

export { money };

/**
 * Re-sends tickets for upcoming events booked with this email (optionally one event only).
 * Each order is emailed at most once every 5 minutes so this can't be used to spam someone.
 */
export async function resendTicketsTo(env: Env, email: string, request: Request | null, eventId: number | null = null) {
  const { results } = await env.DB.prepare(
    `SELECT o.id FROM orders o JOIN events e ON e.id = o.event_id WHERE o.email = ? AND o.status IN ('paid','comp')
     AND (o.emailed_at IS NULL OR o.emailed_at < strftime('%Y-%m-%dT%H:%M:%SZ','now','-5 minutes'))
     AND COALESCE(e.ends_at, e.starts_at) > strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 day')
     AND (? IS NULL OR o.event_id = ?) LIMIT 10`,
  ).bind(email, eventId, eventId).all<{ id: number }>();
  for (const r of results) await sendTickets(env, r.id, request);
}
