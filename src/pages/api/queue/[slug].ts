import type { APIRoute } from "astro";
import { getEnv } from "../../../lib/env";
import { loadEvent } from "../../../lib/inventory";
import { queueStatus } from "../../../lib/queue";
import { json } from "../../../lib/util";

export const prerender = false;
export const POST: APIRoute = async ({ params, locals, cookies }) => {
  const env = getEnv(locals);
  const ev = await loadEvent(env.DB, { slug: params.slug! });
  if (!ev || !ev.queue_enabled) return json({ state: "closed" });
  return json(await queueStatus(env.DB, ev, cookies));
};
