import type { AstroCookies } from "astro";
import type { Env } from "./env";
import { BASE } from "./util";

const enc = new TextEncoder();
const b64u = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

// ---------- password hashing (PBKDF2-SHA256) ----------
const ITER = 100_000;
export async function hashPassword(pw: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ITER }, key, 256);
  return `pbkdf2$${ITER}$${b64u(salt)}$${b64u(bits)}`;
}
export async function verifyPassword(pw: string, stored: string | null | undefined) {
  if (!stored) return false;
  const [kind, iter, salt, hash] = stored.split("$");
  if (kind !== "pbkdf2") return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: fromB64u(salt), iterations: Number(iter) }, key, 256,
  );
  return timingSafeEqual(b64u(bits), hash);
}
export function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// ---------- signed cookies ----------
function secret(env: Env) {
  const s = env.SESSION_SECRET || (env.ADMIN_PASSWORD ? "derived:" + env.ADMIN_PASSWORD : "");
  if (!s) throw new Error("Set SESSION_SECRET (and ADMIN_PASSWORD) in the app's environment variables");
  return s;
}
export async function hmac(key: string, data: string) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", k, enc.encode(data)));
}
export async function sign(env: Env, payload: object) {
  const body = b64u(enc.encode(JSON.stringify(payload)));
  return `${body}.${await hmac(secret(env), body)}`;
}
export async function unsign<T = any>(env: Env, token: string | undefined | null): Promise<T | null> {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  if (!timingSafeEqual(await hmac(secret(env), body), sig)) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(fromB64u(body)));
    if (data.exp && Date.now() > data.exp) return null;
    return data as T;
  } catch {
    return null;
  }
}

export interface Session {
  kind: "staff";
  sid: number;          // staff id, 0 = owner account from ADMIN_EMAIL/ADMIN_PASSWORD
  name: string;
  email: string;
  role: "admin" | "door";
  orgId: number | null;  // null = platform admin (every company)
  exp: number;
}
export interface DoorPinSession {
  kind: "pin";
  eventId: number;
  name: string;
  exp: number;
}

const COOKIE = "tix_staff";
const DOOR_COOKIE = "tix_door";
const cookiePath = () => (BASE || "") + "/";

export async function setStaffSession(env: Env, cookies: AstroCookies, s: Omit<Session, "exp" | "kind">, days = 14) {
  const exp = Date.now() + days * 864e5;
  cookies.set(COOKIE, await sign(env, { ...s, kind: "staff", exp }), {
    httpOnly: true, secure: true, sameSite: "strict", path: cookiePath(), maxAge: days * 86400,
  });
}
export async function setDoorPinSession(env: Env, cookies: AstroCookies, eventId: number, name: string) {
  const exp = Date.now() + 2 * 864e5;
  cookies.set(DOOR_COOKIE, await sign(env, { kind: "pin", eventId, name, exp }), {
    httpOnly: true, secure: true, sameSite: "strict", path: cookiePath(), maxAge: 2 * 86400,
  });
}
export function clearSessions(cookies: AstroCookies) {
  cookies.delete(COOKIE, { path: cookiePath() });
  cookies.delete(DOOR_COOKIE, { path: cookiePath() });
}
export async function getStaff(env: Env, cookies: AstroCookies): Promise<Session | null> {
  const s = await unsign<Session>(env, cookies.get(COOKIE)?.value);
  if (!s || s.kind !== "staff") return null;
  if (s.sid > 0) {
    const row = await env.DB.prepare("SELECT role, active, org_id FROM staff WHERE id = ?").bind(s.sid).first<any>();
    if (!row || !row.active) return null;
    s.role = row.role;
    s.orgId = row.org_id ?? null;
  } else {
    s.orgId = null;
  }
  return s;
}
export async function getDoorPin(env: Env, cookies: AstroCookies): Promise<DoorPinSession | null> {
  const s = await unsign<DoorPinSession>(env, cookies.get(DOOR_COOKIE)?.value);
  return s && s.kind === "pin" ? s : null;
}

/** Who is allowed to work the door for this event, or null. */
export async function doorAccess(env: Env, cookies: AstroCookies, eventId: number) {
  const staff = await getStaff(env, cookies);
  if (staff) {
    if (staff.orgId == null) return { name: staff.name, staff };
    const ev = await env.DB.prepare("SELECT org_id FROM events WHERE id = ?").bind(eventId).first<{ org_id: number }>();
    if (ev && ev.org_id === staff.orgId) return { name: staff.name, staff };
  }
  const pin = await getDoorPin(env, cookies);
  if (pin && pin.eventId === eventId) return { name: pin.name, staff: null };
  return null;
}

export async function login(env: Env, email: string, password: string) {
  email = email.trim().toLowerCase();
  if (env.ADMIN_EMAIL && env.ADMIN_PASSWORD && email === env.ADMIN_EMAIL.trim().toLowerCase()) {
    if (timingSafeEqual(password, env.ADMIN_PASSWORD)) {
      return { sid: 0, name: "Owner", email, role: "admin" as const, orgId: null };
    }
    return null;
  }
  const row = await env.DB.prepare("SELECT * FROM staff WHERE email = ? AND active = 1").bind(email).first<any>();
  if (!row || !(await verifyPassword(password, row.password_hash))) return null;
  return { sid: row.id as number, name: row.name as string, email, role: row.role as "admin" | "door", orgId: (row.org_id ?? null) as number | null };
}

const ORG_COOKIE = "tix_org";
/** Which company an admin is working in. Company staff are fixed to theirs; platform admins can switch. */
export function currentOrgId(staff: Session, cookies: AstroCookies) {
  if (staff.orgId != null) return staff.orgId;
  const v = Number(cookies.get(ORG_COOKIE)?.value || 1);
  return Number.isFinite(v) && v > 0 ? v : 1;
}
export function setCurrentOrg(cookies: AstroCookies, orgId: number) {
  cookies.set(ORG_COOKIE, String(orgId), { httpOnly: true, secure: true, sameSite: "strict", path: cookiePath(), maxAge: 365 * 86400 });
}
