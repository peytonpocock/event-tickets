import jsQR from "jsqr";

/**
 * Door scanner. Works offline: the full ticket list is kept in localStorage, every scan is
 * decided on the phone straight away, and scans queue up and sync whenever there's signal.
 * The server has the final say: if two phones let the same ticket in while offline, the
 * second one shows up under "Sync problems" once they reconnect.
 */
type Ticket = { c: string; n: string; t: string; a?: number; s: string; i: string | null; b: string | null; o: string; src: string };
type Scan = { id: string; code: string; at: string; action: "in" | "undo"; offline: boolean };
type LogEntry = { id: string; code: string; at: string; kind: "ok" | "bad" | "warn"; title: string; sub: string };

const root = document.getElementById("door")!;
const eventId = root.dataset.event!;
const base = root.dataset.base || "";
const staff = root.dataset.staff || "Door";
const key = (k: string) => `door:${eventId}:${k}`;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const load = <T>(k: string, d: T): T => { try { const v = localStorage.getItem(key(k)); return v ? JSON.parse(v) : d; } catch { return d; } };
const save = (k: string, v: unknown) => { try { localStorage.setItem(key(k), JSON.stringify(v)); } catch (e) { console.warn("storage full?", e); } };

let deviceId = localStorage.getItem("door:device");
if (!deviceId) { deviceId = "D" + Math.random().toString(36).slice(2, 8).toUpperCase(); localStorage.setItem("door:device", deviceId); }

const tickets = new Map<string, Ticket>((load<Ticket[]>("tickets", [])).map((t) => [t.c, t]));
let queue: Scan[] = load("queue", []);
let cursor: string | null = load("cursor", null);
let log: LogEntry[] = load("log", []);
let conflicts: LogEntry[] = load("conflicts", []);
let online = navigator.onLine;
let lastSync: number | null = load("lastSync", null);
let serverTotals: { valid: number; inside: number } | null = null;

const iso = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
const timeOf = (s: string | null) => (s ? new Date(s).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "");
const uid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

function persist() {
  save("tickets", [...tickets.values()]);
  save("queue", queue);
  save("cursor", cursor);
  save("log", log.slice(0, 80));
  save("conflicts", conflicts.slice(0, 50));
  save("lastSync", lastSync);
}

// ---------- rendering ----------
function renderCounts() {
  let valid = 0, inside = 0;
  for (const t of tickets.values()) if (t.s === "valid") { valid++; if (t.i) inside++; }
  $("count-in").textContent = String(inside);
  $("count-total").textContent = String(valid);
  const net = $("net");
  net.className = "door-status " + (online ? "online" : "offline");
  const ago = lastSync ? Math.round((Date.now() - lastSync) / 1000) : null;
  $("net-text").textContent = online
    ? `Online · ${tickets.size} tickets on this phone${ago != null ? ` · synced ${ago < 60 ? ago + "s" : Math.round(ago / 60) + "m"} ago` : ""}`
    : `Offline · still scanning from this phone's list (${tickets.size} tickets)`;
  const p = $("pending");
  p.hidden = queue.length === 0;
  p.textContent = `${queue.length} to sync`;
}

function show(kind: LogEntry["kind"] | "idle", title: string, sub: string, action?: { label: string; run: () => void }) {
  const r = $("result");
  r.className = "result " + kind;
  r.innerHTML = "";
  const a = document.createElement("div"); a.className = "result-title"; a.textContent = title;
  const b = document.createElement("div"); b.className = "result-sub"; b.textContent = sub;
  r.append(a, b);
  if (action) {
    const btn = document.createElement("button"); btn.className = "btn secondary"; btn.textContent = action.label;
    btn.onclick = action.run; r.append(btn);
  }
}

function renderLog() {
  const box = $("log");
  box.innerHTML = "";
  if (!log.length) box.innerHTML = '<p class="muted">No scans on this phone yet.</p>';
  for (const e of log.slice(0, 40)) {
    const row = document.createElement("div");
    row.className = "card tight hit";
    const left = document.createElement("div");
    left.innerHTML = `<b></b><div class="small muted"></div>`;
    (left.firstChild as HTMLElement).textContent = `${e.kind === "ok" ? "✓" : e.kind === "bad" ? "✕" : "!"} ${e.title}`;
    (left.lastChild as HTMLElement).textContent = `${timeOf(e.at)} · ${e.code} · ${e.sub}`;
    row.append(left);
    const t = tickets.get(e.code);
    if (e.kind === "ok" && t?.i) {
      const undo = document.createElement("button");
      undo.className = "btn ghost small"; undo.textContent = "Undo";
      undo.onclick = () => { undoCheckIn(e.code); };
      row.append(undo);
    }
    box.append(row);
  }
  const c = $("conflicts");
  c.innerHTML = "";
  if (conflicts.length) {
    const h = document.createElement("div");
    h.className = "notice bad";
    h.innerHTML = "<b>Sync problems</b><div class='small'>These were let in on this phone while offline, but the server says otherwise. Find the person if you can.</div>";
    for (const e of conflicts.slice(0, 20)) {
      const d = document.createElement("div"); d.className = "small"; d.style.marginTop = "6px";
      d.textContent = `${timeOf(e.at)} · ${e.code} · ${e.title}: ${e.sub}`;
      h.append(d);
    }
    const clear = document.createElement("button"); clear.className = "btn ghost small"; clear.textContent = "Clear";
    clear.onclick = () => { conflicts = []; persist(); renderLog(); };
    h.append(clear);
    c.append(h);
  }
}

