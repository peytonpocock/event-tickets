import type { Env } from "./env";
import { esc } from "./util";

/**
 * Forwards mail that Resend receives for the domain (e.g. replies to ticket emails)
 * to FORWARD_EMAILS_TO. Resend calls /api/resend/inbound with an "email.received" event.
 */

const enc = new TextEncoder();

function b64ToBytes(b64: string) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes: ArrayBuffer) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
}

/** Resend signs webhooks the Svix way: HMAC-SHA256 of "id.timestamp.body" with the whsec_ secret. */
export async function verifyResendWebhook(secret: string | undefined, payload: string, headers: Headers, toleranceSec = 300) {
  if (!secret) return null;
  const id = headers.get("svix-id");
  const ts = headers.get("svix-timestamp");
  const sigHeader = headers.get("svix-signature");
  if (!id || !ts || !sigHeader) return null;
  const t = Number(ts);
  if (!t || Math.abs(Date.now() / 1000 - t) > toleranceSec) return null;
  const key = await crypto.subtle.importKey("raw", b64ToBytes(secret.replace(/^whsec_/, "")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = bytesToB64(await crypto.subtle.sign("HMAC", key, enc.encode(`${id}.${ts}.${payload}`)));
  const sigs = sigHeader.split(" ").map((s) => s.split(",", 2)).filter(([v]) => v === "v1").map(([, s]) => s || "");
  const ok = sigs.some((s) => s.length === expected.length && [...s].every((ch, i) => ch === expected[i]));
  if (!ok) return null;
  try { return JSON.parse(payload); } catch { return null; }
}

const addrOf = (s: string) => (/<([^>]+)>/.exec(s)?.[1] || s).trim().toLowerCase();

async function resendGet(env: Env, path: string) {
  const res = await fetch(`https://api.resend.com${path}`, { headers: { Authorization: `Bearer ${env.RESEND_API_KEY}` } });
  if (!res.ok) throw new Error(`Resend ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json() as Promise<any>;
}

export async function forwardReceived(env: Env, data: any) {
  const to = (env.FORWARD_EMAILS_TO || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!to.length || !env.RESEND_API_KEY) return "skipped: FORWARD_EMAILS_TO or RESEND_API_KEY not set";
  const from = env.EMAIL_FROM || "";
  const fromAddr = addrOf(from);
  const sender = String(data?.from || "");
  // Never forward our own mail back round (avoids loops).
  if (!sender || addrOf(sender) === fromAddr || to.some((t) => addrOf(t) === addrOf(sender))) return "skipped: own address";

  let mail: any = { ...data, html: null, text: null };
  let attachments: { filename: string; path: string }[] = [];
  let note = "";
  try {
    mail = await resendGet(env, `/emails/receiving/${encodeURIComponent(data.email_id)}`);
    if (mail.attachments?.length) {
      const list = await resendGet(env, `/emails/receiving/${encodeURIComponent(data.email_id)}/attachments`);
      attachments = (list.data || []).filter((a: any) => a.download_url).map((a: any) => ({ filename: a.filename || "attachment", path: a.download_url }));
    }
  } catch (e) {
    // Key without read access, or a hiccup: still tell Peyton who wrote and what about.
    note = "(Couldn't fetch the message body. Open it in Resend under Receiving.)";
    console.warn("inbound: fetch failed", String(e));
  }

  const recipients = (mail.to || data.to || []).join(", ");
  const header = `From: ${sender}\nTo: ${recipients}\nSubject: ${mail.subject || data.subject || ""}`;
  const html = `<div style="font:13px/1.5 sans-serif;color:#555;border-bottom:1px solid #ddd;padding-bottom:8px;margin-bottom:12px">`
    + `Forwarded from ${esc(fromAddr)}. Hit reply to answer ${esc(addrOf(sender))} directly.<br>`
    + esc(header).replace(/\n/g, "<br>") + (note ? `<br>${esc(note)}` : "") + `</div>`
    + (mail.html || (mail.text ? `<pre style="white-space:pre-wrap;font:14px/1.5 sans-serif">${esc(mail.text)}</pre>` : ""));
  const text = `Forwarded from ${fromAddr}. Hit reply to answer ${addrOf(sender)} directly.\n${header}${note ? `\n${note}` : ""}\n\n${mail.text || ""}`;

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json", "Idempotency-Key": `fwd-${data.email_id}` },
    body: JSON.stringify({
      from, to, subject: `Fwd: ${mail.subject || data.subject || "(no subject)"}`, html, text,
      reply_to: sender, attachments: attachments.length ? attachments : undefined,
    }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`forward failed: ${res.status} ${body.slice(0, 200)}`);
  return "forwarded";
}
