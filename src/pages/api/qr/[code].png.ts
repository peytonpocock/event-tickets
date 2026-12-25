import type { APIRoute } from "astro";
import { getEnv } from "../../../lib/env";
import { qrPng } from "../../../lib/qr";
import { absUrl } from "../../../lib/util";

export const prerender = false;
export const GET: APIRoute = async ({ params, locals, request }) => {
  const env = getEnv(locals);
  const code = String(params.code || "").toUpperCase();
  if (!/^[A-Z0-9]{6,20}$/.test(code)) return new Response("Not found", { status: 404 });
  const t = await env.DB.prepare("SELECT id FROM tickets WHERE code = ?").bind(code).first();
  if (!t) return new Response("Not found", { status: 404 });
  const png = await qrPng(absUrl(env, request, `/t/${code}`), 8, 4);
  return new Response(png, { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=31536000, immutable" } });
};