function addLog(e: Omit<LogEntry, "id" | "at"> & { at?: string }) {
  log.unshift({ id: uid(), at: e.at || iso(), ...e } as LogEntry);
  log = log.slice(0, 80);
  persist();
  renderLog();
}

// ---------- feedback ----------
let audio: AudioContext | null = null;
function beep(ok: boolean) {
  try {
    audio = audio || new AudioContext();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = ok ? 880 : 220; o.type = ok ? "sine" : "square";
    g.gain.value = 0.15; o.connect(g); g.connect(audio.destination);
    o.start(); o.stop(audio.currentTime + (ok ? 0.12 : 0.4));
  } catch {}
  if (navigator.vibrate) navigator.vibrate(ok ? 80 : [200, 80, 200]);
}

// ---------- scanning logic ----------
function parseCode(raw: string) {
  let s = raw.trim();
  const m = /\/t\/([A-Za-z0-9]+)/.exec(s);
  if (m) s = m[1];
  return s.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

let lastCode = "", lastAt = 0;
async function handle(raw: string, manual = false) {
  const code = parseCode(raw);
  if (!code) return;
  if (!manual && code === lastCode && Date.now() - lastAt < 4000) return;
  lastCode = code; lastAt = Date.now();
  const t = tickets.get(code);
  if (t) {
    if (t.s !== "valid") {
      beep(false); show("bad", "NOT VALID", `${t.n} · this ticket was refunded or cancelled`);
      addLog({ code, kind: "bad", title: "Not valid", sub: t.n });
      return;
    }
    if (t.i) {
      beep(false);
      show("bad", "ALREADY USED", `${t.n} · ${t.t} · in at ${timeOf(t.i)}${t.b ? " by " + t.b : ""}`);
      addLog({ code, kind: "bad", title: "Already used", sub: `${t.n}, first in ${timeOf(t.i)}` });
      return;
    }
    const at = iso();
    const scan: Scan = { id: uid(), code, at, action: "in", offline: !online };
    t.i = at; t.b = staff;
    queue.push(scan);
    persist();
    if (online) {
      // Ask the server first (another phone may have just let this ticket in), but never make
      // the door wait more than a moment: if there's no quick answer, trust this phone's list.
      show("idle", "Checking…", t.n);
      const res = await Promise.race([sync(), new Promise((r) => setTimeout(() => r("slow"), 2500))]);
      const r = res && res !== "slow" ? (res as any).results?.find((x: any) => x.id === scan.id) : null;
      if (r && r.result !== "ok") { presentServerResult(r); renderCounts(); return; }
      if (!r) localDecided.add(scan.id);
    }
    beep(true);
    const party = [...tickets.values()].filter((x) => x.o === t.o && x.s === "valid");
    const left = party.filter((x) => !x.i).length;
    show("ok", (t.a || 1) > 1 ? `WELCOME IN · ADMITS ${t.a}` : "WELCOME IN", `${t.n} · ${t.t}${t.src === "comp" ? " · guest list" : ""}${party.length > 1 ? ` · ${party.length - left} of ${party.length} in their group` : ""}`);
    addLog({ code, kind: "ok", title: t.n, sub: t.t, at });
    renderCounts();
    if (!online) sync();
    return;
  }
  // Not on this phone's list
  if (online) {
    show("idle", "Checking…", code);
    const scan: Scan = { id: uid(), code, at: iso(), action: "in", offline: false };
    queue.push(scan); persist();
    const res = await sync();
    const r = res?.results?.find((x: any) => x.id === scan.id);
    if (r) { presentServerResult(r); return; }
    show("warn", "COULDN'T CHECK", "No answer from the server. Try again, or check ID against the printed list.");
    return;
  }
  beep(false);
  show("warn", "NOT ON THIS PHONE", `${code} · no signal to check. Maybe bought in the last few minutes. Check ID or the printed list.`, {
    label: "Let in anyway (check later)",
    run: () => {
      queue.push({ id: uid(), code, at: iso(), action: "in", offline: true });
      addLog({ code, kind: "warn", title: "Let in without checking", sub: "will be checked when back online" });
      show("warn", "LET IN", `${code} · will be checked when the phone is back online`);
      renderCounts();
    },
  });
  addLog({ code, kind: "warn", title: "Unknown ticket", sub: "offline" });
}

function presentServerResult(r: any) {
  if (r.result === "ok") { beep(true); show("ok", "WELCOME IN", `${r.name} · ${r.type}`); addLog({ code: r.code, kind: "ok", title: r.name, sub: r.type }); }
  else if (r.result === "duplicate") { beep(false); show("bad", "ALREADY USED", `${r.name} · in at ${timeOf(r.at)}${r.by ? " by " + r.by : ""}`); addLog({ code: r.code, kind: "bad", title: "Already used", sub: r.name }); }
  else if (r.result === "void") { beep(false); show("bad", "NOT VALID", `${r.name} · refunded or cancelled`); addLog({ code: r.code, kind: "bad", title: "Not valid", sub: r.name || "" }); }
  else { beep(false); show("bad", "NOT RECOGNISED", `${r.code} isn't a ticket for this event`); addLog({ code: r.code, kind: "bad", title: "Not recognised", sub: "not a ticket for this event" }); }
}

function undoCheckIn(code: string) {
  const t = tickets.get(code);
  if (!t || !t.i) return;
  t.i = null; t.b = null;
  queue.push({ id: uid(), code, at: iso(), action: "undo", offline: !online });
  addLog({ code, kind: "warn", title: "Check-in undone", sub: t.n });
  renderCounts();
  sync();
}

// ---------- server sync ----------
const api = (p: string) => `${base}/api/door/${eventId}/${p}`;
let syncing: Promise<any> | null = null;
const localDecided = new Set<string>(); // scans let in on this phone's say-so, checked by the server later

async function download() {
  try {
    const r = await fetch(api("manifest"), { cache: "no-store", credentials: "same-origin" });
    if (r.status === 401) { location.href = `${base}/door`; return; }
    if (!r.ok) throw new Error(String(r.status));
    const j = await r.json();
    tickets.clear();
    for (const t of j.tickets as Ticket[]) tickets.set(t.c, t);
    // re-apply anything this phone hasn't synced yet
    for (const s of queue) { const t = tickets.get(s.code); if (t) { t.i = s.action === "in" ? (t.i || s.at) : null; if (s.action === "in") t.b = t.b || staff; } }
    cursor = j.cursor; lastSync = Date.now(); online = true;
    persist(); renderCounts();
  } catch {
    online = false; renderCounts();
  }
}

async function sync(): Promise<any> {
  if (syncing) { await syncing; if (!queue.length) return null; }
  const batch = queue.slice(0, 200);
  syncing = (async () => {
    try {
      const r = await fetch(api("sync"), {
        method: "POST", cache: "no-store", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device: deviceId, scans: batch, since: cursor }),
      });
      if (r.status === 401) { show("warn", "Logged out", "Log in again to keep syncing. Scans are saved on this phone."); online = true; return null; }
      if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      online = true;
      const sent = new Set(batch.map((b) => b.id));
      queue = queue.filter((q) => !sent.has(q.id));
      for (const res of j.results) {
        const mine = batch.find((b) => b.id === res.id);
        if (mine && (mine.offline || localDecided.has(mine.id)) && res.result !== "ok" && res.result !== "undone") {
          conflicts.unshift({ id: uid(), code: res.code, at: mine.at, kind: "bad", title: res.result === "duplicate" ? "Already used on another phone" : res.result === "void" ? "Refunded or cancelled ticket" : "Not a real ticket", sub: res.name || "" });
        }
      }
      for (const c of j.changes as Ticket[]) {
        const pendingHere = queue.some((q) => q.code === c.c);
        if (!pendingHere) tickets.set(c.c, c);
      }
      for (const res of j.results) {
        const t = tickets.get(res.code);
        if (t && res.at !== undefined && !queue.some((q) => q.code === res.code)) { t.i = res.at; t.b = res.by; }
      }
      cursor = j.cursor; lastSync = Date.now(); serverTotals = j.totals;
      persist(); renderCounts(); renderLog();
      return j;
    } catch {
      online = false; persist(); renderCounts();
      return null;
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

// ---------- camera ----------
const video = $<HTMLVideoElement>("video");
const canvas = document.createElement("canvas");
const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
let detector: any = null;
let running = false;

async function startCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    video.srcObject = stream;
    await video.play();
    $("cam-start").hidden = true;
    if ("BarcodeDetector" in window) {
      try { detector = new (window as any).BarcodeDetector({ formats: ["qr_code"] }); } catch { detector = null; }
    }
    running = true;
    loop();
  } catch (e) {
    show("warn", "No camera", "Allow camera access in your browser settings, or type codes below.");
  }
}

let busy = false;
async function loop() {
  if (!running) return;
  if (!busy && video.readyState >= 2) {
    busy = true;
    try {
      let value: string | null = null;
      if (detector) {
        const codes = await detector.detect(video);
        value = codes[0]?.rawValue || null;
      } else {
        const w = 480, h = Math.round((video.videoHeight / video.videoWidth) * w) || 480;
        canvas.width = w; canvas.height = h;
        ctx.drawImage(video, 0, 0, w, h);
        const img = ctx.getImageData(0, 0, w, h);
        value = jsQR(img.data, w, h, { inversionAttempts: "dontInvert" })?.data || null;
      }
      if (value) await handle(value);
    } catch {}
    busy = false;
  }
  setTimeout(() => requestAnimationFrame(loop), 120);
}

// ---------- search ----------
function renderSearch(q: string) {
  const box = $("search-results");
  box.innerHTML = "";
  q = q.trim().toLowerCase();
  if (q.length < 2) { box.innerHTML = '<p class="muted small">Type at least 2 letters.</p>'; return; }
  const hits = [...tickets.values()].filter((t) => t.n.toLowerCase().includes(q) || t.c.toLowerCase().startsWith(q) || t.o.toLowerCase() === q).slice(0, 40);
  if (!hits.length) { box.innerHTML = '<p class="muted">Nobody matches on this phone.</p>'; return; }
  for (const t of hits) {
    const row = document.createElement("div");
    row.className = "card tight hit";
    const info = document.createElement("div");
    const b = document.createElement("b"); b.textContent = t.n;
    const s = document.createElement("div"); s.className = "small muted";
    s.textContent = `${t.t}${t.src === "comp" ? " · guest list" : ""} · ${t.c}${t.s !== "valid" ? " · NOT VALID" : t.i ? ` · in at ${timeOf(t.i)}` : ""}`;
    info.append(b, s);
    row.append(info);
    if (t.s === "valid") {
      const btn = document.createElement("button");
      btn.className = t.i ? "btn ghost small" : "btn small";
      btn.textContent = t.i ? "Undo" : "Check in";
      btn.onclick = () => {
        if (t.i) undoCheckIn(t.c); else { handle(t.c, true); switchTab("scan"); }
        renderSearch(($("search") as HTMLInputElement).value);
      };
      row.append(btn);
    }
    box.append(row);
  }
}

// ---------- tabs and wiring ----------
function switchTab(name: string) {
  document.querySelectorAll<HTMLButtonElement>(".door-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll<HTMLElement>("[data-panel]").forEach((p) => (p.hidden = p.dataset.panel !== name));
  if (name === "log") renderLog();
  if (name === "search") ($("search") as HTMLInputElement).focus();
}
document.querySelectorAll<HTMLButtonElement>(".door-tabs button").forEach((b) => (b.onclick = () => switchTab(b.dataset.tab!)));
$("cam-start").onclick = startCamera;
$("manual").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("manual-code") as HTMLInputElement;
  handle(input.value, true);
  input.value = "";
});
$("search").addEventListener("input", (e) => renderSearch((e.target as HTMLInputElement).value));
$("refresh").onclick = async () => { $("net-text").textContent = "Downloading…"; await sync(); await download(); };
window.addEventListener("online", () => { online = true; sync(); });
window.addEventListener("offline", () => { online = false; renderCounts(); });

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register(`${base}/door/sw.js`, { scope: `${base}/door/` }).catch(() => {});
  // The first visit isn't controlled by the worker yet, so hand it this page and its files to keep.
  navigator.serviceWorker.ready.then((reg) => {
    const urls = [location.href, ...performance.getEntriesByType("resource").map((e) => e.name).filter((u) => !u.includes("/api/"))];
    reg.active?.postMessage({ type: "cache", urls });
  }).catch(() => {});
}

renderCounts();
renderLog();
(async () => {
  if (queue.length) await sync();
  await download();
  if (tickets.size === 0 && !online) show("warn", "No ticket list yet", "Open this page once with signal so it can download the tickets.");
})();
setInterval(() => { sync(); }, 10000);
setInterval(renderCounts, 15000);
// Ask for the camera straight away if it was allowed before
navigator.permissions?.query({ name: "camera" as PermissionName }).then((p) => { if (p.state === "granted") startCamera(); }).catch(() => {});
