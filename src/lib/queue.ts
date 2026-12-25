import type { D1Database } from "@cloudflare/workers-types";
import type { AstroCookies } from "astro";
import type { EventRow } from "./inventory";
import { eventSaleState } from "./inventory";
import { nowIso, isoIn, randomToken, BASE } from "./util";

/**
 * Virtual queue. Everyone who arrives before tickets go on sale gets a random place in line
 * (so refreshing early gives no edge), then later arrivals join at the back. A set number of
 * shoppers are let in at a time; each has a window to pick tickets, and a place frees up when
 * they check out, their window runs out, or they leave the queue page.
 */
const cookieName = (eventId: number) => `tix_q_${eventId}`;
const STALE_SECONDS = 90;

export interface QueueStatus {
  state: "waiting" | "admitted" | "closed";
  position?: number;
  total?: number;
  expiresAt?: string | null;
  opensAt?: string | null;
}

export async function joinQueue(db: D1Database, ev: EventRow, cookies: AstroCookies) {
  const existing = cookies.get(cookieName(ev.id))?.value;
  if (existing) {
    const row = await db.prepare("SELECT id, done, admitted_at, expires_at FROM queue_entries WHERE token = ? AND event_id = ?").bind(existing, ev.id).first<any>();
    if (row && !row.done) return existing;
  }
  const token = randomToken(18);
  const now = Date.now();
  const opens = ev.on_sale_at ? Date.parse(ev.on_sale_at) : 0;
  const rank = opens > now ? opens - 1 - Math.floor(Math.random() * 1e9) : now;
  await db.prepare("INSERT INTO queue_entries (event_id, token, rank) VALUES (?, ?, ?)").bind(ev.id, token, rank).run();
  cookies.set(cookieName(ev.id), token, { path: (BASE || "") + "/", httpOnly: true, secure: true, sameSite: "lax", maxAge: 6 * 3600 });
  return token;
}

export async function advance(db: D1Database, ev: EventRow) {
  const now = nowIso();
  const staleBefore = new Date(Date.now() - STALE_SECONDS * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  await db.prepare("UPDATE queue_entries SET done = 1 WHERE event_id = ? AND done = 0 AND admitted_at IS NULL AND last_seen_at < ?").bind(ev.id, staleBefore).run();
  await db.prepare("UPDATE queue_entries SET done = 1 WHERE event_id = ? AND done = 0 AND admitted_at IS NOT NULL AND expires_at <= ?").bind(ev.id, now).run();
  if (eventSaleState(ev) !== "on_sale") return;
  const active = await db.prepare("SELECT COUNT(*) AS n FROM queue_entries WHERE event_id = ? AND done = 0 AND admitted_at IS NOT NULL").bind(ev.id).first<{ n: number }>();
  const slots = Math.max(0, (ev.queue_concurrency || 50) - (active?.n || 0));
  if (slots > 0) {
    await db.prepare(
      `UPDATE queue_entries SET admitted_at = ?, expires_at = ? WHERE id IN (
         SELECT id FROM queue_entries WHERE event_id = ? AND done = 0 AND admitted_at IS NULL ORDER BY rank, id LIMIT ?)`,
    ).bind(now, isoIn((ev.queue_window_minutes || 10) * 60_000), ev.id, slots).run();
  }
}

export async function queueStatus(db: D1Database, ev: EventRow, cookies: AstroCookies): Promise<QueueStatus> {
  const token = cookies.get(cookieName(ev.id))?.value;
  const sale = eventSaleState(ev);
  if (sale === "ended" || sale === "draft") return { state: "closed" };
  if (!token) return { state: "closed" };
  await db.prepare("UPDATE queue_entries SET last_seen_at = ? WHERE token = ? AND done = 0").bind(nowIso(), token).run();
  await advance(db, ev);
  const me = await db.prepare("SELECT * FROM queue_entries WHERE token = ? AND event_id = ?").bind(token, ev.id).first<any>();
  if (!me || me.done) return { state: "closed" };
  if (me.admitted_at) return { state: "admitted", expiresAt: me.expires_at };
  const ahead = await db.prepare("SELECT COUNT(*) AS n FROM queue_entries WHERE event_id = ? AND done = 0 AND admitted_at IS NULL AND (rank < ? OR (rank = ? AND id < ?))")
    .bind(ev.id, me.rank, me.rank, me.id).first<{ n: number }>();
  const total = await db.prepare("SELECT COUNT(*) AS n FROM queue_entries WHERE event_id = ? AND done = 0 AND admitted_at IS NULL").bind(ev.id).first<{ n: number }>();
  return { state: "waiting", position: (ahead?.n || 0) + 1, total: total?.n || 0, opensAt: sale === "not_yet" ? ev.on_sale_at : null };
}

/** True when the visitor may shop (always true when the queue is off). */
export async function mayShop(db: D1Database, ev: EventRow, cookies: AstroCookies) {
  if (!ev.queue_enabled) return true;
  const s = await queueStatus(db, ev, cookies);
  return s.state === "admitted";
}

/** Frees the visitor's place once they've placed an order. */
export async function leaveQueue(db: D1Database, ev: EventRow, cookies: AstroCookies) {
  const token = cookies.get(cookieName(ev.id))?.value;
  if (token) await db.prepare("UPDATE queue_entries SET done = 1 WHERE token = ?").bind(token).run();
  cookies.delete(cookieName(ev.id), { path: (BASE || "") + "/" });
}
