import type { D1Database } from "@cloudflare/workers-types";
import { nowIso } from "./util";

/** "Only X left" appears once this many tickets or fewer remain (when the event has it switched on). */
export const LOW_STOCK = 30;

export interface EventRow {
  id: number; slug: string; name: string; subtitle: string | null; description: string | null;
  venue: string | null; address: string | null; starts_at: string; ends_at: string | null;
  doors_note: string | null; age_note: string | null; image_url: string | null; info_url: string | null;
  capacity: number | null; status: string; on_sale_at: string | null; off_sale_at: string | null;
  max_per_order: number; hold_minutes: number; booking_fee_pence: number;
  queue_enabled: number; queue_concurrency: number; queue_window_minutes: number;
  waitlist_enabled: number; door_pin_hash: string | null;
  org_id: number; currency: string; booking_fee_percent: number; phone_mode: string; questions: string | null;
  terms_text: string | null; require_terms: number; show_remaining: number; listed: number;
}
export interface TypeRow {
  id: number; event_id: number; name: string; description: string | null;
  capacity: number | null; max_per_order: number | null; sort: number; hidden: number;
  min_per_order: number | null; access_code: string | null; sale_starts_at: string | null; sale_ends_at: string | null;
  names_required: number; admits: number;
}
export interface TierRow {
  id: number; ticket_type_id: number; name: string; price_pence: number;
  quantity: number | null; starts_at: string | null; ends_at: string | null; sort: number;
}

export type TierState = "live" | "next" | "upcoming" | "soldout" | "ended";
export interface TierView extends TierRow { reserved: number; remaining: number | null; state: TierState; }
export interface TypeView extends TypeRow {
  tiers: TierView[];
  reserved: number;
  current: TierView | null;   // tier selling right now
  available: number;          // how many can be bought right now (capped by every limit)
  maxPerOrder: number;
  minPerOrder: number;
  locked: boolean;            // needs an access code the buyer hasn't entered
  state: "on_sale" | "sold_out" | "not_yet" | "ended";
}
export interface Counts { event: number; byType: Map<number, number>; byTier: Map<number, number>; }

/** Live holds and sold tickets count against capacity. */
export const ACTIVE_ORDER_SQL = `(o.status IN ('paid','comp') OR (o.status = 'pending' AND o.hold_expires_at > ?))`;

export async function reservedCounts(
  db: D1Database, eventId: number, opts: { upToOrderId?: number; excludeOrderId?: number } = {},
): Promise<Counts> {
  let sql = `SELECT oi.ticket_type_id AS t, oi.tier_id AS r, SUM(oi.quantity) AS q
    FROM order_items oi JOIN orders o ON o.id = oi.order_id
    WHERE o.event_id = ? AND ${ACTIVE_ORDER_SQL}`;
  const binds: unknown[] = [eventId, nowIso()];
  if (opts.upToOrderId) { sql += " AND o.id <= ?"; binds.push(opts.upToOrderId); }
  if (opts.excludeOrderId) { sql += " AND o.id <> ?"; binds.push(opts.excludeOrderId); }
  sql += " GROUP BY oi.ticket_type_id, oi.tier_id";
  const { results } = await db.prepare(sql).bind(...binds).all<{ t: number; r: number | null; q: number }>();
  const c: Counts = { event: 0, byType: new Map(), byTier: new Map() };
  for (const row of results) {
    c.event += row.q;
    c.byType.set(row.t, (c.byType.get(row.t) || 0) + row.q);
    if (row.r != null) c.byTier.set(row.r, (c.byTier.get(row.r) || 0) + row.q);
  }
  return c;
}

export async function loadEvent(db: D1Database, by: { id?: number; slug?: string }) {
  const ev = by.id != null
    ? await db.prepare("SELECT * FROM events WHERE id = ?").bind(by.id).first<EventRow>()
    : await db.prepare("SELECT * FROM events WHERE slug = ?").bind(by.slug).first<EventRow>();
  return ev ?? null;
}

export async function loadTypes(db: D1Database, eventId: number) {
  const types = (await db.prepare("SELECT * FROM ticket_types WHERE event_id = ? ORDER BY sort, id").bind(eventId).all<TypeRow>()).results;
  const tiers = (await db.prepare(
    "SELECT p.* FROM price_tiers p JOIN ticket_types t ON t.id = p.ticket_type_id WHERE t.event_id = ? ORDER BY p.sort, p.id",
  ).bind(eventId).all<TierRow>()).results;
  return { types, tiers };
}

export function eventSaleState(ev: EventRow, now = nowIso()) {
  if (ev.status !== "published") return ev.status === "archived" ? "ended" : "draft";
  const offAt = ev.off_sale_at || ev.ends_at || ev.starts_at;
  if (offAt && now >= offAt) return "ended";
  if (ev.on_sale_at && now < ev.on_sale_at) return "not_yet";
  return "on_sale";
}

