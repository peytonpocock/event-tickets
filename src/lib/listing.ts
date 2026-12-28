import type { D1Database } from "@cloudflare/workers-types";
import type { EventRow } from "./inventory";
import { nowIso } from "./util";

export type ListedEvent = EventRow & { from_pence: number | null };

/** Published, listed, upcoming events for one company, with the lowest public price still on sale. */
export async function listEvents(db: D1Database, orgId: number): Promise<ListedEvent[]> {
  const now = nowIso();
  const { results } = await db.prepare(
    `SELECT e.*, (
       SELECT MIN(t.price_pence) FROM price_tiers t JOIN ticket_types y ON y.id = t.ticket_type_id
       WHERE y.event_id = e.id AND y.hidden = 0 AND y.access_code IS NULL AND (t.ends_at IS NULL OR t.ends_at > ?)
     ) AS from_pence
     FROM events e WHERE e.status = 'published' AND e.listed = 1 AND e.org_id = ? AND COALESCE(e.ends_at, e.starts_at) > ?
     ORDER BY e.starts_at`,
  ).bind(now, orgId, now).all<ListedEvent>();
  return results;
}
