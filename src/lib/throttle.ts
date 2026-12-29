import type { D1Database } from "@cloudflare/workers-types";

/** Visitor's IP as Cloudflare reports it. */
export const clientIp = (request: Request) =>
  request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";

const since = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * True when any of the keys has had too many failures recently.
 * limits: [key, maxFailures, windowMinutes]
 */
export async function locked(db: D1Database, limits: [string, number, number][]) {
  for (const [k, max, mins] of limits) {
    const r = await db.prepare("SELECT COUNT(*) AS n FROM auth_attempts WHERE k = ? AND at > ?").bind(k, since(mins)).first<{ n: number }>();
    if ((r?.n || 0) >= max) return true;
  }
  return false;
}

export async function recordFailure(db: D1Database, keys: string[]) {
  await db.batch(keys.map((k) => db.prepare("INSERT INTO auth_attempts (k) VALUES (?)").bind(k)));
  // keep the table small
  if (Math.random() < 0.05) await db.prepare("DELETE FROM auth_attempts WHERE at < ?").bind(since(24 * 60)).run();
}

export async function clearFailures(db: D1Database, keys: string[]) {
  await db.batch(keys.map((k) => db.prepare("DELETE FROM auth_attempts WHERE k = ?").bind(k)));
}
