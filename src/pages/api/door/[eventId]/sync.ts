import type { APIRoute } from "astro";
import { getEnv } from "../../../../lib/env";
import { doorAccess } from "../../../../lib/auth";
import { json, nowIso } from "../../../../lib/util";

export const prerender = false;

interface Scan { id: string; code: string; at: string; action: "in" | "undo"; offline?: boolean; }

/**
 * Door phones send their scans here (straight away when online, or in a batch once signal
 * comes back) and get back what changed since they last synced. The first check-in to reach
 * the server wins; a later one for the same ticket comes back as "duplicate".
 */
export const POST: APIRoute = async ({ params, locals, cookies, request }) => {
  const env = getEnv(locals);
  const eventId = Number(params.eventId);
  const who = await doorAccess(env, cookies, eventId);
  if (!who) return json({ error: "Log in again" }, 401);
  let body: { device?: string; scans?: Scan[]; since?: string } = {};
  try { body = await request.json(); } catch { return json({ error: "bad request" }, 400); }
  const device = String(body.device || "").slice(0, 40) || null;
  const scans = (body.scans || []).slice(0, 500);
  const results: Record<string, unknown>[] = [];
  const db = env.DB;
  const now = nowIso();
  for (const s of scans) {
    const code = String(s.code || "").toUpperCase().slice(0, 20);
    const at = /^\d{4}-\d\d-\d\dT/.test(s.at || "") && s.at <= now ? s.at : now;
    const t = await db.prepare(
      `SELECT k.id, k.status, k.checked_in_at, k.checked_in_by, k.check_in_device, COALESCE(k.holder_name, o.name) AS name, y.name AS type FROM tickets k JOIN orders o ON o.id = k.order_id
       JOIN ticket_types y ON y.id = k.ticket_type_id WHERE k.code = ? AND k.event_id = ?`,
    ).bind(code, eventId).first<any>();
    let result: string;
    if (!t) result = "invalid";
    else if (t.status !== "valid") result = "void";
    else if (s.action === "undo") {
      await db.prepare("UPDATE tickets SET checked_in_at = NULL, checked_in_by = NULL, check_in_device = NULL, updated_at = ? WHERE id = ?").bind(now, t.id).run();
      result = "undone";
    } else {
      const claim = await db.prepare("UPDATE tickets SET checked_in_at = ?, checked_in_by = ?, check_in_device = ?, updated_at = ? WHERE id = ? AND checked_in_at IS NULL")
        .bind(at, who.name, device, now, t.id).run();
      if (claim.meta.changes) result = "ok";
      else if (t.check_in_device && t.check_in_device === device && t.checked_in_at === at) result = "ok"; // same scan sent twice
      else result = "duplicate";
    }
    await db.prepare("INSERT INTO checkin_log (event_id, ticket_id, code, action, at, device, staff, offline) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(eventId, t?.id ?? null, code, result === "ok" ? "in" : result === "undone" ? "undo" : result, at, device, who.name, s.offline ? 1 : 0).run();
    const fresh = t ? await db.prepare("SELECT checked_in_at, checked_in_by FROM tickets WHERE id = ?").bind(t.id).first<any>() : null;
    results.push({ id: s.id, code, result, name: t?.name ?? null, type: t?.type ?? null, at: fresh?.checked_in_at ?? null, by: fresh?.checked_in_by ?? null });
  }
  const cursor = nowIso();
  let changes: any[] = [];
  if (body.since) {
    changes = (await db.prepare(
      `SELECT k.code AS c, COALESCE(k.holder_name, o.name) AS n, t.name AS t, t.admits AS a, k.status AS s, k.checked_in_at AS i, k.checked_in_by AS b, o.public_id AS o, o.source AS src
       FROM tickets k JOIN orders o ON o.id = k.order_id JOIN ticket_types t ON t.id = k.ticket_type_id
       WHERE k.event_id = ? AND (k.updated_at >= ? OR k.created_at >= ?) LIMIT 5000`,
    ).bind(eventId, body.since, body.since).all<any>()).results;
  }
  const totals = await db.prepare("SELECT COUNT(*) AS valid, COUNT(checked_in_at) AS inside FROM tickets WHERE event_id = ? AND status = 'valid'").bind(eventId).first<any>();
  return json({ results, changes, cursor, totals });
};
