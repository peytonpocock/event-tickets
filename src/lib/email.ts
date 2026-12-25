import type { Env } from "./env";
import { brand } from "./env";
import { esc } from "./util";
import type { Org } from "./org";

export interface Mail { to: string; subject: string; html: string; text: string; orderId?: number; org?: Org | null; }

/** Sender for a company: its own verified address if set, else the platform address under its name. */
function sender(env: Env, org?: Org | null) {
  if (org?.email_from) return org.email_from;
  const addr = /<([^>]+)>/.exec(env.EMAIL_FROM || "")?.[1] || env.EMAIL_FROM || "";
  const name = (org?.brand_name || org?.name || brand(env)).replace(/[<>"]/g, "");
  return addr ? `${name} <${addr}>` : "";
}

/** Sends through Resend (https://resend.com). Without a key the email is logged and skipped. */
export async function sendMail(env: Env, m: Mail) {
  let status = "skipped";
  let detail = "RESEND_API_KEY not set";
  if (env.RESEND_API_KEY && sender(env, m.org)) {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: sender(env, m.org), to: [m.to], subject: m.subject, html: m.html, text: m.text,
          reply_to: m.org?.support_email || env.EMAIL_REPLY_TO || undefined,
        }),
      });
      const body = await res.text();
      status = res.ok ? "sent" : "failed";
      detail = body.slice(0, 300);
    } catch (e) {
      status = "failed";
      detail = String(e).slice(0, 300);
    }
  }
  await env.DB.prepare("INSERT INTO email_log (order_id, to_email, subject, status, detail) VALUES (?, ?, ?, ?, ?)")
    .bind(m.orderId ?? null, m.to, m.subject, status, detail).run();
  return status;
}

/** Simple, email-client-safe layout (tables and inline styles). */
export function layout(env: Env, title: string, bodyHtml: string, org?: Org | null) {
  const name = org?.brand_name || org?.name || brand(env);
  const accent = org?.accent_color && /^#[0-9a-f]{3,8}$/i.test(org.accent_color) ? org.accent_color : "#f6a623";
  const head = org?.bg_color && /^#[0-9a-f]{3,8}$/i.test(org.bg_color) ? org.bg_color : "#14102a";
  const logo = org?.logo_url ? `<img src="${esc(org.logo_url)}" alt="${esc(name)}" height="32" style="display:block;max-height:32px">` : esc(name);
  const foot = [org?.footer_text, org?.support_email ? `Questions? ${org.support_email}` : "", org?.terms_url ? `<a href="${esc(org.terms_url)}" style="color:#777">Terms</a>` : ""]
    .filter(Boolean).map((x, i) => (i < 2 ? esc(x) : x)).join(" · ");
  return `<!doctype html><html><body style="margin:0;background:#f4efe2;font-family:Helvetica,Arial,sans-serif;color:#14102a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4efe2;padding:24px 0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:${head};color:${accent};padding:18px 24px;font-size:14px;letter-spacing:2px;text-transform:uppercase;font-weight:bold">${logo}</td></tr>
<tr><td style="padding:24px">
<h1 style="margin:0 0 12px;font-size:22px">${esc(title)}</h1>
${bodyHtml}
</td></tr></table>
<p style="font-size:12px;color:#777;margin:16px">Sent because you booked tickets with ${esc(name)}. Reply to this email if you need help.${foot ? "<br>" + foot : ""}</p>
</td></tr></table></body></html>`;
}
