import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "./env";
import { loadEvent } from "./inventory";
import { getOrg, orgUrl } from "./org";
import { sendMail, layout } from "./email";
import { absUrl, esc, fmtDate, fmtTime, nowIso, randomCode } from "./util";

/** Everything about one ticket, for the admin. */
export async function getTicket(db: D1Database, id: number) {
  return db.prepare(
    `SELECT k.*, t.name AS type_name, t.admits, p.name AS tier_name, p.price_pence,
       o.public_id, o.name AS buyer_name, o.email AS buyer_email, o.phone AS buyer_phone, o.status AS order_status, o.source, o.id AS oid
     FROM tickets k JOIN ticket_types t ON t.id = k.ticket_type_id JOIN orders o ON o.id = k.order_id
     LEFT JOIN price_tiers p ON p.id = k.tier_id WHERE k.id = ?`,
  ).bind(id).first<any>();
}

export async function logTicket(db: D1Database, t: { id: number; event_id: number; code: string }, action: string, staff: string, note?: string) {
  await db.prepare("INSERT INTO checkin_log (event_id, ticket_id, code, action, at, device, staff) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(t.event_id, t.id, t.code, action, nowIso(), note ? `admin: ${note}`.slice(0, 200) : "admin", staff).run();
}

async function freshCode(db: D1Database) {
  for (let i = 0; i < 6; i++) {
    const c = randomCode(10);
    if (!(await db.prepare("SELECT 1 FROM tickets WHERE code = ?").bind(c).first())) return c;
  }
  throw new Error("Couldn't make a new code");
}

/** Give a ticket to someone else. By default the old QR stops working and the new holder gets a fresh one. */
export async function transferTicket(db: D1Database, id: number, to: { name: string; email: string | null }, newCode: boolean) {
  const code = newCode ? await freshCode(db) : null;
  const now = nowIso();
  await db.prepare(
    `UPDATE tickets SET holder_name = ?, holder_email = ?, transferred_at = ?, code = COALESCE(?, code),
       checked_in_at = NULL, checked_in_by = NULL, updated_at = ? WHERE id = ?`,
  ).bind(to.name, to.email, now, code, now, id).run();
  return code;
}

export async function reissueCode(db: D1Database, id: number) {
  const code = await freshCode(db);
  await db.prepare("UPDATE tickets SET code = ?, updated_at = ? WHERE id = ?").bind(code, nowIso(), id).run();
  return code;
}

/** Email one ticket to its holder (or the buyer if it hasn't been passed on). */
export async function sendSingleTicket(env: Env, id: number, request: Request | null) {
  const t = await getTicket(env.DB, id);
  if (!t || t.status !== "valid") return "skipped";
  const to = t.holder_email || t.buyer_email;
  if (!to) return "skipped";
  const ev = (await loadEvent(env.DB, { id: t.event_id }))!;
  const org = await getOrg(env.DB, ev.org_id);
  const link = (p: string) => orgUrl(org, absUrl(env, request, "/"), p);
  const name = t.holder_name || t.buyer_name;
  const accent = org?.accent_color || "#ff7a1a";
  const when = `${fmtDate(ev.starts_at, { weekday: "long", year: undefined })}, ${fmtTime(ev.starts_at)}${ev.ends_at ? " to " + fmtTime(ev.ends_at) : ""}`;
  const where = [ev.venue, ev.address].filter(Boolean).join(", ");
  const passed = !!t.holder_email && t.holder_email !== t.buyer_email;
  const html = layout(env, `Your ticket for ${ev.name}`, `
    <p>Hi ${esc(name)}, ${passed ? `${esc(t.buyer_name)} has passed you a ticket.` : "here's your ticket."} Show the QR code at the door, on your phone or printed.</p>
    <p style="margin:0"><b>${esc(when)}</b><br>${esc(where)}</p>
    <p style="margin:18px 0"><a href="${link(`/t/${t.code}`)}" style="background:${esc(accent)};color:#111;padding:12px 18px;border-radius:999px;text-decoration:none;font-weight:bold">Open my ticket</a></p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:2px dashed #14102a;border-radius:10px;margin:14px 0">
      <tr><td style="padding:14px" align="center">
        <div style="font-size:18px;font-weight:bold;margin:4px 0">${esc(t.type_name)}${t.admits > 1 ? ` (admits ${t.admits})` : ""}</div>
        <div style="font-size:15px">${esc(name)}</div>
        <img src="${link(`/api/qr/${t.code}.png`)}" width="220" height="220" alt="QR code for ticket ${esc(t.code)}" style="display:block;margin:8px auto">
        <div style="font-family:Menlo,Consolas,monospace;font-size:16px;letter-spacing:2px">${esc(t.code)}</div>
      </td></tr></table>
    <p style="font-size:13px;color:#555">This QR code can be used once.</p>`, org);
  const text = `Hi ${name}, ${passed ? `${t.buyer_name} has passed you a ticket` : "here's your ticket"} for ${ev.name}.\n${when}\n${where}\n\nYour ticket: ${link(`/t/${t.code}`)}\nCode ${t.code}. It can be used once.`;
  return sendMail(env, { to, subject: `Your ticket for ${ev.name}`, html, text, orderId: t.oid, org });
}

/** Remove orders completely (for test sales). Nothing is refunded. */
export async function deleteOrders(db: D1Database, eventId: number, ids: number[]) {
  const clean = [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))].slice(0, 500);
  if (!clean.length) return 0;
  const own = (await db.prepare(`SELECT id FROM orders WHERE event_id = ? AND id IN (${clean.map(() => "?").join(",")})`).bind(eventId, ...clean).all<{ id: number }>()).results.map((r) => r.id);
  if (!own.length) return 0;
  const q = own.map(() => "?").join(",");
  await db.batch([
    db.prepare(`DELETE FROM checkin_log WHERE ticket_id IN (SELECT id FROM tickets WHERE order_id IN (${q}))`).bind(...own),
    db.prepare(`DELETE FROM tickets WHERE order_id IN (${q})`).bind(...own),
    db.prepare(`DELETE FROM order_items WHERE order_id IN (${q})`).bind(...own),
    db.prepare(`DELETE FROM email_log WHERE order_id IN (${q})`).bind(...own),
    db.prepare(`DELETE FROM orders WHERE id IN (${q})`).bind(...own),
  ]);
  return own.length;
}
