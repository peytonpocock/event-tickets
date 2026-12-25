export const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
export const url = (path: string) => `${BASE}${path.startsWith("/") ? path : "/" + path}`;

/** Absolute URL for emails and Stripe redirects. */
export function absUrl(env: { PUBLIC_URL?: string }, request: Request | null, path: string) {
  if (env.PUBLIC_URL) return env.PUBLIC_URL.replace(/\/$/, "") + (path.startsWith("/") ? path : "/" + path);
  const origin = request ? new URL(request.url).origin : "";
  return origin + url(path);
}

export const TZ = "Europe/London";

export const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
export const isoIn = (ms: number) => new Date(Date.now() + ms).toISOString().replace(/\.\d{3}Z$/, "Z");

const fmtCache = new Map<string, Intl.NumberFormat>();
function nf(currency: string, whole: boolean) {
  const k = currency + whole;
  if (!fmtCache.has(k)) {
    try {
      fmtCache.set(k, new Intl.NumberFormat("en-GB", { style: "currency", currency: currency.toUpperCase(), minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }));
    } catch {
      fmtCache.set(k, new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", minimumFractionDigits: whole ? 0 : 2 }));
    }
  }
  return fmtCache.get(k)!;
}
/** Short price for buyers: "£3", "£12.50", "Free". Amounts are in the smallest unit (pence/cents). */
export function money(pence: number | null | undefined, currency = "gbp") {
  const p = Number(pence || 0);
  if (p === 0) return "Free";
  return nf(currency, p % 100 === 0).format(p / 100);
}
export function moneyExact(pence: number | null | undefined, currency = "gbp") {
  return nf(currency, false).format(Number(pence || 0) / 100);
}
export const CURRENCIES = ["gbp", "eur", "usd", "aud", "cad", "nzd", "chf", "sek", "nok", "dkk"];

export function fmtDate(iso: string | null | undefined, opts: Intl.DateTimeFormatOptions = {}) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    ...opts,
  }).format(new Date(iso));
}
export function fmtTime(iso: string | null | undefined) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "numeric", minute: "2-digit", hour12: true })
    .format(new Date(iso))
    .replace(":00", "")
    .replace(" ", "");
}
export function fmtDateTime(iso: string | null | undefined) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(new Date(iso));
}

function tzOffsetMs(utcMs: number) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second"));
  return asUtc - utcMs;
}

/** "2027-02-06T18:00" in UK local time -> UTC ISO. Empty -> null. */
export function localToUtc(local: string | null | undefined): string | null {
  if (!local) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local.trim());
  if (!m) return null;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  let ms = guess - tzOffsetMs(guess);
  ms = guess - tzOffsetMs(ms);
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** UTC ISO -> "2027-02-06T18:00" in UK local time, for datetime-local inputs. */
export function utcToLocal(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = new Date(iso).getTime();
  const d = new Date(ms + tzOffsetMs(ms));
  return d.toISOString().slice(0, 16);
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
export function randomCode(len = 10) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let s = "";
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return s;
}
export function randomToken(bytes = 24) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });

export const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
export const PHONE_RE = /^\+?[\d\s().-]{7,24}$/;

export function slugify(s: string) {
  return s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 60);
}

export async function readForm(request: Request): Promise<Record<string, string>> {
  const type = request.headers.get("content-type") || "";
  if (type.includes("application/json")) {
    const j = (await request.json()) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(j).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  }
  const fd = await request.formData();
  const out: Record<string, string> = {};
  for (const [k, v] of fd.entries()) if (typeof v === "string") out[k] = v;
  return out;
}

export const intOrNull = (v: unknown) => {
  if (v === undefined || v === null || String(v).trim() === "") return null;
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? n : null;
};
/** "12.50" -> 1250 */
export const poundsToPence = (v: unknown) => {
  const s = String(v ?? "").replace(/[£,\s]/g, "");
  if (s === "") return 0;
  const n = Math.round(Number(s) * 100);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};
export const penceToPounds = (p: number | null | undefined) => (Number(p || 0) / 100).toFixed(2);

export function esc(s: unknown) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
