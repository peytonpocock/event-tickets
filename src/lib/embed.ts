import type { EventRow } from "./inventory";

/**
 * Lets an event's own website (its "info link", set by the organiser) sell tickets inline.
 * A return address is only accepted when it sits under that info link, so this can't be used
 * to bounce buyers to any other site after paying.
 */
export function embedReturnUrl(ev: Pick<EventRow, "info_url">, raw: string | null | undefined): string | null {
  if (!raw || !ev.info_url) return null;
  try {
    const want = new URL(ev.info_url);
    const got = new URL(raw);
    if (!/^https?:$/.test(got.protocol) || got.origin !== want.origin) return null;
    const basePath = want.pathname.replace(/\/$/, "");
    if (got.pathname !== basePath && got.pathname !== basePath + "/" && !got.pathname.startsWith(basePath + "/")) return null;
    got.hash = "";
    got.search = "";
    return got.toString();
  } catch {
    return null;
  }
}

/** Adds the order id and outcome to the event website's address, landing on its tickets section. */
export function withOrder(returnUrl: string, publicId: string, outcome: "paid" | "cancelled") {
  const u = new URL(returnUrl);
  u.searchParams.set("order", publicId);
  u.searchParams.set(outcome, "1");
  u.hash = "tickets";
  return u.toString();
}
