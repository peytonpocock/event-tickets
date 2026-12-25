import type { APIRoute } from "astro";
import { getEnv } from "../../../../lib/env";
import { doorAccess } from "../../../../lib/auth";
import { loadEvent } from "../../../../lib/inventory";
import { json, nowIso } from "../../../../lib/util";

export const prerender = false;
/** Full ticket list for a door phone to keep offline. */
export const GET: APIRoute = async ({ params, locals, cookies }) => {
  const env = getEnv(locals);
  const eventId = Number(params.eventId);
  const ev = await loadEvent(env.DB, { id: eventId });
  if (!ev) return json({ error: "not found" }, 404);
  if (!(await doorAccess(env, cookies, eventId))) return json({ error: "Log in again" }, 401);
  const cursor = nowIso();
  const { results } = await env.DB.prepare(
    `SELECT k.code AS c, COALESCE(k.holder_name, o.name) AS n, t.name AS t, t.admits AS a, k.status AS s, k.checked_in_at AS i, k.checked_in_by AS b, o.public_id AS o, o.source AS src
     FROM tickets k JOIN orders o ON o.id = k.order_id JOIN ticket_types t ON t.id = k.ticket_type_id WHERE k.event_id = ?`,
  ).bind(eventId).all<any>();
  return json({ event: { id: ev.id, name: ev.name, starts_at: ev.starts_at }, tickets: results, cursor });
};
