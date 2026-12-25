import type { APIRoute } from "astro";
import { setCurrentOrg } from "../../lib/auth";
import { url } from "../../lib/util";
export const prerender = false;
/** Platform admins pick which company they're working in. */
export const POST: APIRoute = async ({ request, locals, cookies, redirect }) => {
  const staff = (locals as any).staff;
  if (!staff || staff.orgId != null) return new Response("Not found", { status: 404 });
  const id = Number((await request.formData()).get("org"));
  const env = (locals as any).runtime.env;
  if (await env.DB.prepare("SELECT 1 FROM organizations WHERE id = ?").bind(id).first()) setCurrentOrg(cookies, id);
  return redirect(url("/admin"), 303);
};
