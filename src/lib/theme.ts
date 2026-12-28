import type { Org } from "./org";

/**
 * The buyer design system's per-company theme.
 * A company sets a mode (dark or light), one brand colour and up to two fonts. Everything else
 * (surfaces, glows, text on buttons, tints) is worked out from those, so any brand looks considered.
 */
export const DEFAULT_ACCENT = "#ff7a1a";
export const DEFAULT_DISPLAY = "Bricolage Grotesque";
export const DEFAULT_BODY = "Manrope";

/** Google Fonts that are known to look good as headlines or body text. Shown as suggestions in the admin. */
export const DISPLAY_FONTS = [
  "Bricolage Grotesque", "Unbounded", "Syne", "Space Grotesk", "Archivo Black", "Anton", "Bebas Neue", "Familjen Grotesk",
  "Instrument Serif", "Fraunces", "DM Serif Display", "Big Shoulders Display", "Righteous", "Rubik Mono One", "Dela Gothic One",
  "Climate Crisis", "Chakra Petch", "Outfit", "Sora", "Krona One",
];
export const BODY_FONTS = ["Manrope", "Inter", "DM Sans", "Plus Jakarta Sans", "Outfit", "Sora", "Space Grotesk", "Figtree", "Onest", "Geist", "Work Sans", "IBM Plex Sans"];

const HEX = /^#[0-9a-fA-F]{6}$/;
const GOOGLE_NAME = /^[A-Za-z0-9 ]{2,60}$/;
const STACK = /^[\w\s,"'-]{1,120}$/;

const hexOk = (c: string | null | undefined) => (c && HEX.test(c.trim()) ? c.trim().toLowerCase() : null);

/** First family in a CSS font stack, without quotes. */
const firstFamily = (f: string) => f.split(",")[0].trim().replace(/^["']|["']$/g, "");

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** Dark or white text, whichever reads better on the brand colour. */
export const onColor = (hex: string) => (luminance(hex) > 0.32 ? "#0b0b0f" : "#ffffff");

function fontStack(f: string | null | undefined, fallback: string, generic: string) {
  if (!f || !STACK.test(f)) return { name: fallback, css: `"${fallback}", ${generic}` };
  const name = firstFamily(f);
  return { name, css: f.includes(",") ? f : `"${name}", ${generic}` };
}

const enc = (name: string) => name.trim().replace(/\s+/g, "+");

export interface BuyerTheme {
  mode: "dark" | "light";
  accent: string;
  onAccent: string;
  css: string;           // :root custom properties
  fontLinks: string[];   // stylesheets to load
  themeColor: string;    // browser chrome colour
}

export function buyerTheme(org: Org | null): BuyerTheme {
  const o = org as (Org & { theme?: string | null; body_font?: string | null }) | null;
  const mode = o?.theme === "light" ? "light" : "dark";
  const accent = hexOk(o?.accent_color) || DEFAULT_ACCENT;
  const onAccent = onColor(accent);
  const display = fontStack(o?.font_family, DEFAULT_DISPLAY, "system-ui, sans-serif");
  const body = fontStack(o?.body_font, DEFAULT_BODY, "system-ui, sans-serif");

  const links: string[] = [];
  const custom = o?.font_css_url && /^https:\/\//.test(o.font_css_url) ? o.font_css_url : null;
  if (custom) links.push(custom);
  const load = (name: string, weights: number[]) => {
    if (!GOOGLE_NAME.test(name)) return;
    if (name === DEFAULT_DISPLAY) return links.push(`https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400..800&display=swap`);
    if (name === DEFAULT_BODY) return links.push(`https://fonts.googleapis.com/css2?family=Manrope:wght@400..800&display=swap`);
    // One request per weight: Google refuses a whole request if any weight is missing, so this way
    // a font that only has some weights still loads what it has.
    for (const w of weights) links.push(`https://fonts.googleapis.com/css2?family=${enc(name)}:wght@${w}&display=swap`);
  };
  if (!custom || !o?.font_family) load(display.name, [400, 700, 800]);
  if (body.name !== display.name) load(body.name, [400, 500, 700]);

  const v: string[] = [
    `--accent:${accent}`, `--on-accent:${onAccent}`,
    `--font-display:${display.css}`, `--font-body:${body.css}`,
  ];
  const bg = hexOk(o?.bg_color), panel = hexOk(o?.panel_color), text = hexOk(o?.text_color);
  if (bg) v.push(`--bg:${bg}`);
  if (panel) v.push(`--surface:color-mix(in srgb, ${panel} 88%, transparent)`, `--surface-solid:${panel}`);
  if (text) v.push(`--text:${text}`, `--muted:color-mix(in srgb, ${text} 62%, transparent)`, `--faint:color-mix(in srgb, ${text} 38%, transparent)`);
  return {
    mode, accent, onAccent,
    css: `:root:root{${v.join(";")}}`,
    fontLinks: [...new Set(links)],
    themeColor: bg || (mode === "light" ? "#f3f1ec" : "#09090b"),
  };
}