const minNullable = (...xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x != null);
  return v.length ? Math.min(...v) : null;
};

/** Works out what is on sale right now for every ticket type. */
export function buildAvailability(ev: EventRow, types: TypeRow[], tiers: TierRow[], counts: Counts, now = nowIso(), codes: string[] = []): TypeView[] {
  const unlocked = new Set(codes.map((c) => c.trim().toUpperCase()).filter(Boolean));
  const evRemaining = ev.capacity != null ? Math.max(0, ev.capacity - counts.event) : null;
  const saleState = eventSaleState(ev, now);
  return types.map((t) => {
    const reserved = counts.byType.get(t.id) || 0;
    const typeRemaining = t.capacity != null ? Math.max(0, t.capacity - reserved) : null;
    const cap = minNullable(evRemaining, typeRemaining);
    let firstLive = false;
    let windowCapacity: number | null = 0; // sum of remaining in tiers that are in their date window now
    let unlimitedWindow = false;
    const tv: TierView[] = tiers.filter((r) => r.ticket_type_id === t.id).map((r) => {
      const res = counts.byTier.get(r.id) || 0;
      const remaining = r.quantity != null ? Math.max(0, r.quantity - res) : null;
      let state: TierState;
      if (r.ends_at && now >= r.ends_at) state = "ended";
      else if (r.starts_at && now < r.starts_at) state = "upcoming";
      else if (remaining === 0) state = "soldout";
      else if (!firstLive) { state = "live"; firstLive = true; }
      else state = "next";
      if (state === "live" || state === "next") {
        if (remaining == null) unlimitedWindow = true;
        else windowCapacity = (windowCapacity || 0) + remaining;
      }
      return { ...r, reserved: res, remaining, state };
    });
    const current = tv.find((x) => x.state === "live") || null;
    const tierCap = unlimitedWindow ? null : windowCapacity;
    let available = current ? (minNullable(cap, tierCap) ?? 9999) : 0;
    if (saleState !== "on_sale") available = 0;
    const typeNotYet = !!t.sale_starts_at && now < t.sale_starts_at;
    const typeEnded = !!t.sale_ends_at && now >= t.sale_ends_at;
    if (typeNotYet || typeEnded) available = 0;
    const maxPerOrder = Math.max(1, t.max_per_order || ev.max_per_order || 6);
    const minPerOrder = Math.max(1, Math.min(maxPerOrder, t.min_per_order || 1));
    if (available > 0 && available < minPerOrder) available = 0;
    const locked = !!t.access_code && !unlocked.has(t.access_code.trim().toUpperCase());
    let state: TypeView["state"] = "on_sale";
    if (saleState === "ended" || typeEnded) state = "ended";
    else if (saleState === "not_yet" || saleState === "draft" || typeNotYet) state = "not_yet";
    else if (!current) state = tv.some((x) => x.state === "upcoming") && (cap == null || cap > 0) ? "not_yet" : "sold_out";
    else if (available <= 0) state = "sold_out";
    return { ...t, tiers: tv, reserved, current, available, maxPerOrder, minPerOrder, locked, state };
  });
}

export async function eventAvailability(db: D1Database, ev: EventRow, codes: string[] = []) {
  const { types, tiers } = await loadTypes(db, ev.id);
  const counts = await reservedCounts(db, ev.id);
  return { types: buildAvailability(ev, types, tiers, counts, nowIso(), codes), counts };
}

export interface Allocation { typeId: number; tierId: number; quantity: number; unitPrice: number; typeName: string; tierName: string; }

/**
 * Splits a request across release tiers in order, e.g. 4 tickets with 2 early bird left
 * become 2 early bird + 2 second release. Returns null when there aren't enough.
 */
export function allocate(type: TypeView, qty: number): Allocation[] | null {
  if (qty <= 0) return [];
  if (qty > type.available) return null;
  let need = qty;
  const out: Allocation[] = [];
  for (const tier of type.tiers) {
    if (tier.state !== "live" && tier.state !== "next") continue;
    const take = tier.remaining == null ? need : Math.min(need, tier.remaining);
    if (take > 0) {
      out.push({ typeId: type.id, tierId: tier.id, quantity: take, unitPrice: tier.price_pence, typeName: type.name, tierName: tier.name });
      need -= take;
    }
    if (need === 0) break;
  }
  return need === 0 ? out : null;
}

/** True when the counts fit inside every cap (event, type, tier). */
export function fitsCaps(ev: EventRow, types: TypeRow[], tiers: TierRow[], c: Counts) {
  if (ev.capacity != null && c.event > ev.capacity) return false;
  for (const t of types) if (t.capacity != null && (c.byType.get(t.id) || 0) > t.capacity) return false;
  for (const r of tiers) if (r.quantity != null && (c.byTier.get(r.id) || 0) > r.quantity) return false;
  return true;
}
