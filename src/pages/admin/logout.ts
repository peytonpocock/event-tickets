import type { APIRoute } from "astro";
import { clearSessions } from "../../lib/auth";
import { url } from "../../lib/util";
export const prerender = false;
export const GET: APIRoute = ({ cookies, redirect }) => {
  clearSessions(cookies);
  return redirect(url("/admin/login"));
};
