import type { D1Database } from "@cloudflare/workers-types";
import { localToUtc, intOrNull, poundsToPence, slugify, nowIso, CURRENCIES } from "./util";
import { questionsFromText } from "./questions";

export interface EventStats {
  sold: number; comps: number; held: number; revenue: number; fees: number; orders: number;
  checkedIn: number; validTickets: number; refunded: number; waitlist: number;
}

export async function eventStats(db: D1Database, eventId: number): Promise<EventStats> {
  const now = nowIso();
  const [a, b, c, d] = await db.batch([
    db.prepare(`SELECT
        COALESCE(SUM(CASE WHEN o.status = 'paid' THEN oi.quantity END),0) AS sold,
        COALESCE(SUM(CASE WHEN o.status = 'comp' THEN oi.quantity END),0) AS comps,
        COALESCE(SUM(CASE WHEN o.status = 'pending' AND o.hold_expires_at > ? THEN oi.quantity END),0) AS held
      FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.event_id = ?`).bind(now, eventId),
    db.prepare(`SELECT COUNT(*) AS orders, COALESCE(SUM(total_pence),0) AS revenue, COALESCE(SUM(fee_pence),0) AS fees
      FROM orders WHERE event_id = ? AND status = 'paid'`).bind(eventId),
    db.prepare(`SELECT COUNT(*) AS valid, COALESCE(SUM(CASE WHEN checked_in_at IS NOT NULL THEN 1 END),0) AS checked
      FROM tickets WHERE event_id = ? AND status = 'valid'`).bind(eventId),
    db.prepare(`SELECT (SELECT COUNT(*) FROM orders WHERE event_id = ? AND status = 'refunded') AS refunded,
      (SELECT COUNT(*) FROM waitlist WHERE event_id = ?) AS waitlist`).bind(eventId, eventId),
  ]);
  const x = (a.results[0] || {}) as any, y = (b.results[0] || {}) as any, z = (c.results[0] || {}) as any, w = (d.results[0] || {}) as any;
  return {
    sold: x.sold || 0, comps: x.comps || 0, held: x.held || 0, revenue: y.revenue || 0, fees: y.fees || 0,
    orders: y.orders || 0, checkedIn: z.checked || 0, validTickets: z.valid || 0, refunded: w.refunded || 0, waitlist: w.waitlist || 0,
  };
}

/** Only plain web links (no javascript: or data: links). */
export const httpUrl = (v: string) => (/^https?:\/\/[^\s"<>]+$/i.test(v) ? v : null);

export function parseEventForm(f: FormData) {
  const s = (k: string) => String(f.get(k) ?? "").trim();
  const b = (k: string) => (f.get(k) ? 1 : 0);
  const name = s("name");
  return {
    name,
    slug: slugify(s("slug") || name),
    subtitle: s("subtitle") || null,
    description: s("description") || null,
    venue: s("venue") || null,
    address: s("address") || null,
    starts_at: localToUtc(s("starts_at")),
    ends_at: localToUtc(s("ends_at")),
    doors_note: s("doors_note") || null,
    age_note: s("age_note") || null,
    image_url: httpUrl(s("image_url")),
    info_url: httpUrl(s("info_url")),
    capacity: intOrNull(s("capacity")),
    on_sale_at: localToUtc(s("on_sale_at")),
    off_sale_at: localToUtc(s("off_sale_at")),
    max_per_order: Math.max(1, Math.min(50, intOrNull(s("max_per_order")) ?? 6)),
    hold_minutes: Math.max(3, Math.min(60, intOrNull(s("hold_minutes")) ?? 12)),
    booking_fee_pence: poundsToPence(s("booking_fee")),
    queue_enabled: b("queue_enabled"),
    queue_concurrency: Math.max(1, intOrNull(s("queue_concurrency")) ?? 50),
    queue_window_minutes: Math.max(2, Math.min(60, intOrNull(s("queue_window_minutes")) ?? 10)),
    waitlist_enabled: b("waitlist_enabled"),
    currency: CURRENCIES.includes(s("currency")) ? s("currency") : "gbp",
    booking_fee_percent: Math.max(0, Math.min(30, Number(s("booking_fee_percent")) || 0)),
    phone_mode: ["hidden", "optional", "required"].includes(s("phone_mode")) ? s("phone_mode") : "optional",
    questions: s("questions") ? JSON.stringify(questionsFromText(s("questions"))) : null,
    terms_text: s("terms_text") || null,
    require_terms: b("require_terms"),
    show_remaining: b("show_remaining"),
    listed: b("listed"),
  };
}
export type EventInput = ReturnType<typeof parseEventForm>;

export function validateEvent(e: EventInput) {
  if (!e.name) return "Give the event a name.";
  if (!e.slug) return "The web address needs at least one letter or number.";
  if (!e.starts_at) return "Add a start date and time.";
  if (e.ends_at && e.ends_at <= e.starts_at) return "The end time needs to be after the start.";
  if (e.capacity != null && e.capacity < 0) return "Capacity can't be negative.";
  return null;
}

export const EVENT_COLUMNS = [
  "name", "slug", "subtitle", "description", "venue", "address", "starts_at", "ends_at", "doors_note", "age_note",
  "image_url", "info_url", "capacity", "on_sale_at", "off_sale_at", "max_per_order", "hold_minutes", "booking_fee_pence",
  "queue_enabled", "queue_concurrency", "queue_window_minutes", "waitlist_enabled",
  "currency", "booking_fee_percent", "phone_mode", "questions", "terms_text", "require_terms", "show_remaining", "listed",
] as const;

export const STATUS_PILL: Record<string, string> = {
  paid: "good", comp: "accent", pending: "warn", expired: "", cancelled: "", refunded: "bad",
  draft: "warn", published: "good", archived: "",
};

export function csv(rows: (string | number | null | undefined)[][]) {
  return rows.map((r) => r.map((v) => {
    let s = String(v ?? "");
    if (/^[=+\-@]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(",")).join("\r\n");
}
