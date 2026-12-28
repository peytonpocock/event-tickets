import type { BuyerTheme } from "./theme";

const PREVIEW_CSS = `
html[data-theme=dark]{--bg:#09090b;--surface:rgba(255,255,255,.06);--line:rgba(255,255,255,.1);--text:#f6f5f2;--muted:rgba(246,245,242,.6)}
html[data-theme=light]{--bg:#f3f1ec;--surface:#fff;--line:rgba(0,0,0,.08);--text:#0c0c10;--muted:rgba(12,12,16,.6)}
*{box-sizing:border-box}body{margin:0;padding:18px;min-height:100vh;background:radial-gradient(70% 50% at 20% 0%,color-mix(in srgb,var(--accent) 30%,transparent),transparent 70%),var(--bg);color:var(--text);font:500 15px/1.5 var(--font-body)}
.pv-hero{padding:90px 4px 18px}h1{font:800 44px/.92 var(--font-display);letter-spacing:-.04em;margin:14px 0 10px;font-synthesis-weight:none}p{color:var(--muted);margin:0}
.chip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 12px;border-radius:99px;font-weight:700;font-size:12px;background:var(--accent);color:var(--on-accent)}.chip i{width:6px;height:6px;border-radius:50%;background:currentColor}
.pv-card{background:var(--surface);border:1px solid var(--line);border-radius:24px;padding:18px;margin-top:8px}.pv-row{display:flex;justify-content:space-between;align-items:center}
.pv-row b{font:800 18px/1 var(--font-display)}.pv-price{font:800 26px/1 var(--font-display);letter-spacing:-.03em}.pv-chip{font-size:12px;border:1px solid var(--line);border-radius:99px;padding:6px 10px}
.pv-step{display:inline-flex;align-items:center;gap:10px;background:var(--line);border-radius:99px;padding:4px}.pv-step span{width:34px;height:34px;border-radius:50%;display:grid;place-items:center;background:var(--bg)}.pv-step .pv-plus{background:var(--accent);color:var(--on-accent)}
.pv-btn{margin-top:16px;width:100%;height:56px;border:0;border-radius:99px;background:var(--accent);color:var(--on-accent);font:800 16px var(--font-body);box-shadow:0 12px 30px -10px var(--accent)}`;

/** Small self-contained page for the branding preview iframe in the admin. */
export function brandPreviewDoc(pvTheme: BuyerTheme) {
  return `<!doctype html><html data-theme="${pvTheme.mode}"><head><meta name="viewport" content="width=device-width,initial-scale=1">${pvTheme.fontLinks.map((h) => `<link rel="stylesheet" href="${h}">`).join("")}<style id="t">${pvTheme.css}</style><style>${PREVIEW_CSS}</style></head><body><div class="pv-hero"><div class="chip accent"><i></i>On sale now</div><h1>Your event name</h1><p>Sat 6 Feb · 7pm · Your venue</p></div><div class="pv-card"><div class="pv-row"><b>General admission</b><span class="pv-price">£10</span></div><div class="pv-row" style="margin-top:14px"><span class="pv-chip">Only 12 left</span><span class="pv-step"><span>−</span><b>2</b><span class="pv-plus">+</span></span></div></div><button class="pv-btn">Pay £20 <span>→</span></button></body></html>`;
}
