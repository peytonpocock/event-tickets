// Shared micro interactions for the buyer pages. Everything here is progressive: pages work without it.
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const fine = matchMedia("(pointer: fine)").matches;

/* ---- split headline words so they can rise in one by one ---- */
document.querySelectorAll<HTMLElement>("[data-split]").forEach((el) => {
  if (el.dataset.done) return;
  el.dataset.done = "1";
  const words = (el.textContent || "").trim().split(/\s+/);
  el.textContent = "";
  el.classList.add("split");
  el.setAttribute("aria-label", words.join(" "));
  words.forEach((w, i) => {
    const outer = document.createElement("span");
    outer.className = "w";
    outer.setAttribute("aria-hidden", "true");
    const inner = document.createElement("span");
    inner.textContent = w;
    outer.style.setProperty("--i", String(i));
    outer.append(inner);
    el.append(outer, document.createTextNode(i < words.length - 1 ? " " : ""));
  });
});

/* ---- reveal on scroll ---- */
const io = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); }
}, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
document.querySelectorAll("[data-reveal], [data-split]").forEach((el) => (reduce ? el.classList.add("in") : io.observe(el)));

/* ---- floating nav hides on scroll down, returns on scroll up ---- */
const nav = document.querySelector<HTMLElement>(".nav");
let lastY = scrollY;
addEventListener("scroll", () => {
  const y = scrollY;
  if (nav) nav.classList.toggle("is-hidden", y > 140 && y > lastY + 4);
  if (y < lastY - 4 && nav) nav.classList.remove("is-hidden");
  lastY = y;
  document.documentElement.style.setProperty("--scroll", String(Math.min(y, 900)));
}, { passive: true });

/* ---- 3D tilt + pointer light on cards and tickets ---- */
function tilt(el: HTMLElement, max: number) {
  if (reduce) return;
  let raf = 0;
  const set = (px: number, py: number) => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      el.style.setProperty("--mx", `${px * 100}%`);
      el.style.setProperty("--my", `${py * 100}%`);
      el.style.setProperty("--ry", `${(px - 0.5) * max * 2}deg`);
      el.style.setProperty("--rx", `${(0.5 - py) * max * 2}deg`);
    });
  };
  if (fine) {
    el.addEventListener("pointermove", (e) => {
      const r = el.getBoundingClientRect();
      set((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
      el.classList.add("is-tilting");
    });
    el.addEventListener("pointerleave", () => { set(0.5, 0.5); el.classList.remove("is-tilting"); });
  }
}
document.querySelectorAll<HTMLElement>("[data-tilt]").forEach((el) => tilt(el, Number(el.dataset.tilt) || 5));

/* phone tilt moves the ticket's holographic sheen (Android allows this without a prompt) */
const stubs = [...document.querySelectorAll<HTMLElement>(".stub")];
if (stubs.length && !fine && !reduce && "DeviceOrientationEvent" in window && typeof (DeviceOrientationEvent as any).requestPermission !== "function") {
  addEventListener("deviceorientation", (e) => {
    if (e.beta == null || e.gamma == null) return;
    const px = Math.max(0, Math.min(1, 0.5 + e.gamma / 50));
    const py = Math.max(0, Math.min(1, 0.5 + (e.beta - 45) / 60));
    for (const s of stubs) {
      s.style.setProperty("--mx", `${px * 100}%`);
      s.style.setProperty("--my", `${py * 100}%`);
      s.classList.add("is-tilting");
    }
  });
}

/* ---- toast ---- */
let toastTimer = 0;
export function toast(msg: string) {
  let t = document.querySelector<HTMLElement>(".toast");
  if (!t) {
    t = document.createElement("div");
    t.className = "toast";
    t.setAttribute("role", "status");
    t.innerHTML = '<svg class="ic" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg><span></span>';
    document.body.append(t);
  }
  t.querySelector("span")!.textContent = msg;
  t.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t!.classList.remove("on"), 2200);
}
(window as any).__toast = toast;

/* ---- share ---- */
document.querySelectorAll<HTMLElement>("[data-share]").forEach((b) => b.addEventListener("click", async () => {
  const data = { title: b.dataset.title || document.title, url: b.dataset.share || location.href };
  try {
    if (navigator.share) await navigator.share(data);
    else { await navigator.clipboard.writeText(data.url); toast("Link copied"); }
  } catch {}
}));

