import type { Env } from "./env";
import { brand } from "./env";
import { esc } from "./util";

export interface Mail { to: string; subject: string; html: string; text: string; orderId?: number; }

/** Sends through Resend (https://resend.com). Without a key the email is logged and skipped. */
export async function sendMail(env: Env, m: Mail) {
  let status = "skipped";
  let detail = "RESEND_API_KEY not set";
  if (env.RESEND_API_KEY && env.EMAIL_FROM) {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: env.EMAIL_FROM, to: [m.to], subject: m.subject, html: m.html, text: m.text,
          reply_to: env.EMAIL_REPLY_TO || undefined,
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
export function layout(env: Env, title: string, bodyHtml: string) {
  return `<!doctype html><html><body style="margin:0;background:#f4efe2;font-family:Helvetica,Arial,sans-serif;color:#14102a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4efe2;padding:24px 0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:#14102a;color:#f6a623;padding:18px 24px;font-size:14px;letter-spacing:2px;text-transform:uppercase;font-weight:bold">${esc(brand(env))}</td></tr>
<tr><td style="padding:24px">
<h1 style="margin:0 0 12px;font-size:22px">${esc(title)}</h1>
${bodyHtml}
</td></tr></table>
<p style="font-size:12px;color:#777;margin:16px">Sent because you booked tickets. Reply to this email if you need help.</p>
</td></tr></table></body></html>`;
}