/* ---- add to calendar (.ics) ---- */
const icsDate = (iso: string) => iso.replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsEsc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/[,;]/g, (m) => "\\" + m);
document.querySelectorAll<HTMLElement>("[data-ics]").forEach((b) => b.addEventListener("click", (e) => {
  e.preventDefault();
  const d = b.dataset;
  const start = d.start!, end = d.end || new Date(Date.parse(start) + 3 * 3600e3).toISOString();
  const ics = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//tickets//EN", "BEGIN:VEVENT",
    `UID:${d.uid || Date.now()}@tickets`, `DTSTAMP:${icsDate(new Date().toISOString())}`,
    `DTSTART:${icsDate(start)}`, `DTEND:${icsDate(end)}`,
    `SUMMARY:${icsEsc(d.title || "Event")}`, d.where ? `LOCATION:${icsEsc(d.where)}` : "", d.url ? `URL:${d.url}` : "",
    "END:VEVENT", "END:VCALENDAR",
  ].filter(Boolean).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([ics], { type: "text/calendar" }));
  a.download = `${(d.title || "event").replace(/[^\w]+/g, "-").toLowerCase()}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast("Added to your calendar");
}));

/* ---- read more ---- */
document.querySelectorAll<HTMLElement>("[data-clamp]").forEach((box) => {
  const btn = box.nextElementSibling as HTMLButtonElement | null;
  if (box.scrollHeight <= box.clientHeight + 10) { box.classList.add("open"); btn?.remove(); return; }
  btn?.removeAttribute("hidden");
  btn?.addEventListener("click", () => { box.classList.add("open"); btn.remove(); });
});

/* ---- deck dots for several tickets ---- */
document.querySelectorAll<HTMLElement>(".deck").forEach((deck) => {
  const dots = deck.nextElementSibling?.classList.contains("dots") ? [...deck.nextElementSibling.children] as HTMLElement[] : [];
  if (!dots.length) return;
  const kids = [...deck.children] as HTMLElement[];
  const dio = new IntersectionObserver((es) => es.forEach((e) => {
    if (e.isIntersecting && e.intersectionRatio > 0.6) dots.forEach((d, i) => d.classList.toggle("on", kids[i] === e.target));
  }), { root: deck, threshold: [0.6] });
  kids.forEach((k) => dio.observe(k));
});

/* ---- confetti burst in the brand colour ---- */
export function confetti() {
  if (reduce) return;
  const c = document.createElement("canvas");
  c.id = "confetti";
  document.body.append(c);
  const ctx = c.getContext("2d")!;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const resize = () => { c.width = innerWidth * dpr; c.height = innerHeight * dpr; };
  resize();
  const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#ff7a1a";
  const text = getComputedStyle(document.documentElement).getPropertyValue("--text").trim() || "#fff";
  const colors = [accent, accent, text, "#ffffff", "#ffd166"];
  const N = 160;
  const parts = Array.from({ length: N }, (_, i) => {
    const fromLeft = i % 2 === 0;
    const a = (fromLeft ? -60 : -120) * Math.PI / 180 + (Math.random() - 0.5) * 0.9;
    const v = (9 + Math.random() * 9) * dpr;
    return {
      x: (fromLeft ? 0.08 : 0.92) * c.width, y: c.height * 0.72,
      vx: Math.cos(a) * v, vy: Math.sin(a) * v,
      w: (6 + Math.random() * 7) * dpr, h: (8 + Math.random() * 10) * dpr,
      r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.35,
      c: colors[i % colors.length], round: Math.random() < 0.25, life: 0,
    };
  });
  let frame = 0;
  const step = () => {
    frame++;
    ctx.clearRect(0, 0, c.width, c.height);
    let alive = 0;
    for (const p of parts) {
      p.vy += 0.28 * dpr; p.vx *= 0.985; p.vy *= 0.985;
      p.x += p.vx; p.y += p.vy; p.r += p.vr; p.life++;
      if (p.y > c.height + 40) continue;
      alive++;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.scale(1, Math.cos(p.life * 0.18));
      ctx.fillStyle = p.c;
      ctx.globalAlpha = Math.max(0, 1 - frame / 260);
      if (p.round) { ctx.beginPath(); ctx.arc(0, 0, p.w / 2, 0, Math.PI * 2); ctx.fill(); }
      else ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    if (alive && frame < 280) requestAnimationFrame(step);
    else c.remove();
  };
  requestAnimationFrame(step);
}
(window as any).__confetti = confetti;

/* ---- haptics on tap where the phone supports it ---- */
export const buzz = (ms = 8) => { try { navigator.vibrate?.(ms); } catch {} };
(window as any).__buzz = buzz;
